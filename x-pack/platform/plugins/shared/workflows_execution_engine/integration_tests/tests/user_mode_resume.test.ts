/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import YAML from 'yaml';
import {
  elasticsearchServiceMock,
  httpServerMock,
  securityServiceMock,
} from '@kbn/core/server/mocks';
import { securityMock } from '@kbn/security-plugin/server/mocks';
import { taskManagerMock } from '@kbn/task-manager-plugin/server/mocks';
import { ExecutionStatus, WorkflowRepository, type WorkflowYaml } from '@kbn/workflows';
import { resumeWaitingWorkflowExecution } from '../../server/execution_functions/resume_waiting_workflow_execution';
import { assertOwnerCanResume } from '../../server/lib/resolve_resume_request';
import { withRunRequest } from '../../server/lib/resolve_run_request';
import { FakeConnectors } from '../mocks/actions_plugin_mock';
import { WorkflowRunFixture } from '../workflow_run_fixture';

describe('user-mode continuations', () => {
  const spaceId = 'default';
  const executionId = 'run';
  const owner = { username: 'alice', realm: 'native', profile_uid: 'u_alice' };
  const identity = {
    type: 'user' as const,
    username: owner.username,
    realm: owner.realm,
    profileUid: owner.profile_uid,
  };
  const workflow = {
    workflowUid: 'uid',
    enabled: true,
    spaceId,
    owner_id: owner.profile_uid,
    run_as_owner: owner,
    run_as_activation_id: 'activation',
    definition: { settings: { run_as: 'owner' } },
    access_control: { access_mode: 'private', entries: [] },
  };
  let fixture: WorkflowRunFixture;
  let ownerCredentials: ReturnType<typeof taskManagerMock.createCredentialClient>;
  let mintedOwnerRequests: ReturnType<typeof httpServerMock.createKibanaRequest>[];
  const authenticate = jest.fn();
  const atSpace = jest.fn();
  const execution = () => {
    const run = fixture.workflowExecutionRepositoryMock.workflowExecutions.get(executionId);
    if (!run) throw new Error('Missing execution');
    return run;
  };
  const getRequest = () =>
    fixture.actionsClientMock.getActionsClientWithRequest.mock.calls.at(-1)?.[0];
  const current = (overrides = {}) => {
    jest
      .mocked(fixture.dependencies.coreStart.elasticsearch.client.asInternalUser.search)
      .mockResolvedValue({
        took: 1,
        timed_out: false,
        _shards: { total: 1, successful: 1, skipped: 0, failed: 0 },
        hits: {
          hits: [{ _index: 'workflows', _id: 'workflow', _source: { ...workflow, ...overrides } }],
        },
      });
  };
  const start = async (steps: string, mode: 'owner' | 'initiator' = 'owner') => {
    const workflowYaml = `name: Test\nversion: '1'\nenabled: true\ntriggers: [{ type: manual }]\nsettings: { run_as: ${mode} }\nsteps:\n${steps}`;
    const definition: WorkflowYaml = YAML.parse(workflowYaml);
    const admittedProfileUid = owner.profile_uid;
    const admitInitiator = async () => {
      const starterRequest = httpServerMock.createKibanaRequest({ spaceId });
      const { authc } = fixture.dependencies.coreStart.security;
      jest.mocked(authc.getPrincipal).mockReturnValue({
        type: 'user',
        username: owner.username,
        userProfileId: admittedProfileUid,
      });
      jest.mocked(authc.getCurrentUser).mockReturnValue(
        securityServiceMock.createMockAuthenticatedUser({
          username: owner.username,
          profile_uid: admittedProfileUid,
          authentication_realm: { name: owner.realm, type: 'native' },
        })
      );
      current({ definition, run_as_activation_id: undefined });
      const { starter, runRequest, effectiveIdentity } = await withRunRequest(
        {
          starterRequest,
          workflow: {
            id: 'workflow',
            name: definition.name,
            enabled: true,
            definition,
            yaml: workflowYaml,
          },
          admission: {
            path: 'execute',
            spaceId,
            dependencies: fixture.dependencies,
            context: { triggeredBy: 'manual' },
            stored: {
              ...workflow,
              definition,
              access_control: { access_mode: 'private', entries: [] },
              run_as_activation_id: undefined,
            },
            admittedProfileUid,
          },
        },
        async (resolved) => resolved
      );
      expect(runRequest).toBe(starterRequest);
      return { executedBy: starter?.executedBy, effectiveIdentity };
    };
    await fixture.runWorkflow({
      workflowId: 'workflow',
      executionId,
      triggeredBy: mode === 'owner' ? 'scheduled' : 'manual',
      workflowYaml,
      identity: {
        workflowUid: workflow.workflowUid,
        admittedProfileUid,
        ...(mode === 'owner'
          ? {
              effectiveIdentity: {
                ...identity,
                mode,
                activationId: workflow.run_as_activation_id,
              },
            }
          : await admitInitiator()),
      },
    });
  };
  const approve = () =>
    resumeWaitingWorkflowExecution(
      {
        workflowExecutionRepository: fixture.workflowExecutionRepositoryMock,
        workflowTaskManager: { isResumeInProgress: async () => false },
        internalResumeWorkflowExecution: fixture.internalResumeWorkflowExecutionMock,
        assertLicensed: async () => {},
        assertOwnerCanResume: async (run) => {
          await assertOwnerCanResume(
            run,
            spaceId,
            new WorkflowRepository({
              esClient: fixture.dependencies.coreStart.elasticsearch.client.asInternalUser,
              logger: fixture.loggerMock,
            }),
            fixture.dependencies
          );
        },
        resolveResumedBy: async () => 'bob',
        logger: fixture.loggerMock,
      },
      {
        executionId,
        spaceId,
        input: { approved: true },
        request: httpServerMock.createKibanaRequest(),
      }
    );

  beforeEach(() => {
    fixture = new WorkflowRunFixture({ spaceId });
    Object.assign(fixture.fakeKibanaRequest, { spaceId, isFakeRequest: true });
    const { coreStart } = fixture.dependencies;
    current();
    const { authz } = securityMock.createStart();
    atSpace.mockResolvedValue({ hasPrivilegeUids: [owner.profile_uid] });
    authz.checkUserProfilesPrivileges.mockReturnValue({ atSpace });
    Object.assign(fixture.dependencies, { authz });
    coreStart.userProfile.bulkGet.mockResolvedValue([
      { uid: owner.profile_uid, enabled: true, user: { username: owner.username }, data: {} },
    ]);
    coreStart.userProfile.getCurrentProfileId.mockResolvedValue(owner.profile_uid);
    const scoped = elasticsearchServiceMock.createScopedClusterClient();
    authenticate.mockResolvedValue({ username: owner.username, enabled: true });
    scoped.asCurrentUser.security.authenticate.mockImplementation(authenticate);
    jest.spyOn(coreStart.elasticsearch.client, 'asScoped').mockReturnValue(scoped);
    fixture.taskManagerMock.ensureScheduled = jest.fn().mockResolvedValue({});
    mintedOwnerRequests = [];
    ownerCredentials = taskManagerMock.createCredentialClient();
    ownerCredentials.withRequest.mockImplementation(async (_id, _expected, cb) => {
      const minted = httpServerMock.createKibanaRequest();
      mintedOwnerRequests.push(minted);
      return cb(minted);
    });
    Object.assign(fixture.dependencies, { ownerCredentials });
  });

  const approval = `
  - name: gate
    type: waitForApproval
    timeout: 1h
    with:
      message: Continue?
`;
  const wait = `
  - name: pause
    type: wait
    with:
      duration: 2m
`;
  const retry = `
  - name: send
    type: ${FakeConnectors.constantlyFailing.actionTypeId}
    connector-id: ${FakeConnectors.constantlyFailing.name}
    on-failure:
      retry:
        max-attempts: 1
        delay: 1m
    with:
      message: Hello
`;

  it.each(['owner', 'initiator'] as const)(
    'keeps the %s request across approval, a wait and a delayed retry',
    async (mode) => {
      await start(approval + wait + retry, mode);
      expect(execution().status).toBe(ExecutionStatus.WAITING_FOR_INPUT);
      expect(getRequest()).toBe(fixture.fakeKibanaRequest);
      expect(execution().effectiveIdentity).toMatchObject({
        ...identity,
        mode,
      });
      await expect(approve()).resolves.toEqual({ resumedBy: 'bob' });
      expect(fixture.internalResumeWorkflowExecutionMock).toHaveBeenCalledWith(
        executionId,
        spaceId,
        undefined,
        undefined,
        { isUserInteractive: true }
      );
      const expectedRequest = () =>
        mode === 'owner' ? mintedOwnerRequests.at(-1) : fixture.fakeKibanaRequest;

      await fixture.resumeWorkflow();
      expect(execution().status).toBe(ExecutionStatus.WAITING);
      expect(getRequest()).toBe(expectedRequest());
      const gate = [...fixture.stepExecutionRepositoryMock.stepExecutions.values()].find(
        (step) => step.stepId === 'gate'
      );
      expect(gate?.output).toMatchObject({ respondedBy: 'bob' });
      expect(fixture.taskManagerMock.schedule.mock.calls.at(-1)?.[1]?.request).toBe(getRequest());

      await fixture.resumeWorkflowAtScheduledTime();
      expect(execution().status).toBe(ExecutionStatus.WAITING);
      expect(fixture.scopedActionsClientMock.execute).toHaveBeenCalledTimes(1);
      expect(getRequest()).toBe(expectedRequest());
      expect(fixture.taskManagerMock.schedule.mock.calls.at(-1)?.[1]?.request).toBe(getRequest());
      await fixture.resumeWorkflowAtScheduledTime();
      expect(fixture.scopedActionsClientMock.execute).toHaveBeenCalledTimes(2);
      expect(getRequest()).toBe(expectedRequest());
      expect(ownerCredentials.withRequest).toHaveBeenCalledTimes(mode === 'owner' ? 4 : 0);
      expect(execution().effectiveIdentity).toMatchObject({
        ...identity,
        mode,
      });
      expect(execution().executedBy).toBe(mode === 'owner' ? undefined : owner.profile_uid);
    }
  );

  it.each(['activation', 'revoked', 'privilege'])(
    'fails a timed Owner wait before its next step on %s loss',
    async (reason) => {
      await start(wait + retry);
      expect(execution().status).toBe(ExecutionStatus.WAITING);
      if (reason === 'activation') current({ run_as_activation_id: 'new' });
      if (reason === 'revoked') authenticate.mockRejectedValueOnce({ statusCode: 401 });
      if (reason === 'privilege') atSpace.mockResolvedValueOnce({ hasPrivilegeUids: [] });
      const message =
        reason === 'activation' ? 'activation' : reason === 'revoked' ? 'repair' : 'access';
      await expect(fixture.resumeWorkflowAtScheduledTime()).rejects.toThrow(message);
      expect(execution()).toMatchObject({
        status: ExecutionStatus.FAILED,
        error: { type: 'OwnerExecutionError', message: expect.stringContaining(message) },
      });
      expect(ownerCredentials.withRequest).toHaveBeenCalledTimes(reason === 'revoked' ? 1 : 0);
      expect(fixture.scopedActionsClientMock.execute).not.toHaveBeenCalled();
    }
  );

  it('checks again after approval even when preflight passed', async () => {
    await start(approval + retry);
    await approve();
    current({ run_as_activation_id: 'another' });
    await expect(fixture.resumeWorkflow()).rejects.toThrow('activation');
    expect(execution().status).toBe(ExecutionStatus.FAILED);
    expect(ownerCredentials.withRequest).toHaveBeenCalledTimes(1);
    expect(fixture.scopedActionsClientMock.execute).not.toHaveBeenCalled();
  });

  it('enforces the approval timeout with a fresh Owner request', async () => {
    await start(approval + retry);
    await fixture.resumeWorkflowAtScheduledTime();
    expect(execution().status).toBe(ExecutionStatus.FAILED);
    expect(ownerCredentials.withRequest).toHaveBeenCalledTimes(1);
    expect(getRequest()).toBe(mintedOwnerRequests[0]);
    expect(fixture.scopedActionsClientMock.execute).not.toHaveBeenCalled();
  });

  it('never continues an Initiator wait on an approver credential', async () => {
    await start(wait + retry, 'initiator');
    authenticate.mockResolvedValueOnce({ username: 'bob', enabled: true });
    await expect(fixture.resumeWorkflowAtScheduledTime()).rejects.toThrow('initiator credential');
    expect(execution().status).toBe(ExecutionStatus.FAILED);
    expect(fixture.scopedActionsClientMock.execute).not.toHaveBeenCalled();
  });

  it('fails before the first step if the queued task lost Alice’s credential', async () => {
    authenticate.mockRejectedValueOnce({ statusCode: 401 });
    await expect(start(retry, 'initiator')).rejects.toThrow('initiator credential');
    expect(execution()).toMatchObject({
      status: ExecutionStatus.FAILED,
      error: { type: 'InitiatorExecutionError' },
    });
    expect(fixture.scopedActionsClientMock.execute).not.toHaveBeenCalled();
  });

  it('does not continue a delayed retry with a different profile for the same username', async () => {
    await start(retry, 'initiator');
    expect(fixture.scopedActionsClientMock.execute).toHaveBeenCalledTimes(1);
    fixture.dependencies.coreStart.userProfile.getCurrentProfileId.mockResolvedValueOnce('other');
    await expect(fixture.resumeWorkflowAtScheduledTime()).rejects.toThrow('initiator credential');
    expect(execution().status).toBe(ExecutionStatus.FAILED);
    expect(fixture.scopedActionsClientMock.execute).toHaveBeenCalledTimes(1);
  });
});
