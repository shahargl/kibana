/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import Boom from '@hapi/boom';
import type { KibanaRequest } from '@kbn/core/server';
import { SavedObjectsErrorHelpers } from '@kbn/core/server';
import type { EsWorkflow, EsWorkflowExecution, WorkflowEffectiveIdentity } from '@kbn/workflows';
import {
  findRunAsMode,
  getWorkflowPermissions,
  WorkflowsManagementApiActions,
} from '@kbn/workflows';
import {
  getOwnerIdentityTaskId,
  getOwnerIdentityTaskParams,
  GLOBAL_WORKFLOW_SPACE_ID,
  OWNER_IDENTITY_TASK_TYPE,
  type OwnerIdentityTaskParams,
} from '@kbn/workflows/server';
import type { ContextDependencies } from '../workflow_context_manager/types';

export type StoredWorkflow = Pick<
  EsWorkflow,
  | 'enabled'
  | 'definition'
  | 'managed'
  | 'workflowUid'
  | 'owner_id'
  | 'access_control'
  | 'run_as_owner'
  | 'run_as_activation_id'
> & { spaceId?: string; deleted_at?: Date | null };

type OwnerDependencies = Pick<ContextDependencies, 'authz' | 'coreStart' | 'taskManager'>;
type OwnerExecution = Pick<EsWorkflowExecution, 'workflowUid' | 'effectiveIdentity'>;

const unavailable = () =>
  Boom.serverUnavailable('The workflow owner credential is unavailable. Please retry.');
const repair = () =>
  Boom.forbidden(
    'The workflow owner credential is missing or invalid. Ask the owner to repair it.'
  );
const accessDenied = () => Boom.forbidden('The workflow owner no longer has access to run it.');
const stale = () => Boom.conflict('This workflow owner activation is no longer current.');

export const isOwnerWorkflow = (workflow?: Pick<EsWorkflow, 'definition'> | null): boolean =>
  findRunAsMode(workflow?.definition?.settings?.run_as ?? '') === 'owner';

export const isOwnerRun = (execution: EsWorkflowExecution): boolean =>
  execution.effectiveIdentity?.type === 'user' &&
  execution.effectiveIdentity.mode === 'owner' &&
  isOwnerWorkflow({ definition: execution.workflowDefinition }) &&
  !execution.isEphemeral &&
  !execution.stepId &&
  !execution.context?.debug &&
  !execution.context?.contextOverride;

export const getOwnerExecutionError = (error: unknown) => ({
  type: 'OwnerExecutionError',
  message: Boom.isBoom(error) ? error.message : 'Could not verify workflow owner access.',
});

export const getOwnerEffectiveIdentity = ({ owner, activationId }: OwnerIdentityTaskParams) => ({
  type: 'user' as const,
  mode: 'owner' as const,
  username: owner.username,
  realm: owner.realm,
  profileUid: owner.profile_uid,
  activationId,
});

/** Checks the calling credential itself, not the user who originally started the parent. */
export const assertParentCanExecute = async (
  request: KibanaRequest,
  spaceId: string,
  { authz }: OwnerDependencies
): Promise<void> => {
  if (!authz) throw unavailable();
  const { hasAllRequested } = await authz.checkPrivilegesWithRequest(request).atSpace(spaceId, {
    kibana: [authz.actions.api.get(WorkflowsManagementApiActions.execute)],
  });
  if (!hasAllRequested) {
    throw Boom.forbidden(
      'The parent workflow lacks permission to execute workflows in this space.'
    );
  }
};

const currentActivation = (
  workflow: StoredWorkflow,
  spaceId: string,
  expected?: OwnerExecution
): OwnerIdentityTaskParams => {
  if (
    !isOwnerWorkflow(workflow) ||
    workflow.deleted_at ||
    workflow.managed ||
    workflow.spaceId !== spaceId ||
    spaceId === GLOBAL_WORKFLOW_SPACE_ID
  ) {
    throw stale();
  }
  const params = getOwnerIdentityTaskParams(workflow, spaceId);
  if (!params || params.owner.profile_uid !== workflow.owner_id) {
    throw Boom.conflict('The workflow owner or activation metadata is missing.');
  }
  const { owner, activationId, workflowUid } = params;
  const identity = expected?.effectiveIdentity;
  if (
    expected &&
    (expected.workflowUid !== workflowUid ||
      identity?.type !== 'user' ||
      identity.mode !== 'owner' ||
      identity.activationId !== activationId ||
      identity.profileUid !== owner.profile_uid ||
      identity.username !== owner.username ||
      identity.realm !== owner.realm)
  ) {
    throw stale();
  }

  if (!getWorkflowPermissions(workflow, owner.profile_uid).execute) throw accessDenied();
  return params;
};

