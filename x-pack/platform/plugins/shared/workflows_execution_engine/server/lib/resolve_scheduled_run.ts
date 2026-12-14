/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import type { KibanaRequest } from '@kbn/core/server';
import type { EsWorkflow, WorkflowEffectiveIdentity } from '@kbn/workflows';
import {
  computeDefinitionBinding,
  getOwnerIdentityTaskParams,
  type OwnerIdentityTaskParams,
} from '@kbn/workflows/server';
import { resolveWorkflowAccess } from './has_workflow_access';
import { isInitiatorWorkflow } from './resolve_initiator_request';
import {
  getOwnerEffectiveIdentity,
  getOwnerExecutionError,
  isOwnerWorkflow,
  resolveOwnerRequest,
} from './resolve_owner_request';
import { resolveRunRequest } from './resolve_run_request';
import { UNSUPPORTED_INITIATOR } from './unsupported_run_as_mode';
import type { ContextDependencies } from '../workflow_context_manager/types';

export type ScheduledTaskParams = Pick<OwnerIdentityTaskParams, 'spaceId'> &
  Partial<Pick<OwnerIdentityTaskParams, 'workflowUid' | 'activationId'>> & {
    workflowId: string;
    definitionHash?: string;
  };

/** Older keyed schedules can predate the hash. An Owner schedule must match all three fields. */
export const matchesScheduledWorkflow = (
  workflow: EsWorkflow,
  { definitionHash, workflowUid, activationId }: ScheduledTaskParams
): boolean => {
  if (definitionHash !== undefined && definitionHash !== computeDefinitionBinding(workflow))
    return false;
  if (!isOwnerWorkflow(workflow)) return activationId === undefined && workflowUid === undefined;
  return Boolean(
    definitionHash &&
    workflowUid &&
    activationId &&
    workflowUid === workflow.workflowUid &&
    activationId === workflow.run_as_activation_id
  );
};

type ScheduledRun =
  | { action: 'missing_request' }
  | { action: 'access_removed' }
  | ({
      action: 'record';
      effectiveIdentity?: WorkflowEffectiveIdentity;
      admittedProfileUid?: string;
      starterRequest?: KibanaRequest;
    } & (
      | { runRequest: KibanaRequest; identityError?: never }
      | { runRequest?: never; identityError: { type: string; message: string } }
    ));

/** An Owner tick has no starter request and records a failed execution if the owner cannot run. */
export const resolveScheduledRun = async (
  workflow: EsWorkflow,
  spaceId: string,
  dependencies: ContextDependencies,
  fakeRequest?: KibanaRequest
): Promise<ScheduledRun> => {
  if (isInitiatorWorkflow(workflow)) {
    return {
      action: 'record',
      identityError: {
        type: 'InitiatorExecutionError',
        message: UNSUPPORTED_INITIATOR,
      },
    };
  }
  if (isOwnerWorkflow(workflow)) {
    try {
      const owner = await resolveOwnerRequest(workflow, spaceId, dependencies);
      return { action: 'record', ...owner, admittedProfileUid: workflow.run_as_owner?.profile_uid };
    } catch (error) {
      const params = getOwnerIdentityTaskParams(workflow, spaceId);
      return {
        action: 'record',
        effectiveIdentity: params && getOwnerEffectiveIdentity(params),
        identityError: getOwnerExecutionError(error),
      };
    }
  }

  if (!fakeRequest) {
    return { action: 'missing_request' };
  }
  const requests = await resolveRunRequest({
    starterRequest: fakeRequest,
    workflow,
  });
  const access = await resolveWorkflowAccess(workflow, fakeRequest, dependencies.coreStart, {
    id: workflow.id,
    spaceId,
  });
  if (!access.allowed) return { action: 'access_removed' };
  return { action: 'record', ...requests, admittedProfileUid: access.profileId };
};
