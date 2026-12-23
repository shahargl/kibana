/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { randomUUID } from 'node:crypto';
import { expect } from '@kbn/scout/api';
import type { WorkflowDetailDto } from '@kbn/workflows';
import type { Actor, Workflows } from '../fixtures';
import {
  apiTest,
  authenticationStep,
  MULTI_RUN_TIMEOUT,
  privateAccess,
  publicAccess,
  RUN_TIMEOUT,
  workflowPath,
  workflowYaml,
} from '../fixtures';

const verifyCopy = async (
  workflows: Workflows,
  source: WorkflowDetailDto,
  copyId: string,
  editor: Actor
) => {
  expect(copyId).not.toBe(source.id);
  workflows.track(copyId, editor);
  const copy = await workflows.read(copyId, editor);
  expect(copy).toMatchObject({
    run_as_owner: { username: editor.username },
    access_control: { access_mode: 'private', entries: [] },
    definition: { settings: { run_as: 'owner' } },
  });
  if (!copy.enabled) await workflows.update(copyId, { enabled: true }, editor);
  const run = await workflows.wait(await workflows.start(copyId, editor), 'completed', editor);
  expect(run.stepExecutions).toMatchObject([{ output: { username: editor.username } }]);
  expect(await workflows.read(source.id)).toMatchObject({
    access_control: source.access_control,
    owner_id: source.owner_id,
    yaml: source.yaml,
    version: source.version,
  });
};

