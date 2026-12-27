/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import type { KibanaRequest, Logger } from '@kbn/core/server';
import { type EsWorkflowExecution, ExecutionStatus } from '@kbn/workflows';
import { completeStartFailureCleanup } from './complete_start_failure_cleanup';
import { finalizeWorkflowStartFailure } from './finalize_workflow_start_failure';
import type { WorkflowsExecutionEngineConfig } from '../config';
import { emitWorkflowStartFailureEvent } from '../lib/emit_workflow_start_failure_event';
import { getInitiatorExecutionError } from '../lib/resolve_initiator_request';
import { getOwnerExecutionError } from '../lib/resolve_owner_request';
import {
  getWorkflowIdentityFailure,
  toWorkflowIdentityTaskError,
} from '../lib/workflow_identity_task_error';
import type { WorkflowsMeteringService } from '../metering';
import type { StepExecutionRepository } from '../repositories/step_execution_repository';
import type { WorkflowExecutionRepository } from '../repositories/workflow_execution_repository';
import { isPermanentMintFailure } from '../service_account_execution';
import type {
  InternalResumeWorkflowExecution,
  WorkflowsExecutionEnginePluginStart,
} from '../types';
import type { ContextDependencies } from '../workflow_context_manager/types';
import { WorkflowTaskManager } from '../workflow_task_manager/workflow_task_manager';

/**
 * Bounded backoff for transient pre-execution identity verification failures (e.g. ES or
 * userProfile 503). Mirrors `WORKFLOW_MINT_RETRY_*` so a transient auth outage defers the task
 * cleanly without tripping Task Manager interrupt recovery.
 */
export const WORKFLOW_IDENTITY_RETRY_LIMIT = 3;
export const WORKFLOW_IDENTITY_RETRY_DELAY_MS = 30_000;

export interface WorkflowIdentityDeferral {
  retryAt: Date;
  identityRetries: number;
}

export interface HandleWorkflowIdentityFailureParams {
  workflowRunId: string;
  spaceId: string;
  signal?: AbortSignal;
  dependencies: ContextDependencies;
  logger: Logger;
  config: WorkflowsExecutionEngineConfig;
  fakeRequest: KibanaRequest;
  workflowsExecutionEngine: WorkflowsExecutionEnginePluginStart;
  workflowExecutionRepository: WorkflowExecutionRepository;
  stepExecutionRepository: StepExecutionRepository;
  internalResumeWorkflowExecution?: InternalResumeWorkflowExecution;
  meteringService?: WorkflowsMeteringService;
}

/**
 * Classifies an identity-resolution error before execution starts: defers transient outages up to
 * `WORKFLOW_IDENTITY_RETRY_LIMIT` when a task retry budget is supplied, otherwise persists FAILED,
 * emits any required start-failure event, runs pending cleanup, and rethrows the Task Manager error.
 */
export const handleWorkflowIdentityFailure = async ({
  error,
  execution,
  ownerRun,
  initiatorRun,
  identityRetries,
  params,
}: {
  error: unknown;
  execution: EsWorkflowExecution;
  ownerRun: boolean;
  initiatorRun: boolean;
  identityRetries?: number;
  params: HandleWorkflowIdentityFailureParams;
}): Promise<WorkflowIdentityDeferral> => {
  const executionError = ownerRun
    ? getOwnerExecutionError(error)
    : initiatorRun
      ? getInitiatorExecutionError(error)
      : getWorkflowIdentityFailure(execution, error);

  if (!executionError) {
    throw error;
  }

  if (
    !params.signal?.aborted &&
    !isPermanentMintFailure(error) &&
    identityRetries !== undefined &&
    identityRetries < WORKFLOW_IDENTITY_RETRY_LIMIT
  ) {
    const nextRetries = identityRetries + 1;
    params.logger.warn(
      `Retrying workflow execution ${params.workflowRunId} later: identity verification failed transiently (attempt ${nextRetries}/${WORKFLOW_IDENTITY_RETRY_LIMIT}): ${
        error instanceof Error ? error.message : String(error)
      }`
    );
    return {
      retryAt: new Date(Date.now() + WORKFLOW_IDENTITY_RETRY_DELAY_MS * 2 ** identityRetries),
      identityRetries: nextRetries,
    };
  }

  const failedExecution = await finalizeWorkflowStartFailure({
    ...params,
    error: executionError,
  });
  if (!failedExecution) {
    throw toWorkflowIdentityTaskError(error);
  }
  if (!ownerRun && !initiatorRun && failedExecution.status === ExecutionStatus.FAILED) {
    await emitWorkflowStartFailureEvent({
      execution: failedExecution,
      request: params.fakeRequest,
      emitEvent: params.workflowsExecutionEngine.triggerEvents.emitEvent,
      logger: params.logger,
      maxEventChainDepth: params.config.eventDriven.maxChainDepth,
    });
  }
  await completeStartFailureCleanup(failedExecution, {
    ...params,
    workflowTaskManager: new WorkflowTaskManager(params.dependencies.taskManager),
    cloudSetup: params.dependencies.cloudSetup,
  });
  throw toWorkflowIdentityTaskError(error);
};
