/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import Boom from '@hapi/boom';
import isEqual from 'lodash/isEqual';
import type { KibanaRequest } from '@kbn/core/server';
import { getRunAsServiceAccountId, isWorkflowStepTriggered } from '@kbn/workflows';
import type { WorkflowEffectiveIdentity, WorkflowExecutionEngineModel } from '@kbn/workflows';
import {
  assertParentCanExecute,
  isOwnerWorkflow,
  resolveOwnerRequest,
  type StoredWorkflow,
} from './resolve_owner_request';
import { assertRunAsSupported } from './unsupported_run_as_mode';
import type { ContextDependencies } from '../workflow_context_manager/types';

export interface RunRequests {
  /** Who started the run. The access check, `executedBy` and the inline or task choice use it. */
  starterRequest: KibanaRequest;
  /** The request the run's task is scheduled with, or an inline run uses. */
  runRequest: KibanaRequest;
  /** Whose identity the run acts as, when it isn't the starter's. */
  effectiveIdentity?: WorkflowEffectiveIdentity;
}

interface Admission {
  stored?: StoredWorkflow | null;
  spaceId: string;
  dependencies: ContextDependencies;
  context: Record<string, unknown>;
  resolveBulkOwner?: (
    workflow: StoredWorkflow,
    spaceId: string
  ) => ReturnType<typeof resolveOwnerRequest>;
}

/** Delegated credentials can run only the complete, current saved definition. */
export const assertLatestSavedDefinition = (
  workflow: WorkflowExecutionEngineModel,
  saved?: StoredWorkflow | null
): void => {
  if (!saved || saved.deleted_at || !isEqual(saved.definition, workflow.definition)) {
    throw Boom.badRequest(
      isOwnerWorkflow(workflow)
        ? 'Run as owner requires the latest saved version of the workflow.'
        : 'Service accounts require the latest saved version of the workflow; inline or unsaved YAML cannot run as a service account.'
    );
  }
};

/** Resolves who started a run, and which credential and identity it runs with. */
export const resolveRunRequest = async ({
  starterRequest,
  workflow,
  inheritedIdentity,
  admission,
}: {
  starterRequest: KibanaRequest;
  workflow: WorkflowExecutionEngineModel;
  inheritedIdentity?: WorkflowEffectiveIdentity;
  admission?: Admission;
}): Promise<RunRequests> => {
  const settings = workflow.definition?.settings;
  const stored = admission?.stored;
  if (
    admission &&
    stored &&
    isOwnerWorkflow(stored) &&
    isOwnerWorkflow(workflow) &&
    !inheritedIdentity &&
    !workflow.isEphemeral &&
    admission.context.triggeredBy !== 'scheduled'
  ) {
    const { spaceId, dependencies, context, resolveBulkOwner } = admission;
    assertLatestSavedDefinition(workflow, stored);
    if (context.debug || context.contextOverride) {
      throw Boom.badRequest('Run as owner does not support debugging or overriding step inputs.');
    }
    if (isWorkflowStepTriggered(context.triggeredBy as string | undefined)) {
      await assertParentCanExecute(starterRequest, spaceId, dependencies);
    }
    const owner = resolveBulkOwner
      ? await resolveBulkOwner(stored, spaceId)
      : await resolveOwnerRequest(stored, spaceId, dependencies);
    return { starterRequest, ...owner };
  }
  assertRunAsSupported(stored?.definition?.settings);
  assertRunAsSupported(settings, inheritedIdentity);
  const serviceAccountId = getRunAsServiceAccountId(settings);
  const effectiveIdentity: WorkflowEffectiveIdentity | undefined =
    inheritedIdentity ??
    (serviceAccountId ? { type: 'service_account', id: serviceAccountId } : undefined);
  // A service account run mints its credential when it runs, so it is started with the starter's.
  return {
    starterRequest,
    runRequest: starterRequest,
    ...(effectiveIdentity ? { effectiveIdentity } : {}),
  };
};
