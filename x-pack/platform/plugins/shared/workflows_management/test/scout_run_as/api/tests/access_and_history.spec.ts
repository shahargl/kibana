/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { expect } from '@kbn/scout/api';
import type { WorkflowExecutionListDto } from '@kbn/workflows';
import {
  apiTest,
  MULTI_RUN_TIMEOUT,
  privateAccess,
  publicAccess,
  readWorkflow,
  RUN_TIMEOUT,
  SEARCH_TIMEOUT,
  workflowPath,
  workflowRole,
  workflowYaml,
} from '../fixtures';

apiTest.describe('Run as sharing and history', { tag: '@local-stateful-classic' }, () => {
  apiTest(
    'A2: a scoped API key records its user as the workflow creator and owner',
    async ({ apiClient, workflows, apiCaller, admin }) => {
      const { id } = await workflows.create({ yaml: workflowYaml('initiator') }, apiCaller);
      expect(await readWorkflow(apiClient, id, admin)).toMatchObject({
        createdBy: apiCaller.username,
        owner_id: apiCaller.uid,
        run_as_owner: { username: apiCaller.username },
      });
    }
  );

  for (const mode of ['owner', 'initiator'] as const) {
    apiTest(
      `D4: an API key starts a run in ${mode} mode and history names the key's user`,
      async ({ apiClient, workflows, creator, apiCaller }) => {
        apiTest.setTimeout(RUN_TIMEOUT);
        const { id } = await workflows.create({
          yaml: workflowYaml(mode),
          access_control: publicAccess,
        });
        const start = await apiClient.post(`${workflowPath}/${id}/run`, {
          headers: apiCaller.headers,
          body: { inputs: {} },
        });
        expect(start).toHaveStatusCode(200);
        const run = await workflows.wait(start.body.workflowExecutionId);
        const { username } = { owner: creator, initiator: apiCaller }[mode];
        expect(run).toMatchObject({
          executedByUser: { username: apiCaller.username },
          effectiveIdentity: { mode, username },
          stepExecutions: [{ output: { username } }],
        });
      }
    );
  }

  apiTest(
    'A3: neither the creator nor an administrator can transfer the run owner on update',
    async ({ workflows, creator, editor, admin, apiClient }) => {
      const source = await workflows.create({
        yaml: workflowYaml('owner'),
        access_control: publicAccess,
      });
      for (const { headers, username } of [creator, admin]) {
        const description = `Edited by ${username}`;
        const response = await apiClient.put(`${workflowPath}/${source.id}`, {
          headers,
          body: {
            description,
            run_as_owner: {
              username: editor.username,
              profile_uid: editor.uid,
            },
          },
        });
        // The update schema strips unknown fields, so check the saved owner, not just the status.
        expect(response).toHaveStatusCode(200);
        expect(await workflows.read(source.id)).toMatchObject({
          description,
          owner_id: creator.uid,
          run_as_owner: { username: creator.username },
        });
      }
    }
  );

  apiTest(
    'records the caller on a private Owner creation, not a fixed user',
    async ({ apiClient, workflows, editor }) => {
      apiTest.setTimeout(RUN_TIMEOUT);
      const { id } = await workflows.create({ yaml: workflowYaml('owner') }, editor);
      const saved = await readWorkflow(apiClient, id, editor);
      expect(saved).toMatchObject({
        owner_id: editor.uid,
        run_as_owner: { username: editor.username },
        access_control: { access_mode: 'private', entries: [] },
      });
      const execution = await workflows.wait(
        await workflows.start(saved.id, editor),
        'completed',
        editor
      );
      expect(execution.stepExecutions).toMatchObject([{ output: { username: editor.username } }]);
    }
  );

  for (const role of ['viewer', 'executor', 'editor'] as const) {
    apiTest(
      `shares and removes a private ${role} grant without changing YAML`,
      async ({ apiClient, workflows, creator, editor }) => {
        const { id, yaml, version, lastUpdatedAt } = await workflows.create({
          yaml: workflowYaml('owner'),
        });
        const access = privateAccess(editor, role);
        const shared = await workflows.update(id, {
          access_control: access,
          version,
          if_last_updated_at: lastUpdatedAt,
        });
        expect(shared).toMatchObject({
          access_control: access,
          yaml,
          version,
          owner_id: creator.uid,
          run_as_owner: { username: creator.username },
        });
        const editorView = await workflows.read(id, editor);
        expect(editorView).toMatchObject({
          permissions: {
            read: true,
            edit: role === 'editor',
            execute: role !== 'viewer',
            manage: false,
          },
          createdBy: creator.username,
        });
        expect(editorView.run_as_owner).toBeUndefined();
        const publish = await apiClient.put(`internal/workflows/${id}/access_control`, {
          headers: editor.headers,
          body: publicAccess,
        });
        expect(publish).toHaveStatusCode(403);
        const unshared = await workflows.update(id, {
          access_control: { access_mode: 'private', entries: [] },
          version,
          if_last_updated_at: shared.lastUpdatedAt,
        });
        expect(unshared).toMatchObject({
          yaml,
          version,
          owner_id: creator.uid,
        });
        expect(
          await apiClient.get(`${workflowPath}/${id}`, {
            headers: editor.headers,
          })
        ).toHaveStatusCode(404);
      }
    );
  }

  apiTest(
    'B3: a private viewer can see the workflow but cannot run it',
    async ({ apiClient, workflows, editor }) => {
      const { id } = await workflows.create({
        yaml: workflowYaml('owner'),
        access_control: privateAccess(editor, 'viewer'),
      });
      const { headers } = editor;
      expect(await apiClient.get(`${workflowPath}/${id}`, { headers })).toHaveStatusCode(200);
      const run = await apiClient.post(`${workflowPath}/${id}/run`, {
        headers,
        body: { inputs: {} },
      });
      expect(run).toHaveStatusCode(403);
    }
  );

  apiTest(
    'B3: a private Executor grant still requires the space execute privilege',
    async ({ apiClient, workflows, editor, samlAuth }) => {
      const { id } = await workflows.create({
        yaml: workflowYaml('owner'),
        access_control: privateAccess(editor, 'executor'),
      });
      const { headers } = editor;
      try {
        await samlAuth.setCustomRole({
          elasticsearch: { cluster: [] },
          kibana: [{ base: [], feature: { workflowsManagement: ['read'] }, spaces: ['default'] }],
        });
        expect(await apiClient.get(`${workflowPath}/${id}`, { headers })).toHaveStatusCode(200);
        const run = await apiClient.post(`${workflowPath}/${id}/run`, {
          headers,
          body: { inputs: {} },
        });
        expect(run).toHaveStatusCode(403);
      } finally {
        await samlAuth.setCustomRole(workflowRole);
      }
    }
  );

  for (const role of ['executor', 'editor'] as const) {
    apiTest(
      `a private ${role} grant lets the caller run as the owner`,
      async ({ apiClient, workflows, creator, editor }) => {
        apiTest.setTimeout(RUN_TIMEOUT);
        const { id } = await workflows.create({
          yaml: workflowYaml('owner'),
        });
        await workflows.update(id, {
          access_control: privateAccess(editor, role),
        });
        const saved = await readWorkflow(apiClient, id, editor);
        expect(saved.permissions?.execute).toBe(true);
        const run = await workflows.wait(await workflows.start(id, editor));
        expect(run).toMatchObject({
          executedBy: editor.uid,
          effectiveIdentity: { mode: 'owner', username: creator.username },
          stepExecutions: [{ output: { username: creator.username } }],
        });
      }
    );
  }

  apiTest(
    'distinguishes management from editing and creator choices',
    async ({ apiClient, workflows, admin, creator, editor }) => {
      apiTest.setTimeout(RUN_TIMEOUT);
      const { id, yaml } = await workflows.create({
        yaml: workflowYaml('owner'),
      });
      const path = `${workflowPath}/${id}`;
      const accessPath = `internal/workflows/${id}/access_control`;
      const { headers } = admin;
      expect(await apiClient.get(path, { headers: editor.headers })).toHaveStatusCode(404);
      expect(await workflows.read(id, admin)).toMatchObject({
        yaml,
        owner_id: creator.uid,
        access_control: { access_mode: 'private', entries: [] },
        permissions: {
          manage: true,
          read: true,
          edit: false,
          execute: false,
        },
      });
      expect(
        await apiClient.post(`${path}/run`, { headers, body: { inputs: {} } })
      ).toHaveStatusCode(403);
      expect(
        await apiClient.put(path, {
          headers,
          body: { description: 'Not shared' },
        })
      ).toHaveStatusCode(403);
      const grant = await apiClient.put(accessPath, {
        headers,
        body: privateAccess(admin, 'editor'),
      });
      expect(grant).toHaveStatusCode(200);
      expect(await workflows.read(id, admin)).toMatchObject({
        yaml,
        owner_id: creator.uid,
        permissions: { edit: true, execute: true },
        run_as_owner: { username: creator.username },
        run_as_permissions: {
          owner: { allowed: false, reason: 'not_owner' },
          initiator: { allowed: false, reason: 'not_owner' },
        },
      });
      const change = await apiClient.put(path, {
        headers,
        body: { yaml: workflowYaml('initiator') },
      });
      expect(change).toHaveStatusCode(403);
      const run = await workflows.wait(await workflows.start(id, admin));
      expect(run).toMatchObject({
        executedBy: admin.uid,
        effectiveIdentity: { mode: 'owner', username: creator.username },
        stepExecutions: [{ output: { username: creator.username } }],
      });
    }
  );

  apiTest(
    'rejects a stale combined edit without publishing a private workflow',
    async ({ workflows, apiClient, editor, creator }) => {
      const access = privateAccess(editor, 'editor');
      const original = await workflows.create({
        yaml: workflowYaml('owner'),
        access_control: access,
      });
      const current = await workflows.update(original.id, { description: 'Second tab' }, editor);
      const stale = await apiClient.put(`${workflowPath}/${original.id}`, {
        headers: creator.headers,
        body: {
          description: 'First tab',
          access_control: publicAccess,
          version: original.version,
          if_last_updated_at: original.lastUpdatedAt,
        },
      });
      expect(stale).toHaveStatusCode(409);
      expect(await workflows.read(original.id)).toMatchObject({
        description: 'Second tab',
        version: current.version,
        access_control: access,
        yaml: current.yaml,
      });
    }
  );

  for (const mode of ['initiator', undefined] as const) {
    apiTest(
      `an editor cannot ${mode ? 'select Initiator' : 'remove Owner'} on a shared workflow`,
      async ({ workflows, apiClient, editor }) => {
        const { id, version, yaml } = await workflows.create({
          yaml: workflowYaml('owner'),
          access_control: privateAccess(editor, 'editor'),
        });
        const save = await apiClient.put(`${workflowPath}/${id}`, {
          headers: editor.headers,
          body: { yaml: workflowYaml(mode), version },
        });
        expect(save).toHaveStatusCode(403);
        expect(await workflows.read(id)).toMatchObject({ yaml, version });
      }
    );
  }

  apiTest(
    'switches modes immediately and filters history by the original run identity',
    async ({ workflows, apiClient, creator, editor }) => {
      apiTest.setTimeout(MULTI_RUN_TIMEOUT);
      const { id } = await workflows.create({
        yaml: workflowYaml('initiator'),
        access_control: publicAccess,
      });
      const runAsEditor = async () => workflows.wait(await workflows.start(id, editor));
      const first = await runAsEditor();
      expect(first.stepExecutions).toMatchObject([{ output: { username: editor.username } }]);
      const owner = await workflows.update(id, {
        yaml: workflowYaml('owner'),
      });
      expect(owner.access_control).toMatchObject({
        access_mode: 'private',
        entries: [],
      });
      await workflows.update(id, { access_control: publicAccess });
      const second = await runAsEditor();
      expect(second.stepExecutions).toMatchObject([{ output: { username: creator.username } }]);
      await workflows.update(id, { yaml: workflowYaml('initiator') });
      const third = await runAsEditor();
      expect(third.stepExecutions).toMatchObject([{ output: { username: editor.username } }]);
      const history = async (filters: Record<string, string>) => {
        const response = await apiClient.get(
          `${workflowPath}/${id}/executions?${new URLSearchParams(filters)}`,
          {
            headers: creator.headers,
          }
        );
        expect(response).toHaveStatusCode(200);
        const { results }: WorkflowExecutionListDto = response.body;
        return results;
      };
      await expect
        .poll(async () => (await history({})).length, {
          timeout: SEARCH_TIMEOUT,
        })
        .toBe(3);
      expect(await history({ ranAsProfileUid: creator.uid })).toMatchObject([
        {
          id: second.id,
          executedBy: editor.uid,
          effectiveIdentity: { mode: 'owner', username: creator.username },
        },
      ]);
      expect((await history({ runAsMode: 'initiator' })).map((run) => run.id).sort()).toStrictEqual(
        [first.id, third.id].sort()
      );
      expect(await history({ ranAsProfileUid: editor.uid, runAsMode: 'owner' })).toStrictEqual([]);
    }
  );
});
