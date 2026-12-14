/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { SavedObjectsErrorHelpers } from '@kbn/core/server';
import {
  coreMock,
  elasticsearchServiceMock,
  httpServerMock,
  securityServiceMock,
} from '@kbn/core/server/mocks';
import { loggerMock } from '@kbn/logging-mocks';
import { securityMock } from '@kbn/security-plugin/server/mocks';
import { TaskFakeRequestError } from '@kbn/task-manager-plugin/server';
import { taskManagerMock } from '@kbn/task-manager-plugin/server/mocks';
import { WorkflowsManagementApiActions } from '@kbn/workflows';
import { OwnerCredentialProvider, registerOwnerIdentityTask } from './owner_credential_provider';
import type { WorkflowCrudDeps } from './types';
import type { WorkflowProperties } from '../storage/workflow_storage';

const owner = { username: 'alice', profile_uid: 'u_alice', realm: 'native1' };
const taskId = 'workflow:uid:owner-identity:first';
const expected = {
  taskType: 'workflow:owner-identity',
  params: { owner, spaceId: 'default', workflowUid: 'uid', activationId: 'first' },
};
const document: WorkflowProperties = {
  name: 'Workflow',
  enabled: false,
  tags: [],
  triggerTypes: [],
  yaml: 'settings:\n  run_as: owner',
  definition: null,
  valid: false,
  createdBy: 'alice',
  lastUpdatedBy: 'bob',
  spaceId: 'default',
  deleted_at: null,
  created_at: '2026-12-01T00:00:00.000Z',
  updated_at: '2026-12-01T00:00:00.000Z',
  owner_id: owner.profile_uid,
  access_control: { access_mode: 'private', entries: [] },
  workflowUid: 'uid',
  run_as_activation_id: 'first',
  run_as_owner: owner,
};
const serviceAccount = {
  ...document,
  yaml: 'settings:\n  run_as: kibana/test',
  run_as_activation_id: undefined,
};
const result = (...documents: WorkflowProperties[]) => ({
  _shards: { failed: 0 },
  timed_out: false,
  hits: { hits: documents.map((_source) => ({ _source })) },
});

const setup = (overrides?: Partial<WorkflowCrudDeps>) => {
  const request = httpServerMock.createKibanaRequest();
  const taskRequest = httpServerMock.createKibanaRequest();
  const core = coreMock.createStart();
  const authc = jest.mocked(core.security.authc);
  authc.getPrincipal.mockReturnValue({
    type: 'user',
    username: owner.username,
    userProfileId: owner.profile_uid,
  });
  authc.getCurrentUser.mockReturnValue(
    securityServiceMock.createMockAuthenticatedUser({ username: owner.username })
  );
  const authenticate = jest.fn().mockResolvedValue({ username: owner.username });
  const scoped = elasticsearchServiceMock.createScopedClusterClient();
  scoped.asCurrentUser.security.authenticate.mockImplementation(authenticate);
  jest.spyOn(core.elasticsearch.client, 'asScoped').mockReturnValue(scoped);
  const authz = securityMock.createStart().authz;
  const atSpace = jest.fn().mockResolvedValue({ hasPrivilegeUids: [owner.profile_uid] });
  authz.checkUserProfilesPrivileges.mockReturnValue({ atSpace });
  const taskManager = taskManagerMock.createStart();
  taskManager.getFakeRequestForTask.mockResolvedValue(taskRequest);
  const search = jest.fn().mockResolvedValue(result(document));
  const logger = loggerMock.create();
  const provider = new OwnerCredentialProvider({
    logger,
    authz,
    taskManager,
    getCoreStart: () => core,
    runAsModesEnabled: true,
    workflowStorage: { getClient: jest.fn().mockReturnValue({ search }) },
    ...overrides,
  } as WorkflowCrudDeps);
  return {
    provider,
    request,
    authc,
    authz,
    atSpace,
    taskManager,
    taskRequest,
    authenticate,
    client: core.elasticsearch.client,
    search,
    logger,
  };
};

