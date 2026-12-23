/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { expect } from '@kbn/scout/ui';
import { spaceTest as test } from '../../../scout/ui/fixtures';
import { getDummyWorkflowYaml } from '../../../scout/ui/fixtures/workflows';
import { walkthrough } from '../fixtures/walkthrough';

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

  test('saving the untouched template creates a private Owner workflow', async ({
    apiClient,
    browserAuth,
    page,
    pageObjects,
    samlAuth,
  }) => {
    await browserAuth.loginAs('editor');
    const editor = pageObjects.workflowEditor;
    await editor.gotoNewWorkflow();
    await expect(page.getByText('Runs as: you (Owner)', { exact: true })).toBeVisible();
    await editor.saveWorkflow();
    workflowId = requireWorkflowId(new URL(page.url()).pathname.split('/').at(-1));
    const creator = await samlAuth.asInteractiveUser('editor');
    const saved = await apiClient.get(`${path}/${workflowId}`, {
      headers: { ...headers, ...creator.cookieHeader },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.body).toMatchObject({
      definition: { settings: { run_as: 'owner' } },
      access_control: { access_mode: 'private', entries: [] },
      run_as_owner: { username: (await samlAuth.session.getUserData('editor')).username },
      owner_id: saved.body.run_as_owner.profile_uid,
    });
    const adminRead = await apiClient.get(`${path}/${workflowId}`, { headers });
    expect(adminRead.statusCode).toBe(200);
    expect(adminRead.body.permissions).toMatchObject({
      read: true,
      manage: true,
      edit: false,
      execute: false,
    });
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
    await editor.openAccessAndRunAs();
    const access = page.testSubj.locator('runAsAccessSection');
    await expect(editor.accessMode).toContainText('Private');
    await editor.setAccessMode('public');
    await expect(page.testSubj.locator('entityAccessControlUserSearch')).toHaveCount(0);
    await expect(access).toContainText('including connectors');
    await editor.closeAccessAndRunAs('apply');
    await editor.saveWorkflow();
    workflowId = requireWorkflowId(new URL(page.url()).pathname.split('/').at(-1));
    const saved = await apiClient.get(`${path}/${workflowId}`, { headers });
    expect(saved.statusCode).toBe(200);
    expect(saved.body).toMatchObject({
      version: 1,
      definition: { settings: { run_as: 'owner' } },
      access_control: { access_mode: 'public' },
    });

    await editor.gotoNewWorkflow();
    await expect(page.getByText('Runs as: you (Owner)', { exact: true })).toBeVisible();
    await editor.openAccessAndRunAs();
    await expect(editor.accessMode).toContainText('Private');
    await expect(page.testSubj.locator('entityAccessControlUserSearch')).toBeVisible();
  });

  test('grants a named executor access to a private Owner workflow on the first save', async ({
    apiClient,
    browserAuth,
    page,
    pageObjects,
    samlAuth,
  }) => {
    const recipient = await samlAuth.asInteractiveUser('editor');
    const { username, full_name: fullName, email } = await samlAuth.session.getUserData('editor');
    await browserAuth.loginAsAdmin();
    const editor = pageObjects.workflowEditor;
    await editor.gotoNewWorkflow();
    await editor.openAccessAndRunAs();
    await editor.addAccessUser(fullName || email || username);
    await editor.setAccessRole(username, 'executor');
    await editor.closeAccessAndRunAs('apply');
    await editor.saveWorkflow();
    workflowId = requireWorkflowId(new URL(page.url()).pathname.split('/').at(-1));

    const saved = await apiClient.get(`${path}/${workflowId}`, { headers });
    expect(saved.statusCode).toBe(200);
    expect(saved.body).toMatchObject({
      version: 1,
      definition: { settings: { run_as: 'owner' } },
      access_control: { access_mode: 'private', entries: [{ type: 'user', role: 'executor' }] },
    });
    const shared = await apiClient.get(`${path}/${workflowId}`, {
      headers: { ...headers, ...recipient.cookieHeader },
    });
    expect(shared.statusCode).toBe(200);
    expect(shared.body.permissions).toMatchObject({
      read: true,
      execute: true,
      edit: false,
      manage: false,
    });
  });

  test('Apply preserves the YAML draft and Cancel drops only the latest panel edit', async ({
    browserAuth,
    page,
    pageObjects,
    apiClient,
  }) => {
    const yaml = getDummyWorkflowYaml('Draft synchronization').replace(
      'triggers:',
      'settings:\n  run_as: initiator # keep this comment\ntriggers:'
    );
    const created = await apiClient.post(path, {
      headers,
      body: { yaml, access_control: { access_mode: 'public', entries: [] } },
    });
    expect(created.statusCode).toBe(200);
    workflowId = requireWorkflowId(created.body.id);
    await browserAuth.loginAsAdmin();
    const editor = pageObjects.workflowEditor;
    await editor.gotoWorkflow(workflowId);
    const draft = yaml.replace('Draft synchronization', 'Unsaved name');
    await editor.setYamlEditorValue(draft);
    await editor.openAccessAndRunAs();
    await editor.selectOwnerMode();
    await expect(editor.accessMode).toContainText('Private');
    await editor.closeAccessAndRunAs('apply');
    const staged = draft.replace('run_as: initiator', 'run_as: owner');
    await expect.poll(() => editor.getYamlEditorValue()).toBe(staged);

    await editor.openAccessDialog();
    await editor.setAccessMode('public');
    await expect(page.testSubj.locator('runAsAccessSection')).toContainText('including connectors');
    await editor.closeAccessAndRunAs('cancel');
    await editor.openAccessDialog();
    await expect(editor.accessMode).toContainText('Private');
    await editor.closeAccessAndRunAs('cancel');
    expect(await editor.getYamlEditorValue()).toBe(staged);
    const saved = await apiClient.get(`${path}/${workflowId}`, { headers });
    expect(saved.body).toMatchObject({
      yaml,
      version: 1,
      access_control: { access_mode: 'public' },
    });
  });

  test('an access-only edit enables Save and leaves the YAML and version untouched', async ({
    browserAuth,
    pageObjects,
    apiClient,
  }) => {
    const yaml = getDummyWorkflowYaml('Access only').replace(
      'triggers:',
      'settings:\n  run_as: owner\ntriggers:'
    );
    const created = await apiClient.post(path, { headers, body: { yaml } });
    expect(created.statusCode).toBe(200);
    workflowId = requireWorkflowId(created.body.id);
    await browserAuth.loginAsAdmin();
    const editor = pageObjects.workflowEditor;
    await editor.gotoWorkflow(workflowId);
    await editor.openAccessDialog();
    await expect(editor.accessMode).toContainText('Private');
    await editor.setAccessMode('public');
    await editor.closeAccessAndRunAs('apply');
    await expect(editor.saveButton).toBeEnabled();
    await editor.saveWorkflow();
    const saved = await apiClient.get(`${path}/${workflowId}`, { headers });
    expect(saved.statusCode).toBe(200);
    expect(saved.body).toMatchObject({
      yaml,
      version: 1,
      access_control: { access_mode: 'public' },
    });
  });

  test('an administrator with Manage but not Edit can open access management', async ({
    apiClient,
    samlAuth,
    browserAuth,
    page,
    pageObjects,
  }) => {
    const owner = await samlAuth.asInteractiveUser('editor');
    const created = await apiClient.post(path, {
      headers: { ...headers, ...owner.cookieHeader },
      body: {
        yaml: getDummyWorkflowYaml('Admin access').replace(
          'triggers:',
          'settings:\n  run_as: owner\ntriggers:'
        ),
      },
    });
    expect(created.statusCode).toBe(200);
    workflowId = requireWorkflowId(created.body.id);
    const adminRead = await apiClient.get(`${path}/${workflowId}`, { headers });
    expect(adminRead.statusCode).toBe(200);
    expect(adminRead.body).toMatchObject({
      access_control: { access_mode: 'private', entries: [] },
      permissions: { manage: true, read: true, edit: false, execute: false },
    });
    await browserAuth.loginAsAdmin();
    const editor = pageObjects.workflowEditor;
    await editor.gotoWorkflow(workflowId);
    const { username, full_name: fullName, email } = await samlAuth.session.getUserData('admin');
    const picker = page.testSubj.locator('runAsModeSelector');
    const intro = {
      id: 'B4',
      scenario: 'An admin grants themselves Executor access to a private workflow.',
      expected:
        'Run becomes available. The admin still can’t edit the workflow or change who it runs as.',
    };
    await walkthrough(page, intro, [
      {
        title: 'Open a private workflow as an admin',
        caption: 'The admin can read the YAML but cannot run or edit the workflow.',
        check: async () => {
          await expect(editor.yamlEditor).toBeVisible();
          await expect(page.testSubj.locator('workflowRunAsBadge')).toHaveText('Run as: Owner');
          await expect(editor.readOnlyBadge).toBeVisible();
          await expect(editor.runButton).toBeDisabled();
          await expect(editor.saveButton).toBeDisabled();
          return [editor.readOnlyBadge, editor.runButton, editor.saveButton];
        },
      },
      {
        title: 'Check sharing permissions',
        caption: 'The admin can change who has access. There is no Run as picker.',
        check: async () => {
          await editor.openAccessDialog();
          await expect(editor.accessMode).toContainText('Private');
          await expect(picker).toHaveCount(0);
          return [editor.accessMode];
        },
      },
      {
        title: 'Give the admin Executor access',
        caption: 'The workflow stays private. Executor allows running, not editing.',
        check: async () => {
          await editor.addAccessUser(fullName || email || username);
          await editor.setAccessRole(username, 'executor');
          await expect(editor.accessRole(username)).toContainText('Executor');
          await expect(editor.accessMode).toContainText('Private');
          return [editor.accessRole(username)];
        },
      },
      {
        title: 'Check what changed after saving',
        caption: 'Run is now enabled. The editor is still read-only.',
        check: async () => {
          await editor.saveAccess();
          await expect(editor.yamlEditor).toBeVisible();
          await expect(editor.readOnlyBadge).toBeVisible();
          await expect(editor.runButton).toBeEnabled();
          await expect(editor.saveButton).toBeDisabled();
          return [editor.readOnlyBadge, editor.runButton, editor.saveButton];
        },
      },
      {
        title: 'Reopen access settings',
        caption: 'The Executor grant was saved. Run as is still unavailable.',
        check: async () => {
          await editor.openAccessDialog();
          await expect(editor.accessRole(username)).toContainText('Executor');
          await expect(editor.accessMode).toContainText('Private');
          await expect(picker).toHaveCount(0);
          return [editor.accessRole(username)];
        },
      },
    ]);
    const saved = await apiClient.get(`${path}/${workflowId}`, { headers });
    expect(saved.body).toMatchObject({
      yaml: adminRead.body.yaml,
      owner_id: adminRead.body.owner_id,
      run_as_owner: adminRead.body.run_as_owner,
      permissions: { manage: true, read: true, edit: false, execute: true },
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
    await expect(page.getByText('Run as: Owner', { exact: true })).toBeVisible();
    const reason = `Only ${created.body.run_as_owner.username} can choose Owner or Initiator.`;
    await pageObjects.workflowEditor.openAccessAndRunAs();
    await expect(page.testSubj.locator('runAsModeOwner')).toBeDisabled();
    await expect(page.testSubj.locator('runAsModeInitiator')).toBeDisabled();
    await expect(page.testSubj.locator('runAsModeDescription')).toContainText(
      created.body.run_as_owner.username
    );
    await pageObjects.workflowEditor.hoverDisabledRunAsOption('Owner');
    await expect(page.getByRole('tooltip')).toContainText(reason);
    await pageObjects.workflowEditor.closeAccessAndRunAs('cancel');
    await pageObjects.workflowEditor.openSavedRunAsPicker();
    await expect(page.testSubj.locator('runAsModeOwner')).toBeDisabled();
    await expect(page.testSubj.locator('runAsModeInitiator')).toBeDisabled();
    await expect(page.testSubj.locator('runAsModeDescription')).toContainText(
      created.body.run_as_owner.username
    );
    await pageObjects.workflowEditor.hoverDisabledRunAsOption('Initiator');
    await expect(page.getByRole('tooltip')).toContainText(reason);
  });
});