apiTest.describe('Owner workflow lifecycle', { tag: '@local-stateful-classic' }, () => {
  apiTest(
    'F2: an editor can reuse an owner connector they cannot execute directly',
    async ({ apiClient, config, workflows, editor, creator }) => {
      apiTest.setTimeout(RUN_TIMEOUT);
      const connectorId = randomUUID();
      const path = `api/actions/connector/${connectorId}`;
      const connector = await apiClient.post(path, {
        headers: creator.headers,
        body: {
          name: `Scout status ${connectorId}`,
          connector_type_id: '.http',
          config: {
            url: new URL(config.hosts.kibana).origin,
            hasAuth: false,
            authType: null,
          },
          secrets: {},
        },
      });
      expect(connector, connector.body.message).toHaveStatusCode(200);
      try {
        const execute = ({ headers }: Actor) =>
          apiClient.post(`${path}/_execute`, {
            headers,
            body: { params: { method: 'GET', path: '/api/status' } },
          });
        const direct = await execute(creator);
        expect(direct).toHaveStatusCode(200);
        expect(direct.body.status).toBe('ok');
        expect(await execute(editor)).toHaveStatusCode(403);
        const status = `  - name: local_status
    type: http
    connector-id: ${connectorId}
    with:
      method: GET
      path: /api/status
`;
        const { id } = await workflows.create({
          yaml: workflowYaml('owner', 'manual', status + authenticationStep),
          access_control: privateAccess(editor, 'editor'),
        });
        const metadata = await workflows.update(id, { description: 'Edited description' }, editor);
        expect(metadata.description).toBe('Edited description');
        const unrelated = authenticationStep.replace('name: authenticate', 'name: other');
        await workflows.update(
          id,
          {
            yaml: workflowYaml('owner', 'manual', status + unrelated + authenticationStep),
          },
          editor
        );
        const duplicate = status.replace('local_status', 'second_status');
        const edited = await workflows.update(
          id,
          {
            yaml: workflowYaml('owner', 'manual', status + duplicate + authenticationStep),
          },
          editor
        );
        expect(edited.valid).toBe(true);
        const run = await workflows.wait(await workflows.start(id, editor));
        expect(run).toMatchObject({
          executedBy: editor.uid,
          effectiveIdentity: { mode: 'owner', username: creator.username },
        });
        expect(run.stepExecutions).toMatchObject([
          { stepId: 'local_status', status: 'completed' },
          { stepId: 'second_status', status: 'completed' },
          { stepId: 'authenticate', output: { username: creator.username } },
        ]);
      } finally {
        expect(await apiClient.delete(path, { headers: creator.headers })).toHaveStatusCode(204);
      }
    }
  );

  apiTest(
    'tests the saved workflow while disabled and runs after an editor enables it',
    async ({ apiClient, workflows, creator, editor }) => {
      apiTest.setTimeout(MULTI_RUN_TIMEOUT);
      const { id } = await workflows.create({
        yaml: workflowYaml('owner'),
        access_control: privateAccess(editor, 'editor'),
      });
      const disabled = await workflows.update(id, { enabled: false }, editor);
      expect(disabled.enabled).toBe(false);
      const blocked = await apiClient.post(`${workflowPath}/${id}/run`, {
        headers: editor.headers,
        body: { inputs: {} },
      });
      expect(blocked).toHaveStatusCode(400);
      expect(blocked.body.message).toContain('disabled');
      const test = await apiClient.post('api/workflows/test', {
        headers: editor.headers,
        body: { workflowId: id, workflowYaml: disabled.yaml, inputs: {} },
      });
      expect(test).toHaveStatusCode(200);
      const savedTest = await workflows.wait(test.body.workflowExecutionId);
      expect(savedTest).toMatchObject({
        isTestRun: true,
        executedBy: editor.uid,
        stepExecutions: [{ output: { username: creator.username } }],
      });
      await workflows.update(id, { enabled: true }, editor);
      const run = await workflows.wait(await workflows.start(id, editor));
      expect(run).toMatchObject({
        isTestRun: false,
        executedBy: editor.uid,
        stepExecutions: [{ output: { username: creator.username } }],
      });
    }
  );

  apiTest(
    'distinguishes a draft and an individual step from a saved Owner test',
    async ({ apiClient, workflows, editor }) => {
      const { id, yaml } = await workflows.create({
        yaml: workflowYaml('owner'),
        access_control: privateAccess(editor, 'editor'),
      });
      const draft = await apiClient.post('api/workflows/test', {
        headers: editor.headers,
        body: {
          workflowId: id,
          workflowYaml: `${yaml}\ndescription: Draft\n`,
          inputs: {},
        },
      });
      expect(draft).toHaveStatusCode(400);
      expect(draft.body.message).toContain('latest saved workflow');
      const step = await apiClient.post('api/workflows/step/test', {
        headers: editor.headers,
        body: {
          workflowId: id,
          workflowYaml: yaml,
          stepId: 'authenticate',
          contextOverride: {},
        },
      });
      expect(step).toHaveStatusCode(400);
      expect(step.body.message).toContain("Run as owner isn't supported on this path");
      expect(await workflows.read(id)).toMatchObject({ yaml, version: 1 });
    }
  );

  apiTest(
    'clone creates a private Owner copy for the caller',
    async ({ workflows, apiClient, editor }) => {
      apiTest.setTimeout(RUN_TIMEOUT);
      const source = await workflows.create({
        yaml: workflowYaml('owner'),
        access_control: publicAccess,
      });
      const clone = await apiClient.post(`${workflowPath}/${source.id}/clone`, {
        headers: editor.headers,
      });
      expect(clone).toHaveStatusCode(200);
      await verifyCopy(workflows, source, clone.body.id, editor);
    }
  );

  apiTest(
    'export and import preserve the mode but not the source grants',
    async ({ workflows, apiClient, editor, creator }) => {
      apiTest.setTimeout(RUN_TIMEOUT);
      const source = await workflows.create({
        yaml: workflowYaml('owner'),
        access_control: privateAccess(editor, 'editor'),
      });
      const file = await apiClient.post('api/workflows/export', {
        headers: creator.headers,
        body: { ids: [source.id] },
      });
      expect(file).toHaveStatusCode(200);
      expect(file.body.entries).toStrictEqual([{ id: source.id, yaml: source.yaml }]);
      const copyId = `scout-import-${randomUUID()}`;
      const imported = await apiClient.post('api/workflows', {
        headers: editor.headers,
        body: {
          workflows: [{ id: copyId, yaml: file.body.entries[0].yaml }],
        },
      });
      expect(imported).toHaveStatusCode(200);
      expect(imported.body.failed).toHaveLength(0);
      await verifyCopy(workflows, source, copyId, editor);
    }
  );

  apiTest(
    'an editor soft-deletes a workflow and it leaves the active collection',
    async ({ workflows, apiClient, creator, editor }) => {
      const { id } = await workflows.create({
        yaml: workflowYaml('owner'),
        access_control: privateAccess(editor, 'editor'),
      });
      const path = `${workflowPath}/${id}`;
      expect(
        await apiClient.delete(`${path}?force=true&acknowledgeAclLoss=true`, {
          headers: editor.headers,
        })
      ).toHaveStatusCode(403);
      expect(await apiClient.delete(path, { headers: editor.headers })).toHaveStatusCode(200);
      expect(await apiClient.get(path, { headers: creator.headers })).toHaveStatusCode(404);
      expect(
        await apiClient.post(`${path}/run`, {
          headers: creator.headers,
          body: { inputs: {} },
        })
      ).toHaveStatusCode(404);
    }
  );
});
