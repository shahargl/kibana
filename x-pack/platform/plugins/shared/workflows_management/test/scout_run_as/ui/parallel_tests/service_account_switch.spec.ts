/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { randomUUID } from 'node:crypto';
import { expect } from '@kbn/scout/ui';
import { spaceTest as test } from '../../../scout/ui/fixtures';
import { getDummyWorkflowYaml } from '../../../scout/ui/fixtures/workflows';
import { cleanupEsServiceAccounts } from '../../../scout_service_accounts/api/fixtures/cleanup_es_service_accounts';

test.describe('Service account removal in the editor', { tag: '@local-stateful-classic' }, () => {
  let path: string;
  let admin: Record<string, string>;
  let accountId: string;
  let workflowId: string | undefined;

  test.beforeAll(async ({ apiClient, samlAuth, scoutSpace }) => {
    path = `s/${scoutSpace.id}/api/workflows/workflow`;
    admin = {
      ...(await samlAuth.asInteractiveUser('admin')).cookieHeader,
      'kbn-xsrf': 'scout',
      'elastic-api-version': '2023-10-31',
      'x-elastic-internal-origin': 'kibana',
    };
    const account = await apiClient.post(`s/${scoutSpace.id}/internal/security/service_account`, {
      headers: admin,
      body: { name: `scout-${randomUUID()}`, roles: ['viewer'] },
    });
    expect(account.statusCode).toBe(200);
    accountId = account.body.id;
  });

  test.afterEach(async ({ apiClient }) => {
    if (!workflowId) return;
    const id = workflowId;
    workflowId = undefined;
    const removed = await apiClient.delete(`${path}/${id}?force=true&acknowledgeAclLoss=true`, {
      headers: admin,
    });
    expect(removed.statusCode).toBe(200);
  });

  test.afterAll(async ({ config, esClient }) => {
    if (accountId) await cleanupEsServiceAccounts(esClient, config, [accountId]);
  });

  test('both pickers explain why the creator cannot remove a binding without manage_security', async ({
    apiClient,
    samlAuth,
    browserAuth,
    pageObjects,
    page,
  }) => {
    const creator = await samlAuth.asInteractiveUser('editor');
    const yaml = getDummyWorkflowYaml('Bound by another editor').replace(
      'triggers:',
      'settings:\n  run_as: owner\ntriggers:'
    );
    const created = await apiClient.post(path, {
      headers: { ...admin, ...creator.cookieHeader },
      body: { yaml, access_control: { access_mode: 'public', entries: [] } },
    });
    expect(created.statusCode).toBe(200);
    workflowId = created.body.id;
    if (!workflowId) throw new Error('Workflow was not created');
    const bound = await apiClient.put(`${path}/${workflowId}`, {
      headers: admin,
      body: { yaml: yaml.replace('run_as: owner', `run_as: ${accountId}`) },
    });
    expect(bound.statusCode).toBe(200);
    await browserAuth.loginAs('editor');
    const editor = pageObjects.workflowEditor;
    await editor.gotoWorkflow(workflowId);
    await editor.openAccessAndRunAs();
    await expect(page.testSubj.locator('runAsModeOwner')).toBeDisabled();
    await expect(page.testSubj.locator('runAsModeInitiator')).toBeDisabled();
    await editor.hoverDisabledRunAsOption('Owner');
    const reason = 'Removing the service account requires the manage_security privilege.';
    await expect(page.getByRole('tooltip')).toContainText(reason);
    await editor.closeAccessAndRunAs('cancel');
    await editor.openSavedRunAsPicker();
    await expect(page.testSubj.locator('runAsModeOwner')).toBeDisabled();
    await expect(page.testSubj.locator('runAsModeInitiator')).toBeDisabled();
    await editor.hoverDisabledRunAsOption('Initiator');
    await expect(page.getByRole('tooltip')).toContainText(reason);
    await expect(page.testSubj.locator('workflowAccessAndRunAsApply')).toBeDisabled();
  });

  for (const mode of ['owner', 'initiator'] as const) {
    test(`an authorized creator switches a service account to ${mode} and saves`, async ({
      apiClient,
      browserAuth,
      pageObjects,
    }) => {
      const yaml = getDummyWorkflowYaml('Unbind in the UI').replace(
        'triggers:',
        `settings:\n  run_as: ${accountId}\ntriggers:`
      );
      const created = await apiClient.post(path, { headers: admin, body: { yaml } });
      expect(created.statusCode).toBe(200);
      workflowId = created.body.id;
      if (!workflowId) throw new Error('Workflow was not created');
      await browserAuth.loginAsAdmin();
      const editor = pageObjects.workflowEditor;
      await editor.gotoWorkflow(workflowId);
      await editor.openAccessAndRunAs();
      if (mode === 'owner') await editor.selectOwnerMode();
      else await editor.selectInitiatorMode();
      await editor.closeAccessAndRunAs('apply');
      await editor.saveWorkflow();
      const saved = await apiClient.get(`${path}/${workflowId}`, { headers: admin });
      expect(saved.statusCode).toBe(200);
      expect(saved.body.definition.settings.run_as).toBe(mode);
      expect(saved.body.access_control.access_mode).toBe(mode === 'owner' ? 'private' : 'public');
    });
  }
});
