/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

/** Restores the original error projection after safe Cases capability transport. */
export const restoreCasesErrorName = async <T>(result: Promise<T>): Promise<T> => {
  try {
    return await result;
  } catch (error) {
    if (
      error instanceof Error &&
      'workflowCasesErrorName' in error &&
      typeof error.workflowCasesErrorName === 'string'
    ) {
      error.name = error.workflowCasesErrorName;
    }
    throw error;
  }
};
