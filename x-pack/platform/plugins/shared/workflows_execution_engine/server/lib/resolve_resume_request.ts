/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import Boom from '@hapi/boom';
import type { CoreStart, KibanaRequest } from '@kbn/core/server';
import { type EsWorkflowExecution, findRunAsMode, type WorkflowRepository } from '@kbn/workflows';
import { isOwnerRun, resolveOwnerRequest } from './resolve_owner_request';
import { assertRunAsSupported } from './unsupported_run_as_mode';
import type { ContextDependencies } from '../workflow_context_manager/types';

type ResumeExecution = Partial<
  Pick<EsWorkflowExecution, 'workflowDefinition' | 'effectiveIdentity'>
>;

export const INITIATOR_CREDENTIAL_ERROR = {
  type: 'InitiatorExecutionError',
  message: 'The workflow initiator credential is missing or invalid.',
} as const;

export const isInitiatorRun = (execution: ResumeExecution): boolean =>
  execution.effectiveIdentity?.type === 'user' &&
  execution.effectiveIdentity.mode === 'initiator' &&
  findRunAsMode(execution.workflowDefinition?.settings?.run_as ?? '') === 'initiator';

/** A user-mode approval only wakes the existing authenticated task. */
export const resolveResumeRequest = (
  execution: ResumeExecution,
  approverRequest?: KibanaRequest
): KibanaRequest | undefined => {
  const { workflowDefinition, effectiveIdentity } = execution;
  if (
    effectiveIdentity?.type === 'user' &&
    findRunAsMode(workflowDefinition?.settings?.run_as ?? '') === effectiveIdentity.mode
  ) {
    return;
  }
  assertRunAsSupported(workflowDefinition?.settings, effectiveIdentity);
  // A bound run mints its service account when it resumes, with the approver as its caller.
  return approverRequest;
};

/** Check the recorded activation at approval and again when a worker actually resumes. */
export const resolveOwnerResumeRequest = async (
  execution: EsWorkflowExecution,
  spaceId: string,
  workflows: Pick<WorkflowRepository, 'getWorkflow'>,
  dependencies: ContextDependencies
): Promise<KibanaRequest> => {
  if (!isOwnerRun(execution) || execution.spaceId !== spaceId) {
    throw Boom.conflict('This workflow owner activation is no longer current.');
  }
  const workflow = await workflows.getWorkflow(execution.workflowId, spaceId);
  if (!workflow) throw Boom.conflict('This workflow owner activation is no longer current.');
  if (!workflow.enabled && !execution.isTestRun) throw Boom.forbidden('The workflow is disabled.');
  const { runRequest } = await resolveOwnerRequest(workflow, spaceId, dependencies, execution);
  return runRequest;
};

/** Authenticate the retained task itself; never acquire another credential for an Initiator. */
export const assertInitiatorRequest = async (
  execution: EsWorkflowExecution,
  request: KibanaRequest,
  core: CoreStart
): Promise<void> => {
  const identity = execution.effectiveIdentity;
  const invalid = () => Boom.forbidden(INITIATOR_CREDENTIAL_ERROR.message);
  if (
    identity?.type !== 'user' ||
    identity.mode !== 'initiator' ||
    request.spaceId !== execution.spaceId
  ) {
    throw invalid();
  }
  const user = await core.elasticsearch.client
    .asScoped(request)
    .asCurrentUser.security.authenticate()
    .catch(() => {
      throw invalid();
    });
  if (user.enabled === false || user.username !== identity.username) throw invalid();
  if (
    identity.profileUid &&
    (await core.userProfile.getCurrentProfileId({ request })) !== identity.profileUid
  ) {
    throw invalid();
  }
};
