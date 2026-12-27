/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import Boom from '@hapi/boom';
import type { CoreStart, KibanaRequest } from '@kbn/core/server';
import {
  type EsWorkflow,
  type EsWorkflowExecution,
  findRunAsMode,
  getEventDrivenWorkflowTriggerEvidence,
  getInitiatorTriggerRestriction,
  isWorkflowStepTriggered,
} from '@kbn/workflows';
import { assertParentCanExecute } from './resolve_owner_request';
import type { RunRequests } from './resolve_run_request';
import { UNSUPPORTED_INITIATOR } from './unsupported_run_as_mode';
import { isWorkflowBindingRequest } from '../service_account_execution';
import type { ContextDependencies } from '../workflow_context_manager/types';

export const isInitiatorWorkflow = (workflow?: Pick<EsWorkflow, 'definition'> | null): boolean =>
  findRunAsMode(workflow?.definition?.settings?.run_as ?? '') === 'initiator';

export const isInitiatorRun = (execution: EsWorkflowExecution): boolean =>
  execution.effectiveIdentity?.type === 'user' &&
  execution.effectiveIdentity.mode === 'initiator' &&
  isInitiatorWorkflow({ definition: execution.workflowDefinition });

export const supportsInitiator = (definition: EsWorkflow['definition']): boolean =>
  Boolean(definition?.triggers) &&
  getInitiatorTriggerRestriction(definition?.triggers) === undefined;

export const supportsInitiatorSource = (
  context: Record<string, unknown> | undefined,
  triggeredBy?: string
): boolean => {
  const { eventId, eventTriggerId } = getEventDrivenWorkflowTriggerEvidence({ context });
  if (context?.source === 'task-manager' || eventId || eventTriggerId) return false;
  return (
    triggeredBy === undefined ||
    triggeredBy === 'manual' ||
    triggeredBy === 'api' ||
    isWorkflowStepTriggered(triggeredBy)
  );
};

const invalid = () => Boom.forbidden(UNSUPPORTED_INITIATOR);
const unavailable = () =>
  Boom.serverUnavailable('Could not authenticate the workflow initiator. Please retry.');

const getErrorStatusCode = (error: unknown): number | undefined => {
  const err = error as { statusCode?: number; meta?: { statusCode?: number } } | undefined;
  return err?.statusCode ?? err?.meta?.statusCode;
};

/** Authenticate the task key itself. A fake request can carry an unrelated original user. */
const authenticateTask = async (request: KibanaRequest, core: CoreStart) => {
  const principal = core.security.authc.getPrincipal(request);
  if (
    isWorkflowBindingRequest(request) ||
    principal?.type === 'service_account' ||
    principal?.type === 'anonymous'
  ) {
    throw invalid();
  }
  const user = await core.elasticsearch.client
    .asScoped(request)
    .asCurrentUser.security.authenticate()
    .catch((error: unknown) => {
      const statusCode = getErrorStatusCode(error);
      if (statusCode === 401 || statusCode === 403) {
        throw invalid();
      }
      throw unavailable();
    });
  if (
    user.enabled === false ||
    !user.username ||
    user.authentication_type === 'anonymous' ||
    user.authentication_realm?.type === '_service_account'
  ) {
    throw invalid();
  }
  return user;
};

const authenticateStarter = (request: KibanaRequest, core: CoreStart) => {
  const { authc } = core.security;
  const principal = authc.getPrincipal(request);
  if (
    !request.auth.isAuthenticated ||
    (principal?.type !== 'user' && principal?.type !== 'api_key')
  ) {
    throw invalid();
  }
  const user = authc.getCurrentUser(request);
  if (principal.type === 'user' && principal.username !== user?.username) throw invalid();
  return user;
};

/** Only the authenticated starter may supply both the recorded identity and the task request. */
export const resolveInitiatorRequest = async (
  starterRequest: KibanaRequest,
  spaceId: string,
  dependencies: ContextDependencies,
  child: boolean,
  profileUid?: string
): Promise<RunRequests> => {
  const { coreStart } = dependencies;
  if (
    starterRequest.spaceId !== spaceId ||
    starterRequest.headers['es-security-runas-user'] ||
    isWorkflowBindingRequest(starterRequest) ||
    (starterRequest.isFakeRequest && !child)
  ) {
    throw invalid();
  }
  const user = starterRequest.isFakeRequest
    ? await authenticateTask(starterRequest, coreStart)
    : authenticateStarter(starterRequest, coreStart);
  const realm = user?.authentication_realm?.name;
  if (!user?.username || !realm || user.enabled === false) throw invalid();
  if (child) await assertParentCanExecute(starterRequest, spaceId, dependencies);
  const { username } = user;
  return {
    starterRequest,
    runRequest: starterRequest,
    effectiveIdentity: {
      type: 'user',
      mode: 'initiator',
      username,
      realm,
      ...(profileUid && { profileUid }),
    },
    starter: {
      executedBy: profileUid ?? username,
      user: {
        username,
        name: user.full_name || username,
        ...(profileUid && { profileUid }),
      },
    },
  };
};

export const INITIATOR_CREDENTIAL_ERROR = {
  type: 'InitiatorExecutionError',
  message: 'The workflow initiator credential is missing or invalid.',
} as const;

export const getInitiatorExecutionError = (error: unknown) => ({
  type: INITIATOR_CREDENTIAL_ERROR.type,
  message:
    Boom.isBoom(error) && error.output.statusCode >= 500
      ? error.message
      : INITIATOR_CREDENTIAL_ERROR.message,
});

/** Check the retained task at first claim and on every continuation, without obtaining a new key. */
export const assertInitiatorRequest = async (
  execution: EsWorkflowExecution,
  request: KibanaRequest,
  core: CoreStart
): Promise<void> => {
  const identity = execution.effectiveIdentity;
  const invalidCredential = () => Boom.forbidden(INITIATOR_CREDENTIAL_ERROR.message);
  if (
    identity?.type !== 'user' ||
    identity.mode !== 'initiator' ||
    request.spaceId !== execution.spaceId ||
    !supportsInitiator(execution.workflowDefinition) ||
    !supportsInitiatorSource(execution.context, execution.triggeredBy)
  ) {
    throw invalidCredential();
  }
  const user = await authenticateTask(request, core).catch((error: unknown) => {
    if (Boom.isBoom(error) && error.output.statusCode >= 500) {
      throw error;
    }
    throw invalidCredential();
  });
  const currentProfileId = identity.profileUid
    ? await core.userProfile.getCurrentProfileId({ request }).catch((error: unknown) => {
        const statusCode = getErrorStatusCode(error);
        if (statusCode === 401 || statusCode === 403) {
          throw invalidCredential();
        }
        throw unavailable();
      })
    : undefined;
  if (
    user.username !== identity.username ||
    (identity.profileUid
      ? currentProfileId !== identity.profileUid
      : user.authentication_realm?.name !== identity.realm)
  ) {
    throw invalidCredential();
  }
};
