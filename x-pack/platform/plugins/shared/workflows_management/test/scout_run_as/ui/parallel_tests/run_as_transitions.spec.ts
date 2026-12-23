/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import type { ApiClientFixture, ScoutPage } from '@kbn/scout';
import { expect } from '@kbn/scout/ui';
import type { WorkflowDetailDto } from '@kbn/workflows';
import { spaceTest as test } from '../../../scout/ui/fixtures';
import { getDummyWorkflowYaml } from '../../../scout/ui/fixtures/workflows';

const publicAccess = { access_mode: 'public', entries: [] } as const;
const RUN_TIMEOUT = 90_000;
const HISTORY_TIMEOUT = 30_000;

test.describe('Saved and draft Run as transitions', { tag: '@local-stateful-classic' }, () => {
  let path: string;
  let creator: Record<string, string>;
  let starter: Record<string, string>;
  const workflowIds: string[] = [];

  test.beforeAll(async ({ samlAuth, scoutSpace }) => {
    path = `s/${scoutSpace.id}/api/workflows/workflow`;
    const headers = { 'kbn-xsrf': 'scout', 'elastic-api-version': '2023-10-31' };
    creator = { ...headers, ...(await samlAuth.asInteractiveUser('admin')).cookieHeader };
    starter = { ...headers, ...(await samlAuth.asInteractiveUser('editor')).cookieHeader };
  });

  const create = async (
    apiClient: ApiClientFixture,
    mode: 'owner' | 'initiator' | 'legacy',
    shared = false
  ): Promise<WorkflowDetailDto> => {
    const template = getDummyWorkflowYaml(`Scout ${mode}`);
    const yaml =
      mode === 'legacy'
        ? template
        : template.replace('triggers:', `settings:\n  run_as: ${mode}\ntriggers:`);
    const created = await apiClient.post(path, {
      headers: creator,
      body: { yaml, ...(shared && { access_control: publicAccess }) },
    });
    expect(created.statusCode).toBe(200);
    workflowIds.push(created.body.id);
    expect(created.body.valid).toBe(true);
    return created.body;
  };

  test.afterEach(async ({ apiClient }) => {
    for (const id of workflowIds.splice(0).reverse()) {
      const removed = await apiClient.delete(`${path}/${id}?force=true&acknowledgeAclLoss=true`, {
        headers: creator,
      });
      expect(removed.statusCode).toBe(200);
    }
  });

  test('A3/T13: sharing and list actions do not offer ownership transfer', async ({
    apiClient,
    browserAuth,
    page,
    pageObjects,
  }) => {
    const { id, name } = await create(apiClient, 'owner');
    await browserAuth.loginAsAdmin();
    const { workflowEditor, workflowList } = pageObjects;
    await workflowEditor.gotoWorkflow(id);
    await workflowEditor.openAccessAndRunAs();
    await expect(workflowEditor.accessMode).toContainText('Private');
    const transfer = page.getByText(/(?:transfer|change|assign|make|set as) (?:workflow )?owner/i);
    await expect(transfer).toHaveCount(0);
    await workflowEditor.closeAccessAndRunAs('cancel');
    await workflowList.navigate();
    await expect(
      await workflowList.getThreeDotsMenuAction(name, 'cloneWorkflowAction')
    ).toBeVisible();
    await expect(transfer).toHaveCount(0);
  });

  const expectNoRunOrSave = async (
    apiClient: ApiClientFixture,
    { id, yaml, version }: WorkflowDetailDto
  ) => {
    const saved = await apiClient.get(`${path}/${id}`, { headers: creator });
    expect(saved.statusCode).toBe(200);
    expect(saved.body).toMatchObject({ yaml, version });
    const history = await apiClient.get(`${path}/${id}/executions`, { headers: creator });
    expect(history.statusCode).toBe(200);
    expect(history.body.total).toBe(0);
  };

  test('D9/T12: the editor rejects an Owner draft test without starting a run', async ({
    apiClient,
    browserAuth,
    page,
    pageObjects,
  }) => {
    const source = await create(apiClient, 'owner', true);
    await browserAuth.loginAs('editor');
    const editor = pageObjects.workflowEditor;
    await editor.gotoWorkflow(source.id);
    await editor.setYamlEditorValue(
      source.yaml.replace('Dummy workflow description', 'Unsaved draft')
    );
    await expect(editor.saveButton).toBeEnabled();
    await editor.runWorkflowWithUnsavedChanges();
    await editor.submitTestRun('workflow');
    await expect(page.getByText('Failed to test workflow', { exact: true })).toBeVisible();
    await expect(page.getByText(/requires the latest saved workflow/)).toBeVisible();
    await expectNoRunOrSave(apiClient, source);
  });

  test('D9/T12: the editor rejects an Owner step test without starting a run', async ({
    apiClient,
    browserAuth,
    page,
    pageObjects,
  }) => {
    const source = await create(apiClient, 'owner', true);
    await browserAuth.loginAs('editor');
    const editor = pageObjects.workflowEditor;
    await editor.gotoWorkflow(source.id);
    await editor.openStepRunModal('hello_world_step');
    await editor.setTestStepInputs({ inputs: { message: 'step test' } });
    await editor.submitTestRun('step');
    await expect(page.getByText('Failed to run step', { exact: true })).toBeVisible();
    await expect(page.getByText(/Run as owner isn't supported on this path/)).toBeVisible();
    await expectNoRunOrSave(apiClient, source);
  });

  test('F3/H2: an editor disables, enables and runs from the list without changing Owner', async ({
    apiClient,
    browserAuth,
    pageObjects,
  }) => {
    test.setTimeout(RUN_TIMEOUT);
    const source = await create(apiClient, 'owner', true);
    await browserAuth.loginAs('editor');
    const { workflowList: list, workflowEditor, workflowExecution } = pageObjects;
    await list.navigate();
    const toggle = list.getWorkflowStateToggle(source.name);
    const run = list.getWorkflowAction(source.name, 'runWorkflowAction');
    await expect(toggle).toBeChecked();
    await toggle.click();
    await expect(run).toBeDisabled();
    const savedState = async () => {
      const result = await apiClient.get(`${path}/${source.id}`, { headers: creator });
      expect(result.statusCode).toBe(200);
      return result.body;
    };
    await expect
      .poll(savedState)
      .toMatchObject({ enabled: false, run_as_owner: source.run_as_owner });
    await toggle.click();
    await expect(run).toBeEnabled();
    await expect
      .poll(savedState)
      .toMatchObject({ enabled: true, run_as_owner: source.run_as_owner });
    await run.click();
    await workflowEditor.submitTestRun('workflow');
    await workflowExecution.waitForExecutionStatus('completed', 60_000);
    await expect
      .poll(
        async () => {
          const history = await apiClient.get(`${path}/${source.id}/executions`, {
            headers: starter,
          });
          expect(history.statusCode).toBe(200);
          return history.body.results;
        },
        { timeout: HISTORY_TIMEOUT }
      )
      .toMatchObject([
        {
          status: 'completed',
          isTestRun: false,
          effectiveIdentity: { mode: 'owner', username: source.run_as_owner?.username },
        },
      ]);
  });

  const expectPrivateCopy = async (
    apiClient: ApiClientFixture,
    page: ScoutPage,
    source: WorkflowDetailDto,
    name: string,
    username: string
  ) => {
    const link = page.getByRole('link', { name, exact: true });
    await expect(link).toBeVisible();
    const href = await link.getAttribute('href');
    if (!href) throw new Error(`No workflow link for ${name}`);
    const copyId = new URL(href, page.url()).pathname.split('/').at(-1);
    if (!copyId) throw new Error(`No workflow ID for ${name}`);
    expect(copyId).not.toBe(source.id);
    workflowIds.push(copyId);
    const copy = await apiClient.get(`${path}/${copyId}`, { headers: starter });
    expect(copy.statusCode).toBe(200);
    expect(copy.body).toMatchObject({
      run_as_owner: { username },
      definition: { settings: { run_as: 'owner' } },
      access_control: { access_mode: 'private', entries: [] },
    });
    const original = await apiClient.get(`${path}/${source.id}`, { headers: creator });
    expect(original.body).toMatchObject({
      run_as_owner: source.run_as_owner,
      access_control: publicAccess,
      version: source.version,
    });
  };

  test('G1/T20: clone from the list gives the editor a private Owner copy', async ({
    apiClient,
    browserAuth,
    page,
    pageObjects,
    samlAuth,
  }) => {
    const source = await create(apiClient, 'owner', true);
    await browserAuth.loginAs('editor');
    const list = pageObjects.workflowList;
    await list.navigate();
    const clone = await list.getThreeDotsMenuAction(source.name, 'cloneWorkflowAction');
    await expect(clone).toBeEnabled();
    await clone.click();
    const { username } = await samlAuth.session.getUserData('editor');
    await expectPrivateCopy(apiClient, page, source, `${source.name} Copy`, username);
  });

  test('G1: import from the list gives the editor a private Owner copy', async ({
    apiClient,
    browserAuth,
    page,
    pageObjects,
    samlAuth,
  }) => {
    const source = await create(apiClient, 'owner', true);
    await browserAuth.loginAs('editor');
    const list = pageObjects.workflowList;
    await list.navigate();
    const name = `${source.name} Imported`;
    await list.clickImportButton();
    await list.uploadFile({
      name: 'owner.yml',
      mimeType: 'text/yaml',
      buffer: Buffer.from(source.yaml.replace(source.name, name)),
    });
    await list.confirmImport();
    await expect(list.getImportCloseButton()).toBeVisible();
    await list.closeImport();
    const { username } = await samlAuth.session.getUserData('editor');
    await expectPrivateCopy(apiClient, page, source, name, username);
  });

  test('entering Owner from a public Initiator workflow resets sharing on save', async ({
    apiClient,
    browserAuth,
    pageObjects,
  }) => {
    const { id } = await create(apiClient, 'initiator', true);
    await browserAuth.loginAsAdmin();
    const editor = pageObjects.workflowEditor;
    await editor.gotoWorkflow(id);
    await editor.openAccessAndRunAs();
    await expect(editor.accessMode).toContainText('Public');
    await editor.selectOwnerMode();
    await expect(editor.accessMode).toContainText('Private');
    await editor.closeAccessAndRunAs('apply');
    await editor.saveWorkflow();
    const saved = await apiClient.get(`${path}/${id}`, { headers: creator });
    expect(saved.body).toMatchObject({
      definition: { settings: { run_as: 'owner' } },
      access_control: { access_mode: 'private', entries: [] },
    });
    expect((await apiClient.get(`${path}/${id}`, { headers: starter })).statusCode).toBe(404);
  });

  test('the YAML picker switches Owner to Initiator without changing private access', async ({
    apiClient,
    browserAuth,
    pageObjects,
    page,
  }) => {
    const { id, yaml } = await create(apiClient, 'owner');
    await browserAuth.loginAsAdmin();
    const editor = pageObjects.workflowEditor;
    await editor.gotoWorkflow(id);
    await editor.openSavedRunAsPicker();
    await editor.selectInitiatorMode();
    await editor.closeAccessAndRunAs('apply');
    await expect
      .poll(() => editor.getYamlEditorValue())
      .toBe(yaml.replace('run_as: owner', 'run_as: initiator'));
    await editor.saveWorkflow();
    await editor.gotoWorkflow(id);
    await editor.openAccessAndRunAs();
    await expect(page.testSubj.locator('runAsModeDescription')).toContainText('whoever starts');
    await expect(editor.accessMode).toContainText('Private');
  });

  test('a normal edit preserves an explicit public Owner grant', async ({
    apiClient,
    browserAuth,
    pageObjects,
  }) => {
    const { id, yaml } = await create(apiClient, 'owner', true);
    await browserAuth.loginAs('editor');
    const editor = pageObjects.workflowEditor;
    await editor.gotoWorkflow(id);
    const changed = yaml.replace('Dummy workflow description', 'Edited by a second user');
    await editor.setYamlEditorValue(changed);
    await editor.saveWorkflow();
    const saved = await apiClient.get(`${path}/${id}`, { headers: creator });
    expect(saved.body).toMatchObject({
      yaml: changed,
      definition: { settings: { run_as: 'owner' } },
      access_control: publicAccess,
    });
  });

  test('editing a legacy workflow does not silently opt it into Owner', async ({
    apiClient,
    browserAuth,
    pageObjects,
    page,
  }) => {
    const { id, yaml } = await create(apiClient, 'legacy');
    await browserAuth.loginAsAdmin();
    const editor = pageObjects.workflowEditor;
    await editor.gotoWorkflow(id);
    await editor.openAccessAndRunAs();
    await expect(page.testSubj.locator('runAsModeDescription')).toContainText(
      'legacy trigger behavior'
    );
    await editor.closeAccessAndRunAs('cancel');
    const changed = yaml.replace('Scout legacy', 'Still legacy');
    await editor.setYamlEditorValue(changed);
    await editor.saveWorkflow();
    const saved = await apiClient.get(`${path}/${id}`, { headers: creator });
    expect(saved.body.yaml).toBe(changed);
    expect(saved.body.definition.settings?.run_as).toBeUndefined();
  });

  for (const role of ['viewer', 'executor', 'editor'] as const) {
    test(`granting a named ${role} controls what that user can do without changing YAML`, async ({
      apiClient,
      browserAuth,
      pageObjects,
      page,
      samlAuth,
    }) => {
      const { id, yaml, version } = await create(apiClient, 'owner');
      const { username, full_name: fullName, email } = await samlAuth.session.getUserData('editor');
      await browserAuth.loginAsAdmin();
      const editor = pageObjects.workflowEditor;
      await editor.gotoWorkflow(id);
      await editor.openAccessAndRunAs();
      await editor.addAccessUser(fullName || email || username);
      await editor.setAccessRole(username, role);
      const access = page.testSubj.locator('runAsAccessSection');
      await expect(access).toContainText(role === 'viewer' ? 'By default' : 'including connectors');
      await editor.closeAccessAndRunAs('apply');
      await editor.saveWorkflow();
      const saved = await apiClient.get(`${path}/${id}`, { headers: starter });
      expect(saved.statusCode).toBe(200);
      expect(saved.body).toMatchObject({
        yaml,
        version,
        permissions: {
          read: true,
          manage: false,
          execute: role !== 'viewer',
          edit: role === 'editor',
        },
      });
      await browserAuth.loginAs('editor');
      await editor.gotoWorkflow(id);
      await expect(editor.runButton).toBeEnabled({ enabled: role !== 'viewer' });
      await expect(editor.readOnlyBadge).toBeVisible({ visible: role !== 'editor' });
      await expect(editor.saveButton).toBeDisabled();
      if (role !== 'editor') return;

      await editor.openAccessAndRunAs();
      await expect(access).toContainText('Only users who can manage access');
      await expect(editor.accessMode).toHaveCount(0);
      await expect(page.testSubj.locator('runAsModeOwner')).toBeDisabled();
      await expect(page.testSubj.locator('runAsModeInitiator')).toBeDisabled();
    });
  }

  for (const [name, trigger] of [
    ['schedule', 'scheduled\n    with:\n      every: 1m'],
    ['case event', 'cases.caseCreated'],
    ['alert', 'alert'],
  ] as const) {
    test(`an unsaved ${name} disables Initiator until removed`, async ({
      apiClient,
      browserAuth,
      pageObjects,
      page,
    }) => {
      const { id, yaml } = await create(apiClient, 'owner');
      await browserAuth.loginAsAdmin();
      const editor = pageObjects.workflowEditor;
      await editor.gotoWorkflow(id);
      await editor.setYamlEditorValue(yaml.replace('\nsteps:', `\n  - type: ${trigger}\nsteps:`));
      await editor.openAccessAndRunAs();
      const initiator = page.testSubj.locator('runAsModeInitiator');
      await expect(initiator).toBeDisabled();
      await editor.hoverDisabledRunAsOption('Initiator');
      await expect(page.getByRole('tooltip')).toContainText(
        'Remove the schedule, event or alert trigger'
      );
      await editor.closeAccessAndRunAs('cancel');
      await editor.setYamlEditorValue(yaml);
      await editor.openAccessAndRunAs();
      await expect(initiator).toBeEnabled();
    });
  }

  test('execution history keeps the original Owner after switching to Initiator', async ({
    apiClient,
    browserAuth,
    pageObjects,
    page,
    samlAuth,
  }) => {
    test.setTimeout(RUN_TIMEOUT);
    const { id, yaml } = await create(apiClient, 'owner', true);
    const run = async () => {
      const started = await apiClient.post(`${path}/${id}/run`, {
        headers: starter,
        body: { inputs: { message: 'history' } },
      });
      expect(started.statusCode).toBe(200);
      const executionId = started.body.workflowExecutionId;
      await expect
        .poll(
          async () => {
            const history = await apiClient.get(`${path}/${id}/executions`, { headers: starter });
            return history.body.results.find((item: { id: string }) => item.id === executionId)
              ?.status;
          },
          { timeout: HISTORY_TIMEOUT }
        )
        .toBe('completed');
      return executionId;
    };
    const first = await run();
    const updated = await apiClient.put(`${path}/${id}`, {
      headers: creator,
      body: { yaml: yaml.replace('run_as: owner', 'run_as: initiator') },
    });
    expect(updated.statusCode).toBe(200);
    await run();
    await browserAuth.loginAs('editor');
    const { username: alice } = await samlAuth.session.getUserData('admin');
    const { username: bob } = await samlAuth.session.getUserData('editor');
    await pageObjects.workflowEditor.gotoWorkflowExecutions(id);
    const cells = page.testSubj.locator('workflowExecutionListRanAsCell');
    await expect(cells).toHaveText([`${bob} (Initiator)`, `${alice} (Owner)`]);
    await pageObjects.workflowExecution.gotoOverview(id, first);
    const identity = page.testSubj
      .locator('workflowExecutionIdentity')
      .or(page.testSubj.locator('workflowExecutionFlyoutRunAs'));
    await expect(identity).toContainText(`${alice} (Owner)`);
  });
});
