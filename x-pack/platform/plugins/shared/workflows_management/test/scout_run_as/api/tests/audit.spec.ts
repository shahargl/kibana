/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { REPO_ROOT } from '@kbn/repo-info';
import { expect } from '@kbn/scout/api';
import {
  apiTest,
  privateAccess,
  readWorkflow,
  RUN_TIMEOUT,
  SEARCH_TIMEOUT,
  workflowYaml,
} from '../fixtures';

const auditPath = resolve(REPO_ROOT, '.scout/run_as_es/cluster-scout_audit.json');

const findRead = async (index: string, start: number) => {
  const input = createReadStream(auditPath, { start });
  try {
    for await (const line of createInterface({ input })) {
      // A live log can end mid-event. The next poll re-reads from the pre-run offset.
      const event = line.includes(index) && line.endsWith('}') ? JSON.parse(line) : undefined;
      if (
        event?.['event.action'] === 'access_granted' &&
        event.action === 'indices:data/read/get' &&
        event.indices?.includes(index)
      ) {
        return {
          username: event['user.name'],
          authentication: event['authentication.type'],
        };
      }
    }
  } finally {
    input.destroy();
  }
};

apiTest.describe('Run as audit attribution', { tag: '@local-stateful-classic' }, () => {
  apiTest(
    'I2: Elasticsearch attributes the document read to the owner while history names the starter',
    async ({ apiClient, workflows, creator, editor, marker }) => {
      apiTest.setTimeout(RUN_TIMEOUT);
      const { id } = await workflows.create({
        yaml: workflowYaml('owner', 'manual', marker.steps),
        access_control: privateAccess(editor, 'executor'),
      });
      const editorView = await readWorkflow(apiClient, id, editor);
      expect(editorView.run_as_owner).toBeUndefined();
      const creatorView = await readWorkflow(apiClient, id, creator);
      expect(creatorView.run_as_owner?.username).toBe(creator.username);
      const { size } = await stat(auditPath);
      const run = await workflows.wait(
        await workflows.start(id, editor),
        'completed',
        creator,
        'read_marker'
      );
      expect(run).toMatchObject({
        executedBy: editor.uid,
        effectiveIdentity: { mode: 'owner', username: creator.username },
        stepExecutions: [
          { output: { username: creator.username } },
          {
            stepId: 'read_marker',
            output: { _source: { label: marker.index } },
          },
        ],
      });
      await expect
        .poll(() => findRead(marker.index, size), { timeout: SEARCH_TIMEOUT })
        .toStrictEqual({
          username: creator.username,
          authentication: 'API_KEY',
        });
    }
  );
});
