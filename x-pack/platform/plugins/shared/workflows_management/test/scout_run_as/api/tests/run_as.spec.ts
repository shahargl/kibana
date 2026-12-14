/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { randomUUID } from 'node:crypto';
import type { ApiClientFixture } from '@kbn/scout';
import { apiTest } from '@kbn/scout';
import { expect } from '@kbn/scout/api';
import type {
  CreateWorkflowCommand,
  WorkflowDetailDto,
  WorkflowExecutionDto,
} from '@kbn/workflows';

const workflowPath = 'api/workflows/workflow';
const publicAccess = { access_mode: 'public' as const, entries: [] };
const POLL_TIMEOUT_MS = 60_000;
const RUN_TEST_TIMEOUT_MS = 90_000;

const workflowYaml = (
  mode: 'owner' | 'initiator',
  trigger = 'manual'
) => `name: Scout run as ${mode}
enabled: true
settings:
  run_as: ${mode}
triggers:
  - type: ${trigger}
steps:
  - name: authenticate
    type: elasticsearch.request
    with:
      method: GET
      path: /_security/_authenticate?filter_path=username
`;

const getUser = async (apiClient: ApiClientFixture, cookieHeader: Record<string, string>) => {
  const headers = {
    ...cookieHeader,
    'kbn-xsrf': 'scout',
    'x-elastic-internal-origin': 'kibana',
    'elastic-api-version': '2023-10-31',
  };
  const profile = await apiClient.get('internal/security/user_profile', { headers });
  expect(profile).toHaveStatusCode(200);
  const { uid, user } = profile.body;
  return { headers, uid: uid as string, username: user.username as string };
};

apiTest.describe('Workflow Run as modes', { tag: '@local-stateful-classic' }, () => {
  let creator: Awaited<ReturnType<typeof getUser>>;
  let editor: Awaited<ReturnType<typeof getUser>>;
  let workflowId: string | undefined;

  apiTest.beforeAll(async ({ apiClient, samlAuth }) => {
    const creatorSession = await samlAuth.asInteractiveUser('editor');
    const editorSession = await samlAuth.asInteractiveUser({
      elasticsearch: { cluster: [] },
      kibana: [{ base: [], feature: { workflowsManagement: ['all'] }, spaces: ['default'] }],
    });
    creator = await getUser(apiClient, creatorSession.cookieHeader);
    editor = await getUser(apiClient, editorSession.cookieHeader);
    expect(editor.username).not.toBe(creator.username);
    expect(editor.uid).not.toBe(creator.uid);
  });

  const create = async (
    apiClient: ApiClientFixture,
    body: CreateWorkflowCommand
  ): Promise<WorkflowDetailDto> => {
    const response = await apiClient.post(workflowPath, {
      headers: creator.headers,
      body: { ...body, id: `scout-run-as-${randomUUID()}` },
    });
    expect(response).toHaveStatusCode(200);
    workflowId = response.body.id;
    expect(response.body).toMatchObject({ valid: true, enabled: true });
    return response.body;
  };

  apiTest.afterEach(async ({ apiClient }) => {
    if (!workflowId) return;
    const id = workflowId;
    workflowId = undefined;
    const removed = await apiClient.delete(
      `${workflowPath}/${id}?force=true&acknowledgeAclLoss=true`,
      { headers: creator.headers }
    );
    expect(removed).toHaveStatusCode(200);
  });

  apiTest('defaults Owner to private and hides it from another editor', async ({ apiClient }) => {
    const workflow = await create(apiClient, { yaml: workflowYaml('owner') });
    expect(workflow).toMatchObject({
      owner_id: creator.uid,
      access_control: { access_mode: 'private', entries: [] },
      run_as_permissions: { owner: { allowed: true }, initiator: { allowed: true } },
    });
    const path = `${workflowPath}/${workflow.id}`;
    expect(await apiClient.get(path, { headers: editor.headers })).toHaveStatusCode(404);
    expect(
      await apiClient.post(`${path}/run`, { headers: editor.headers, body: { inputs: {} } })
    ).toHaveStatusCode(404);
  });

  for (const mode of ['owner', 'initiator'] as const) {
    apiTest(`runs a public ${mode} workflow started by another editor`, async ({ apiClient }) => {
      apiTest.setTimeout(RUN_TEST_TIMEOUT_MS);
      const workflow = await create(apiClient, {
        yaml: workflowYaml(mode),
        access_control: publicAccess,
      });
      expect(workflow.access_control).toMatchObject(publicAccess);
      const path = `${workflowPath}/${workflow.id}`;
      const edit = await apiClient.put(path, {
        headers: editor.headers,
        body: { description: 'Edited without changing Run as' },
      });
      expect(edit).toHaveStatusCode(200);
      const run = await apiClient.post(`${path}/run`, {
        headers: editor.headers,
        body: { inputs: {} },
      });
      expect(run).toHaveStatusCode(200);
      const executionPath = `api/workflows/executions/${run.body.workflowExecutionId}?includeOutput=true`;
      const expected = { owner: creator, initiator: editor }[mode];
      // Step output can become searchable after the execution has already completed.
      await expect
        .poll(
          async () => {
            const response = await apiClient.get(executionPath, { headers: editor.headers });
            expect(response).toHaveStatusCode(200);
            const execution: WorkflowExecutionDto = response.body;
            const step = execution.stepExecutions?.find(({ stepId }) => stepId === 'authenticate');
            return {
              status: execution.status,
              executedBy: execution.executedBy,
              effectiveIdentity: execution.effectiveIdentity,
              output: step?.output,
            };
          },
          { timeout: POLL_TIMEOUT_MS }
        )
        .toMatchObject({
          status: 'completed',
          executedBy: editor.uid,
          effectiveIdentity: { type: 'user', mode, username: expected.username },
          output: { username: expected.username },
        });

      // Hard delete checks for running executions via search, which can lag the real-time GET.
      await expect
        .poll(
          async () => {
            const list = await apiClient.get(`${path}/executions`, { headers: editor.headers });
            expect(list).toHaveStatusCode(200);
            return list.body.results[0]?.status;
          },
          { timeout: POLL_TIMEOUT_MS }
        )
        .toBe('completed');
    });
  }

  apiTest(
    'allows ordinary edits but reserves mode changes for the creator',
    async ({ apiClient }) => {
      const workflow = await create(apiClient, { yaml: workflowYaml('initiator') });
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
    async ({ apiClient }) => {
      const workflow = await create(apiClient, { yaml: workflowYaml('owner') });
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
});
