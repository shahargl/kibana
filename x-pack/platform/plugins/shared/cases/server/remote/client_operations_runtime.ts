/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import type { KibanaRequest } from '@kbn/core/server';
import { recordRemoteTiming } from '@kbn/core-remote-common';
import type { ScopeLookup } from '@kbn/core-remote-server';
import type { GetCasesClientFn } from '../client/types';
import { ActionSourceTypes, toActionSource } from '../../common/types/domain';

const createCasesTransportError = (error: Error): Error => {
  const ErrorType =
    [EvalError, RangeError, ReferenceError, SyntaxError, TypeError, URIError].find(
      (Constructor) => error instanceof Constructor
    ) ?? Error;
  const transportError =
    error instanceof AggregateError
      ? new AggregateError([], error.message)
      : new ErrorType(error.message);
  return Object.assign(transportError, { workflowCasesErrorName: error.name });
};

/** Resolves trusted execution context anew for each generated binding. */
export abstract class CasesCoordinator {
  constructor(
    private readonly scopes: ScopeLookup,
    private readonly getCasesClient: GetCasesClientFn,
    private readonly isTemplatesEnabled: boolean,
    private readonly canAddAttachments: () => boolean
  ) {}

  async assertConditionalStep(
    scopeId: string,
    stepType: 'cases.addAttachments' | 'cases.setExtendedFields'
  ): Promise<void> {
    try {
      this.scopes.getAbortSignal(scopeId).throwIfAborted();
      this.scopes.get<KibanaRequest>(scopeId);
      const enabled =
        stepType === 'cases.addAttachments' ? this.canAddAttachments() : this.isTemplatesEnabled;
      if (!enabled) throw new Error(`${stepType} is not registered for this deployment`);
    } catch (error) {
      throw createCasesTransportError(error instanceof Error ? error : new Error(String(error)));
    }
  }

  async templatesEnabled(scopeId: string): Promise<boolean> {
    try {
      this.scopes.getAbortSignal(scopeId).throwIfAborted();
      this.scopes.get<KibanaRequest>(scopeId);
      return this.isTemplatesEnabled;
    } catch (error) {
      throw createCasesTransportError(error instanceof Error ? error : new Error(String(error)));
    }
  }

  // expose() walks prototype methods. Keep the generic runner off the RPC surface.
  protected readonly call = async <T>(
    scopeId: string,
    operation: string,
    args: object,
    run: (client: Awaited<ReturnType<GetCasesClientFn>>) => Promise<T>
  ): Promise<T> => {
    const start = performance.now();
    const cpu = process.cpuUsage();
    try {
      const signal = this.scopes.getAbortSignal(scopeId);
      signal.throwIfAborted();
      const request = this.scopes.get<KibanaRequest>(scopeId);
      const state = this.scopes.getRunState(scopeId);
      const client = await this.getCasesClient(request, {
        actionSource: toActionSource({
          type: ActionSourceTypes.workflow,
          id: state.workflowId,
          name: state.workflowName,
          runId: state.workflowRunId,
        }),
      });
      signal.throwIfAborted();
      const result = await run(client);
      signal.throwIfAborted();
      return result;
    } catch (error) {
      throw createCasesTransportError(error instanceof Error ? error : new Error(String(error)));
    } finally {
      const elapsed = process.cpuUsage(cpu);
      recordRemoteTiming('cases_client_operation', {
        scopeId,
        stepType: operation,
        payloadBytes: Buffer.byteLength(JSON.stringify(args)),
        durationMs: performance.now() - start,
        cpuMicros: elapsed.user + elapsed.system,
      });
    }
  };
}
