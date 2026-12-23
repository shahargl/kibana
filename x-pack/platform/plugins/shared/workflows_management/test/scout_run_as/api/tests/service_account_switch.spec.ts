/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { randomUUID } from 'node:crypto';
import { expect } from '@kbn/scout/api';
import { cleanupEsServiceAccounts } from '../../../scout_service_accounts/api/fixtures/cleanup_es_service_accounts';
import {
  apiTest,
  MULTI_RUN_TIMEOUT,
  publicAccess,
  readWorkflow,
  RUN_TIMEOUT,
  workflowPath,
  workflowYaml,
} from '../fixtures';

apiTest.describe('Run as service account transitions', { tag: '@local-stateful-classic' }, () => {
  let accountId: string;

  apiTest.beforeAll(async ({ apiClient, admin }) => {
    const created = await apiClient.post('internal/security/service_account', {
      headers: admin.headers,
      body: { name: `scout-${randomUUID()}`, roles: ['viewer'] },
    });
    expect(created).toHaveStatusCode(200);
    accountId = created.body.id;
  });

  apiTest.afterAll(async ({ config, esClient }) => {
    if (accountId) await cleanupEsServiceAccounts(esClient, config, [accountId]);
  });

  apiTest(
    'J2: the same editor can read a test document only after a binder selects the service account',
    async ({ workflows, admin, editor, marker, apiClient }) => {
      apiTest.setTimeout(MULTI_RUN_TIMEOUT);
      const yaml = workflowYaml('initiator', 'manual', marker.steps);
      const { id } = await workflows.create({ yaml, access_control: publicAccess }, admin);
      const direct = await workflows.wait(await workflows.start(id, editor), 'failed', editor);
      expect(direct.effectiveIdentity).toMatchObject({
        mode: 'initiator',
        username: editor.username,
      });
      const denied = direct.stepExecutions.find((step) => step.stepId === 'read_marker');
      expect(denied?.status).toBe('failed');
      expect(JSON.stringify(denied?.error)).toContain('security_exception');

      const bound = {
        yaml: yaml.replace('run_as: initiator', `run_as: ${accountId}`),
      };
      const refused = await apiClient.put(`${workflowPath}/${id}`, {
        headers: editor.headers,
        body: bound,
      });
      expect(refused).toHaveStatusCode(403);
      await workflows.update(id, bound, admin);
      const run = await workflows.wait(
        await workflows.start(id, editor),
        'completed',
        editor,
        'read_marker'
      );
      expect(run).toMatchObject({
        executedBy: editor.uid,
        effectiveIdentity: { type: 'service_account', id: accountId },
        stepExecutions: [
          { output: { username: accountId } },
          {
            stepId: 'read_marker',
            output: { _source: { label: marker.index } },
          },
        ],
      });
    }
  );

  apiTest(
    'G2: exporting a service account workflow includes the account ID but no binding or grants',
    async ({ apiClient, workflows, admin }) => {
      const yaml = workflowYaml('owner').replace('run_as: owner', `run_as: ${accountId}`);
      const { id } = await workflows.create({ yaml, access_control: publicAccess }, admin);
      const file = await apiClient.post('api/workflows/export', {
        headers: admin.headers,
        body: { ids: [id] },
      });
      expect(file).toHaveStatusCode(200);
      expect(file.body.entries).toStrictEqual([{ id, yaml }]);
    }
  );

  apiTest(
    'an editor without bind can run an existing service account workflow',
    async ({ apiClient, workflows, editor, admin }) => {
      apiTest.setTimeout(RUN_TIMEOUT);
      const yaml = workflowYaml('owner').replace('run_as: owner', `run_as: ${accountId}`);
      const { id } = await workflows.create({ yaml, access_control: publicAccess }, admin);
      const saved = await readWorkflow(apiClient, id, editor);
      expect(saved.run_as_permissions?.service_account).toMatchObject({
        allowed: false,
        reason: 'needs_bind_permission',
      });
      const run = await workflows.wait(await workflows.start(id, editor), 'completed', editor);
      expect(run).toMatchObject({
        executedBy: editor.uid,
        effectiveIdentity: { type: 'service_account', id: accountId },
        stepExecutions: [{ output: { username: accountId } }],
      });
    }
  );

  for (const mode of ['owner', 'initiator'] as const) {
    apiTest(
      `a creator without unbind permission cannot restore ${mode} after another editor binds`,
      async ({ apiClient, workflows, creator, editor, admin }) => {
        apiTest.setTimeout(MULTI_RUN_TIMEOUT);
        const yaml = workflowYaml(mode);
        const { id } = await workflows.create({
          yaml,
          access_control: publicAccess,
        });
        expect(
          (await workflows.read(id, editor)).run_as_permissions?.service_account
        ).toMatchObject({
          allowed: false,
          reason: 'needs_bind_permission',
        });
        expect((await workflows.read(id, admin)).run_as_permissions?.service_account.allowed).toBe(
          true
        );
        // Cleanup must also work if the creator cannot remove the binding.
        workflows.track(id, admin);
        const bound = await workflows.update(
          id,
          { yaml: yaml.replace(`run_as: ${mode}`, `run_as: ${accountId}`) },
          admin
        );
        expect(bound).toMatchObject({
          run_as_owner: { username: creator.username },
          run_as_permissions: {
            owner: { allowed: false, reason: 'not_owner' },
            initiator: { allowed: false, reason: 'not_owner' },
          },
        });
        const nonCreator = await apiClient.put(`${workflowPath}/${id}`, {
          headers: admin.headers,
          body: { yaml },
        });
        expect(nonCreator).toHaveStatusCode(403);
        expect(nonCreator.body.message).toContain(`Only ${creator.username}`);
        const delegated = await workflows.wait(await workflows.start(id, editor));
        expect(delegated).toMatchObject({
          executedBy: editor.uid,
          effectiveIdentity: { type: 'service_account', id: accountId },
          stepExecutions: [{ output: { username: accountId } }],
        });
        // C4b/c: replace this temporary restriction once Security supports scoped unbinding.
        expect((await workflows.read(id)).run_as_permissions?.[mode]).toStrictEqual({
          allowed: false,
          reason: 'needs_unbind_permission',
        });
        const rejected = await apiClient.put(`${workflowPath}/${id}`, {
          headers: creator.headers,
          body: { yaml, access_control: publicAccess },
        });
        expect(rejected).toHaveStatusCode(403);
        expect(rejected.body.message).toContain('manage_security');
        expect(await workflows.read(id)).toMatchObject({
          yaml: bound.yaml,
          version: bound.version,
          run_as_owner: bound.run_as_owner,
        });
        const unchanged = await workflows.wait(await workflows.start(id, editor));
        expect(unchanged).toMatchObject({
          effectiveIdentity: { type: 'service_account', id: accountId },
          stepExecutions: [{ output: { username: accountId } }],
        });
      }
    );

    apiTest(
      `a creator with unbind permission restores ${mode} and the next run uses that identity`,
      async ({ apiClient, workflows, admin, editor }) => {
        apiTest.setTimeout(MULTI_RUN_TIMEOUT);
        const yaml = workflowYaml(mode);
        const { id } = await workflows.create({ yaml, access_control: publicAccess }, admin);
        const bound = await workflows.update(
          id,
          { yaml: yaml.replace(`run_as: ${mode}`, `run_as: ${accountId}`) },
          admin
        );
        expect(bound.run_as_permissions?.[mode].allowed).toBe(true);
        const delegated = await workflows.wait(
          await workflows.start(id, editor),
          'completed',
          admin
        );
        expect(delegated).toMatchObject({
          effectiveIdentity: { type: 'service_account', id: accountId },
          stepExecutions: [{ output: { username: accountId } }],
        });

        await apiTest.step(`creator restores ${mode}`, async () => {
          const saved = await apiClient.put(`${workflowPath}/${id}`, {
            headers: admin.headers,
            body: { yaml, access_control: publicAccess },
          });
          expect(saved).toHaveStatusCode(200);
          expect(await workflows.read(id, admin)).toMatchObject({
            yaml,
            run_as_owner: bound.run_as_owner,
            definition: { settings: { run_as: mode } },
          });
        });

        const restored = await workflows.wait(
          await workflows.start(id, editor),
          'completed',
          admin
        );
        const { username } = { owner: admin, initiator: editor }[mode];
        expect(restored).toMatchObject({
          executedBy: editor.uid,
          effectiveIdentity: { mode, username },
          stepExecutions: [{ output: { username } }],
        });
      }
    );
  }
});
