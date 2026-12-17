/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import {
  coordinatorFromSource,
  remotable,
  type CoordinatorOperationsFor,
} from '@kbn/core-remote-common';
import type { CasesClient } from '../client';
import { CasesCoordinator } from './client_operations_runtime';
import * as operations from './client_operations_source';

const casesProvider = coordinatorFromSource<CasesClient, typeof operations>(operations);

type CasesOperations = CoordinatorOperationsFor<typeof operations>;

export interface CasesClientOperations extends CasesCoordinator, CasesOperations {}

@remotable()
export class CasesClientOperations extends CasesCoordinator {
  static {
    casesProvider.bind(this.prototype, operations, function (scopeId, operation, args, run) {
      return this.call(scopeId, operation, args, run);
    });
  }
}
