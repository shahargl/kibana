/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { expect } from '@kbn/scout/ui';
import { spaceTest as test } from '../../../scout/ui/fixtures';
import { getDummyWorkflowYaml } from '../../../scout/ui/fixtures/workflows';

const requireWorkflowId = (id?: string): string => {
  if (!id || id === 'create') throw new Error('Workflow was not created');
  return id;
};

test.describe('Access and Run as', { tag: '@local-stateful-classic' }, () => {
  let workflowId: string | undefined;
  let path: string;
  let headers: Record<string, string>;

  test.beforeAll(async ({ scoutSpace, samlAuth }) => {
    path = `s/${scoutSpace.id}/api/workflows/workflow`;
    headers = {
      ...(await samlAuth.asInteractiveUser('admin')).cookieHeader,
      'kbn-xsrf': 'scout',
      'elastic-api-version': '2023-10-31',
    };
  });

  test.afterEach(async ({ apiClient }) => {
    if (!workflowId) return;
    const id = workflowId;
    workflowId = undefined;
    const removed = await apiClient.delete(`${path}/${id}?force=true&acknowledgeAclLoss=true`, {
      headers,
    });
    expect(removed.statusCode).toBe(200);
  });

  test('defaults to private and lets the creator share on the first save', async ({
    browserAuth,
    page,
    pageObjects,
    apiClient,
  }) => {
    await browserAuth.loginAsAdmin();
    const editor = pageObjects.workflowEditor;
    await editor.gotoNewWorkflow();
    await expect(page.getByText('Runs as: you (Owner)', { exact: true })).toBeVisible();
    await page.testSubj.locator('appHeader').hover();
    await page.testSubj.click('~shareTopNavButton');
    const access = page.testSubj.locator('runAsAccessSection');
    await expect(access).toContainText('Save the workflow before adding individual users.');
    await access.getByText('Public', { exact: true }).click();
    await expect(access).toContainText('including connectors');
    await page.testSubj.click('workflowAccessAndRunAsApply');
    await editor.saveWorkflow();
    workflowId = requireWorkflowId(new URL(page.url()).pathname.split('/').at(-1));
    const saved = await apiClient.get(`${path}/${workflowId}`, { headers });
    expect(saved.statusCode).toBe(200);
    expect(saved.body).toMatchObject({
      version: 1,
      definition: { settings: { run_as: 'owner' } },
      access_control: { access_mode: 'public' },
    });
  });

  test('another editor can open the panel but cannot choose either user mode', async ({
    apiClient,
    browserAuth,
    page,
    pageObjects,
  }) => {
    const created = await apiClient.post(path, {
      headers,
      body: {
        yaml: getDummyWorkflowYaml('Shared workflow').replace(
          'triggers:',
          'settings:\n  run_as: owner\ntriggers:'
        ),
        access_control: { access_mode: 'public', entries: [] },
      },
    });
    expect(created.statusCode).toBe(200);
    workflowId = requireWorkflowId(created.body.id);
    await browserAuth.loginAsPrivilegedUser();
    await pageObjects.workflowEditor.gotoWorkflow(workflowId);
    await page.testSubj.locator('appHeader').hover();
    await page.testSubj.click('~shareTopNavButton');
    await expect(page.testSubj.locator('runAsModeOwner')).toBeDisabled();
    await expect(page.testSubj.locator('runAsModeInitiator')).toBeDisabled();
    await expect(page.testSubj.locator('runAsModeDescription')).toContainText(
      created.body.run_as_owner.username
    );
  });
});
