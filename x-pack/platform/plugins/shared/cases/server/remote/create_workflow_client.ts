/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import type { CasesClientOperationsApi } from './client_operations_tokens';
import { casesProvider } from './client_operations_provider';
import { restoreCasesErrorName } from './client_operations_error';

export { restoreCasesErrorName };
export type CoordinatorClient = ReturnType<typeof casesProvider.client>;

export const createWorkflowCasesClient = (
  api: CasesClientOperationsApi,
  scopeId: string
): CoordinatorClient => casesProvider.client(api, scopeId, restoreCasesErrorName);
