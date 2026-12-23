/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { expect } from '@kbn/scout/api';
import {
  apiTest,
  authenticationStep,
  EXECUTION_TIMEOUT,
  publicAccess,
  readWorkflow,
  RUN_TIMEOUT,
  workflowPath,
  workflowYaml,
} from '../fixtures';

const report = `  - name: report
    type: console
    with:
      message: "edited: {{ execution.executedBy }} {{ execution.triggeredBy }} {{ execution.effectiveIdentity.mode }} {{ execution.effectiveIdentity.username }} {{ steps.authenticate.output.username }}"
`;

apiTest.describe('Workflow Run as modes', { tag: '@local-stateful-classic' }, () => {
  apiTest(
    'defaults Owner to private and hides it from another editor',
    async ({ apiClient, workflows, creator, editor }) => {
      const workflow = await workflows.create({ yaml: workflowYaml('owner') });
      expect(workflow).toMatchObject({
        enabled: true,
        owner_id: creator.uid,
        access_control: { access_mode: 'private', entries: [] },
        run_as_permissions: { owner: { allowed: true }, initiator: { allowed: true } },
      });
      const path = `${workflowPath}/${workflow.id}`;
      expect(await apiClient.get(path, { headers: editor.headers })).toHaveStatusCode(404);
      expect(
        await apiClient.post(`${path}/run`, { headers: editor.headers, body: { inputs: {} } })
      ).toHaveStatusCode(404);
    }
  );

  for (const mode of ['owner', 'initiator'] as const) {
    apiTest(
      `runs a public ${mode} workflow started by another editor`,
      async ({ apiClient, workflows, creator, editor }) => {
        apiTest.setTimeout(RUN_TIMEOUT);
        const workflow = await workflows.create({
          yaml: workflowYaml(mode, 'manual', authenticationStep + report),
          access_control: publicAccess,
        });
        expect(workflow.enabled).toBe(true);
        expect(workflow.access_control).toMatchObject(publicAccess);
        const path = `${workflowPath}/${workflow.id}`;
        const edited = await workflows.update(
          workflow.id,
          { description: 'Edited without changing Run as' },
          editor
        );
        expect(edited).toMatchObject({
          createdBy: creator.username,
          lastUpdatedBy: editor.username,
        });
        expect(edited.run_as_owner).toBeUndefined();
        expect(await workflows.read(workflow.id)).toMatchObject({
          run_as_owner: { username: creator.username },
          lastUpdatedBy: editor.username,
        });
        const executionId = await workflows.start(workflow.id, editor);
        const execution = await workflows.wait(executionId, 'completed', editor, 'report');
        const expected = { owner: creator, initiator: editor }[mode];
        expect(execution).toMatchObject({
          status: 'completed',
          executedBy: editor.uid,
          triggeredBy: 'manual',
          isTestRun: false,
          effectiveIdentity: { type: 'user', mode, username: expected.username },
          stepExecutions: expect.arrayContaining([
            expect.objectContaining({
              stepId: 'authenticate',
              output: { username: expected.username },
            }),
          ]),
        });

        const output = execution.stepExecutions.find(({ stepId }) => stepId === 'report')?.output;
        expect(JSON.stringify(output)).toContain(
          `edited: ${editor.uid} manual ${mode} ${expected.username} ${expected.username}`
        );

        await expect
          .poll(
            async () => {
              const list = await apiClient.get(`${path}/executions`, { headers: editor.headers });
              expect(list).toHaveStatusCode(200);
              return list.body.results[0];
            },
            { timeout: EXECUTION_TIMEOUT }
          )
          .toMatchObject({
            id: execution.id,
            status: 'completed',
            executedBy: editor.uid,
            effectiveIdentity: { mode, username: expected.username },
          });
      }
    );
  }

  apiTest(
    'allows ordinary edits but reserves mode changes for the creator',
    async ({ apiClient, workflows, creator, editor }) => {
      const workflow = await workflows.create({ yaml: workflowYaml('initiator') });
      const path = `${workflowPath}/${workflow.id}`;
      const read = await apiClient.get(path, { headers: editor.headers });
      expect(read).toHaveStatusCode(200);
      expect(read.body).toMatchObject({
        permissions: { edit: true },
        run_as_permissions: {
          owner: { allowed: false, reason: 'not_owner' },
          initiator: { allowed: false, reason: 'not_owner' },
        },
      });
      const denied = await apiClient.put(path, {
        headers: editor.headers,
        body: { yaml: workflowYaml('owner') },
      });
      expect(denied).toHaveStatusCode(403);
      expect(denied.body.message).toContain('can select or remove a Run as mode');
      const editedYaml = `${workflow.yaml}\ndescription: Ordinary edit\n`;
      const edit = await apiClient.put(path, {
        headers: editor.headers,
        body: { yaml: editedYaml, version: workflow.version },
      });
      expect(edit).toHaveStatusCode(200);
      expect(workflow.version).toBe(1);
      expect(edit.body.version).toBe(2);
      const stale = await apiClient.put(path, {
        headers: creator.headers,
        body: { yaml: workflowYaml('owner'), version: workflow.version },
      });
      expect(stale).toHaveStatusCode(409);
      const saved = await apiClient.get(path, { headers: creator.headers });
      expect(saved).toHaveStatusCode(200);
      expect(saved.body).toMatchObject({
        description: 'Ordinary edit',
        definition: { settings: { run_as: 'initiator' } },
        access_control: publicAccess,
      });
    }
  );

  apiTest(
    'rejects an unsupported schedule without changing the saved mode',
    async ({ apiClient, workflows, creator }) => {
      const workflow = await workflows.create({ yaml: workflowYaml('owner') });
      const path = `${workflowPath}/${workflow.id}`;
      const denied = await apiClient.put(path, {
        headers: creator.headers,
        body: { yaml: workflowYaml('initiator', 'scheduled\n    with:\n      every: 1h') },
      });
      expect(denied).toHaveStatusCode(400);
      expect(denied.body.message).toContain('Run as initiator does not support schedules');
      const saved = await apiClient.get(path, { headers: creator.headers });
      expect(saved).toHaveStatusCode(200);
      expect(saved.body).toMatchObject({ yaml: workflow.yaml, version: workflow.version });
    }
  );

  apiTest(
    'omitting run_as on API creation leaves legacy YAML and visibility alone',
    async ({ apiClient, workflows, creator }) => {
      const yaml = workflowYaml(undefined);
      const { id } = await workflows.create({ yaml });
      const saved = await readWorkflow(apiClient, id, creator);
      expect(saved).toMatchObject({ yaml, access_control: publicAccess });
      expect(saved.definition?.settings?.run_as).toBeUndefined();
    }
  );

  for (const mode of ['owner', 'initiator'] as const) {
    apiTest(
      `the creator starts their own ${mode} workflow after another user edits a step`,
      async ({ apiClient, workflows, creator, editor }) => {
        apiTest.setTimeout(RUN_TIMEOUT);
        const { id } = await workflows.create({
          yaml: workflowYaml(mode),
          access_control: publicAccess,
        });
        const yaml = workflowYaml(mode, 'manual', authenticationStep + report);
        await workflows.update(id, { yaml }, editor);
        const saved = await readWorkflow(apiClient, id, creator);
        expect(saved).toMatchObject({ yaml, run_as_owner: { username: creator.username } });
        const run = await workflows.wait(await workflows.start(id), 'completed', creator, 'report');
        expect(run).toMatchObject({
          executedBy: creator.uid,
          effectiveIdentity: { mode, username: creator.username },
        });
        const output = run.stepExecutions.find(({ stepId }) => stepId === 'report')?.output;
        expect(JSON.stringify(output)).toContain(
          `edited: ${creator.uid} manual ${mode} ${creator.username} ${creator.username}`
        );
      }
    );
  }
});