describe('OwnerCredentialProvider', () => {
  it('registers a no-op runner', async () => {
    const setupContract = taskManagerMock.createSetup();
    registerOwnerIdentityTask(setupContract);
    const [definitions] = setupContract.registerTaskDefinitions.mock.calls[0];
    const runner = definitions[expected.taskType].createTaskRunner(
      taskManagerMock.createRunContext()
    );
    await expect(runner.run()).resolves.toBeUndefined();
  });

  it('activates only on entry, including a draft without a definition', async () => {
    const { provider, taskManager, request, search } = setup();
    await provider.afterWrite(serviceAccount, document, request);
    expect(taskManager.ensureScheduled).toHaveBeenCalledWith(
      { id: taskId, ...expected, enabled: false, state: {}, scope: ['workflows'] },
      { request, cloneApiKey: true }
    );
    expect(search).toHaveBeenCalledWith(
      expect.objectContaining({
        query: {
          bool: { filter: [{ term: { workflowUid: 'uid' } }, { term: { spaceId: 'default' } }] },
        },
        allow_partial_search_results: false,
      })
    );
    expect(taskManager.removeIfExists).not.toHaveBeenCalled();
  });

  it('never replaces the credential on an ordinary save or a soft delete', async () => {
    const { provider, request, taskManager, authc } = setup();
    await provider.afterWrite(document, { ...document, lastUpdatedBy: 'bob' }, request);
    await provider.afterWrite(document, { ...document, deleted_at: new Date() }, request);
    await provider.afterWrite(null, serviceAccount, request);
    expect(authc.getPrincipal).not.toHaveBeenCalled();
    expect(taskManager.ensureScheduled).not.toHaveBeenCalled();
    expect(taskManager.removeIfExists).not.toHaveBeenCalled();
  });

  it('keeps reads and cleanup available when disabled but never provisions', async () => {
    const { provider, taskManager, request } = setup({ runAsModesEnabled: false });
    await provider.afterWrite(undefined, document, request);
    await expect(provider.repair(document, request)).rejects.toMatchObject({
      output: { statusCode: 403 },
    });
    expect(taskManager.ensureScheduled).not.toHaveBeenCalled();
    expect(await provider.status(document)).toEqual({ run_as_needs_repair: false });
    await provider.afterWrite(document, serviceAccount, request);
    expect(taskManager.removeIfExists).toHaveBeenCalledWith(taskId);
  });

  it('uses only the original UID and activation for delayed cleanup', async () => {
    const { provider, taskManager } = setup();
    await provider.invalidate(document);
    await provider.invalidate({
      ...document,
      workflowUid: 'recreated',
      run_as_activation_id: 'second',
    });
    await provider.invalidate(serviceAccount);
    expect(taskManager.removeIfExists.mock.calls).toEqual([
      [taskId],
      ['workflow:recreated:owner-identity:second'],
    ]);
  });

  it('does not fail the committed save or disclose Task Manager errors', async () => {
    const { provider, request, taskManager, logger } = setup();
    taskManager.ensureScheduled.mockRejectedValue(new Error(taskId));
    await expect(provider.afterWrite(null, document, request)).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith('Could not activate the workflow owner credential.');
    taskManager.getFakeRequestForTask.mockRejectedValue(
      SavedObjectsErrorHelpers.createGenericNotFoundError()
    );
    expect(await provider.status(document)).toEqual({ run_as_needs_repair: true });
    await expect(provider.repair(document, request)).rejects.toThrow(
      'The workflow owner credential is unavailable.'
    );
    taskManager.removeIfExists.mockRejectedValue(new Error(taskId));
    await expect(provider.invalidate(document)).rejects.toThrow(
      'The workflow owner credential is unavailable.'
    );
  });

  it('authenticates only the request verified against the complete task expectation', async () => {
    const { provider, taskManager, taskRequest, client, authz, atSpace } = setup();
    expect(await provider.status(serviceAccount)).toEqual({});
    expect(taskManager.getFakeRequestForTask).not.toHaveBeenCalled();
    expect(await provider.status(document)).toEqual({ run_as_needs_repair: false });
    expect(authz.checkUserProfilesPrivileges).toHaveBeenCalledWith(new Set(['u_alice']));
    expect(atSpace).toHaveBeenCalledWith('default', {
      kibana: [authz.actions.api.get(WorkflowsManagementApiActions.execute)],
    });
    expect(taskManager.getFakeRequestForTask).toHaveBeenCalledWith(taskId, expected);
    expect(client.asScoped).toHaveBeenCalledWith(taskRequest);
  });

  it.each([
    { workflowUid: undefined },
    { run_as_activation_id: undefined },
    { run_as_owner: undefined },
    { run_as_owner: { ...owner, profile_uid: undefined } },
    { run_as_owner: { ...owner, realm: '' } },
    { managed: true },
    { owner_id: 'other' },
  ])('cannot recover missing or unsupported metadata from other fields (%#)', async (patch) => {
    const { provider, taskManager, request } = setup();
    const invalid = { ...document, ...patch };
    expect(await provider.status(invalid)).toEqual({ run_as_error: 'missing_metadata' });
    await provider.afterWrite(null, invalid, request);
    await expect(provider.repair(invalid, request)).rejects.toThrow('metadata is missing');
    expect(taskManager.getFakeRequestForTask).not.toHaveBeenCalled();
    expect(taskManager.ensureScheduled).not.toHaveBeenCalled();
  });

  it('refuses another profile even with the same name and realm', async () => {
    const { provider, request, authc, taskManager } = setup();
    authc.getPrincipal.mockReturnValue({ type: 'user', username: 'alice', userProfileId: 'other' });
    await provider.afterWrite(null, document, request);
    await expect(provider.repair(document, request)).rejects.toMatchObject({
      output: { statusCode: 403 },
    });
    expect(taskManager.getFakeRequestForTask).not.toHaveBeenCalled();
    expect(taskManager.ensureScheduled).not.toHaveBeenCalled();
  });

  it('refuses absent, inconclusive and cross-space callers', async () => {
    const { provider, request, authc, taskManager } = setup();
    const otherSpace = httpServerMock.createKibanaRequest({ spaceId: 'other' });
    await provider.afterWrite(null, document);
    await provider.afterWrite(null, document, otherSpace);
    await expect(provider.repair(document, otherSpace)).rejects.toMatchObject({
      output: { statusCode: 403 },
    });
    authc.getPrincipal.mockReturnValue(null);
    await expect(provider.repair(document, request)).rejects.toMatchObject({
      output: { statusCode: 503 },
    });
    expect(taskManager.ensureScheduled).not.toHaveBeenCalled();
  });

  it('checks live space access before testing or replacing the credential', async () => {
    const { provider, request, taskManager, atSpace } = setup();
    atSpace.mockResolvedValue({ hasPrivilegeUids: [] });
    expect(await provider.status(document)).toEqual({ run_as_error: 'access_denied' });
    await expect(provider.repair(document, request)).rejects.toMatchObject({
      output: { statusCode: 403 },
    });
    await provider.afterWrite(null, document, request);
    atSpace.mockResolvedValue({ hasPrivilegeUids: [], errors: { count: 1 } });
    expect(await provider.status(document)).toEqual({ run_as_error: 'unavailable' });
    expect(taskManager.getFakeRequestForTask).not.toHaveBeenCalled();
    expect(taskManager.ensureScheduled).not.toHaveBeenCalled();
  });

  it('never treats mismatched or inconclusive task metadata as a missing credential', async () => {
    const { provider, request, taskManager } = setup();
    taskManager.getFakeRequestForTask.mockRejectedValue(
      new TaskFakeRequestError(taskId, 'mismatch')
    );
    expect(await provider.status(document)).toEqual({ run_as_error: 'unavailable' });
    await expect(provider.repair(document, request)).rejects.toMatchObject({
      output: { statusCode: 503 },
    });
    expect(taskManager.ensureScheduled).not.toHaveBeenCalled();
  });

  it('distinguishes failed authentication, denial, outages and a different authenticated user', async () => {
    const { provider, authenticate } = setup();
    authenticate
      .mockRejectedValueOnce({ statusCode: 401 })
      .mockRejectedValueOnce({ statusCode: 403 })
      .mockRejectedValueOnce({ statusCode: 503 })
      .mockResolvedValueOnce({ username: 'bob' });
    expect(await provider.status(document)).toEqual({ run_as_needs_repair: true });
    expect(await provider.status(document)).toEqual({ run_as_error: 'access_denied' });
    expect(await provider.status(document)).toEqual({ run_as_error: 'unavailable' });
    expect(await provider.status(document)).toEqual({ run_as_error: 'unavailable' });
  });

  it('leaves a usable credential alone on repair', async () => {
    const { provider, request, taskManager } = setup();
    await provider.repair(document, request);
    expect(taskManager.ensureScheduled).not.toHaveBeenCalled();
  });

  it('verifies that a repair actually restored a usable credential', async () => {
    const { provider, request, taskManager } = setup();
    taskManager.getFakeRequestForTask.mockRejectedValueOnce(
      SavedObjectsErrorHelpers.createGenericNotFoundError()
    );
    await provider.repair(document, request);
    expect(taskManager.getFakeRequestForTask).toHaveBeenCalledTimes(2);
    taskManager.getFakeRequestForTask.mockRejectedValue(
      SavedObjectsErrorHelpers.createGenericNotFoundError()
    );
    await expect(provider.repair(document, request)).rejects.toMatchObject({
      output: { statusCode: 503 },
    });
    expect(taskManager.removeIfExists).not.toHaveBeenCalled();
  });

  it('repairs in place under concurrency without removing the other repair', async () => {
    const { provider, request, taskManager, authenticate } = setup();
    authenticate
      .mockRejectedValueOnce({ statusCode: 401 })
      .mockRejectedValueOnce({ statusCode: 401 });
    await Promise.all([provider.repair(document, request), provider.repair(document, request)]);
    expect(taskManager.ensureScheduled).toHaveBeenCalledTimes(2);
    expect(taskManager.ensureScheduled).toHaveBeenCalledWith(
      { id: taskId, ...expected, enabled: false, state: {}, scope: ['workflows'] },
      { request, cloneApiKey: true, regenerateApiKey: true }
    );
    expect(taskManager.removeIfExists).not.toHaveBeenCalled();
  });

  it.each([
    result(),
    result(serviceAccount),
    result({ ...document, run_as_activation_id: 'second' }),
    result({ ...document, workflowUid: 'recreated' }),
  ])('removes only the stale activation after a racing write or purge (%#)', async (after) => {
    const { provider, request, taskManager, search } = setup();
    search.mockResolvedValueOnce(after);
    await provider.afterWrite(null, document, request);
    expect(taskManager.removeIfExists.mock.calls).toEqual([[taskId]]);
    taskManager.getFakeRequestForTask.mockRejectedValue(
      SavedObjectsErrorHelpers.createGenericNotFoundError()
    );
    search.mockResolvedValueOnce(result(document)).mockResolvedValueOnce(after);
    await expect(provider.repair(document, request)).rejects.toMatchObject({
      output: { statusCode: 409 },
    });
    expect(taskManager.removeIfExists.mock.calls).toEqual([[taskId], [taskId]]);
    expect(taskManager.ensureScheduled).toHaveBeenCalledTimes(2);
  });

  it('rejects stale, deleted and inconclusive reads before repair without guessing at cleanup', async () => {
    const { provider, request, taskManager, search } = setup();
    for (const response of [
      result(),
      result({ ...document, deleted_at: new Date() }),
      result({ ...document, run_as_owner: undefined }),
      result({ ...document, run_as_activation_id: 'second' }),
      result(document, document),
      { ...result(), timed_out: true },
      { ...result(), _shards: { failed: 1 } },
    ]) {
      search.mockResolvedValueOnce(response);
      await expect(provider.repair(document, request)).rejects.toThrow();
    }
    expect(taskManager.ensureScheduled).not.toHaveBeenCalled();
    expect(taskManager.removeIfExists).not.toHaveBeenCalled();
  });
});
