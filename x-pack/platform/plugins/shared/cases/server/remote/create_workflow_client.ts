/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { coordinatorFromSource } from '@kbn/core-remote-common';
import type { CasesClient } from '../client';
import type { CasesClientOperationsApi } from './client_operations_tokens';
import * as operations from './client_operations_source';
import { restoreCasesErrorName } from './client_operations_error';

export { restoreCasesErrorName };

export const casesProvider = coordinatorFromSource<CasesClient, typeof operations>(operations);
export type CoordinatorClient = ReturnType<typeof casesProvider.client>;

export const createWorkflowCasesClient = (
  api: CasesClientOperationsApi,
  scopeId: string
): CoordinatorClient => casesProvider.client(api, scopeId, restoreCasesErrorName);