const checkProfiles = async (
  { authz, coreStart }: OwnerDependencies,
  spaceId: string,
  uids: Set<string>
): Promise<Set<string>> => {
  if (!authz) throw unavailable();
  const [profiles, result] = await Promise.all([
    coreStart.userProfile.bulkGet({ uids }),
    authz.checkUserProfilesPrivileges(uids).atSpace(spaceId, {
      kibana: [authz.actions.api.get(WorkflowsManagementApiActions.execute)],
    }),
  ]).catch(() => {
    throw unavailable();
  });
  if (result.errors?.count) throw unavailable();
  const allowed = new Set(result.hasPrivilegeUids);
  return new Set(
    profiles.filter(({ uid, enabled }) => enabled && allowed.has(uid)).map(({ uid }) => uid)
  );
};

const authenticate = async (
  request: KibanaRequest,
  { spaceId, owner }: OwnerIdentityTaskParams,
  { coreStart }: OwnerDependencies
): Promise<void> => {
  if (request.spaceId !== spaceId) throw unavailable();
  const user = await coreStart.elasticsearch.client
    .asScoped(request)
    .asCurrentUser.security.authenticate()
    .catch((error) => {
      if (error?.statusCode === 401) throw repair();
      if (error?.statusCode === 403) throw accessDenied();
      throw unavailable();
    });
  if (user.enabled === false) throw accessDenied();
  if (user.username !== owner.username) throw unavailable();
};

const getAuthenticatedRequest = async (
  params: OwnerIdentityTaskParams,
  dependencies: OwnerDependencies,
  access: Promise<Set<string>>
): Promise<{
  runRequest: KibanaRequest;
  effectiveIdentity: WorkflowEffectiveIdentity;
}> => {
  if (!(await access).has(params.owner.profile_uid)) throw accessDenied();
  const runRequest = await dependencies.taskManager
    .getFakeRequestForTask(getOwnerIdentityTaskId(params), {
      taskType: OWNER_IDENTITY_TASK_TYPE,
      params,
    })
    .catch((error) => {
      if (SavedObjectsErrorHelpers.isNotFoundError(error)) throw repair();
      throw unavailable();
    });
  await authenticate(runRequest, params, dependencies);
  return { runRequest, effectiveIdentity: getOwnerEffectiveIdentity(params) };
};

/** Resolve an authenticated owner request from a current server-side workflow snapshot. */
export const resolveOwnerRequest = async (
  workflow: StoredWorkflow,
  spaceId: string,
  dependencies: OwnerDependencies,
  expected?: OwnerExecution
): ReturnType<typeof getAuthenticatedRequest> => {
  const params = currentActivation(workflow, spaceId, expected);
  return getAuthenticatedRequest(
    params,
    dependencies,
    checkProfiles(dependencies, spaceId, new Set([params.owner.profile_uid]))
  );
};

/** Check profiles once per space, but share a credential only for the very same stored workflow. */
export const createBulkOwnerResolver = (
  workflows: StoredWorkflow[],
  dependencies: OwnerDependencies
) => {
  const accessBySpace = new Map<string, Promise<Set<string>>>();
  const requests = new Map<StoredWorkflow, ReturnType<typeof getAuthenticatedRequest>>();
  return (
    workflow: StoredWorkflow,
    spaceId: string
  ): ReturnType<typeof getAuthenticatedRequest> => {
    const params = currentActivation(workflow, spaceId);
    let access = accessBySpace.get(spaceId);
    if (!access) {
      const uids = new Set(
        workflows.flatMap((item) =>
          item.spaceId === spaceId && isOwnerWorkflow(item) && item.run_as_owner?.profile_uid
            ? [item.run_as_owner.profile_uid]
            : []
        )
      );
      access = checkProfiles(dependencies, spaceId, uids);
      accessBySpace.set(spaceId, access);
    }
    const request = requests.get(workflow) ?? getAuthenticatedRequest(params, dependencies, access);
    requests.set(workflow, request);
    return request;
  };
};

/** Validate the admitted task's own credential on wake-up; never trade it for another activation. */
export const assertOwnerRunCurrent = async (
  workflow: StoredWorkflow,
  execution: EsWorkflowExecution,
  request: KibanaRequest,
  dependencies: OwnerDependencies
): Promise<void> => {
  if (!workflow.enabled && !execution.isTestRun) throw Boom.forbidden('The workflow is disabled.');
  const params = currentActivation(workflow, execution.spaceId, execution);
  const uid = params.owner.profile_uid;
  const allowed = await checkProfiles(dependencies, execution.spaceId, new Set([uid]));
  if (!allowed.has(uid)) throw accessDenied();
  await authenticate(request, params, dependencies);
};
