/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { coordinatorProvider } from '@kbn/core-remote-common';
import type { CasesClient } from '../client';
import type * as operations from './client_operations_source';

export const bindings = {
  cases: {
    get: 'caseGet',
    create: 'caseCreate',
    bulkGet: 'caseBulkGet',
    bulkUpdate: 'caseBulkUpdate',
    delete: 'caseDelete',
    find: 'caseFind',
    similar: 'caseSimilar',
    getCasesByAlertID: 'caseGetCasesByAlertID',
    bulkAddObservables: 'caseBulkAddObservables',
    bulkDeleteObservables: 'caseBulkDeleteObservables',
    deleteObservable: 'caseDeleteObservable',
    updateObservable: 'caseUpdateObservable',
    replaceCustomField: 'caseReplaceCustomField',
    push: 'casePush',
    getTags: 'caseGetTags',
  },
  attachments: {
    add: 'attachmentAdd',
    bulkCreate: 'attachmentBulkCreate',
    bulkDelete: 'attachmentBulkDelete',
    getAll: 'attachmentGetAll',
  },
  configure: { get: 'configureGet', getConnectors: 'configureGetConnectors' },
  templates: { getTemplate: 'templateGetTemplate' },
} as const;

export const casesProvider = coordinatorProvider<CasesClient, typeof operations>()(bindings);
export type CasesOperations = Parameters<typeof casesProvider.client>[0];
