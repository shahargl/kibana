/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { recordRemoteTiming } from '@kbn/core-remote-common';
import { inject } from 'inversify';
import type {
  RemoteWorkflowStep,
  ServerHandlerStepDefinition,
} from '@kbn/workflows-extensions/server';
import type { GetWorkflowCasesClient } from '../workflows/types';
import {
  CasesClientOperationsToken,
  type CasesClientOperationsApi,
} from './client_operations_tokens';
import { createWorkflowCasesClient, restoreCasesErrorName } from './create_workflow_client';

type CasesWorkerFactory =
  | ((getClient: GetWorkflowCasesClient) => Pick<ServerHandlerStepDefinition, 'id' | 'handler'>)
  | ((
      getClient: GetWorkflowCasesClient,
      isTemplatesEnabled: boolean
    ) => Pick<ServerHandlerStepDefinition, 'id' | 'handler'>);

const EXPECTED_FLAGS: Readonly<Record<string, string>> = {
  'cases.setExtendedFields': 'templates',
  'cases.addAttachments': 'attachments',
};

/** Bind any Cases step factory to the scoped Cases client without per-step wrapper classes. */
export const createCasesWorker = (
  stepType: string,
  factory: CasesWorkerFactory,
  flag?: 'templates' | 'attachments',
  options?: readonly 'templates'[]
): new (api: CasesClientOperationsApi) => RemoteWorkflowStep => {
  if (flag !== EXPECTED_FLAGS[stepType]) {
    throw new Error(`Invalid Cases worker gate for ${stepType}`);
  }
  const needsTemplatesOption = Boolean(options?.includes('templates'));
  class CasesWorker implements RemoteWorkflowStep {
    constructor(
      @inject(CasesClientOperationsToken) private readonly api: CasesClientOperationsApi
    ) {}

    run(...args: Parameters<RemoteWorkflowStep['run']>): ReturnType<RemoteWorkflowStep['run']> {
      return runCasesStep(
        this.api,
        async (getClient) => {
          if (stepType === 'cases.setExtendedFields' || stepType === 'cases.addAttachments') {
            await this.api.assertConditionalStep(args[0], stepType);
          }
          const definition = needsTemplatesOption
            ? factory(getClient, await this.api.templatesEnabled(args[0]))
            : (
                factory as (
                  getClient: GetWorkflowCasesClient
                ) => Pick<ServerHandlerStepDefinition, 'id' | 'handler'>
              )(getClient);
          if (definition.id !== stepType) {
            throw new Error(`Expected workflow step ${stepType}, received ${definition.id}`);
          }
          return definition;
        },
        ...args
      );
    }
  }
  return CasesWorker;
};

/** Runs the original handler locally; only enumerated authenticated Cases client operations cross. */
export const runCasesStep = async (
  api: CasesClientOperationsApi,
  factory: (
    getClient: GetWorkflowCasesClient
  ) =>
    | Pick<ServerHandlerStepDefinition, 'id' | 'handler'>
    | Promise<Pick<ServerHandlerStepDefinition, 'id' | 'handler'>>,
  ...[scopeId, , context]: Parameters<RemoteWorkflowStep['run']>
): ReturnType<RemoteWorkflowStep['run']> => {
  const { handlerContext } = context;
  if (!handlerContext) throw new Error('Cases requires executor-local handler context');
  handlerContext.abortSignal.throwIfAborted();
  const definition = await restoreCasesErrorName(
    Promise.resolve(factory(async () => createWorkflowCasesClient(api, scopeId)))
  );
  if (!('handler' in definition)) throw new Error('Cases requires an ordinary handler');
  recordRemoteTiming('cases_native_handler', {
    scopeId,
    stepType: definition.id,
    executionId: handlerContext.contextManager.getContext().execution.id,
  });
  return definition.handler(handlerContext);
};
