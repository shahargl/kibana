/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

'use coordinator';

import type { CasesClient } from '../client';

type Operations<Group extends keyof CasesClient> = {
  [Method in keyof CasesClient[Group]]?: CasesClient[Group][Method] extends (
    ...args: infer Args
  ) => infer Result
    ? (client: CasesClient, ...args: Args) => Result
    : never;
};

// Only these functions are exported to workers. The first argument never crosses RPC.
export const cases = {
  get: (client, ...args) => client.cases.get(...args),
  create: (client, ...args) => client.cases.create(...args),
  bulkGet: (client, ...args) => client.cases.bulkGet(...args),
  bulkUpdate: (client, ...args) => client.cases.bulkUpdate(...args),
  delete: (client, ...args) => client.cases.delete(...args),
  find: (client, ...args) => client.cases.find(...args),
  similar: (client, ...args) => client.cases.similar(...args),
  getCasesByAlertID: (client, ...args) => client.cases.getCasesByAlertID(...args),
  bulkAddObservables: (client, ...args) => client.cases.bulkAddObservables(...args),
  bulkDeleteObservables: (client, ...args) => client.cases.bulkDeleteObservables(...args),
  deleteObservable: (client, ...args) => client.cases.deleteObservable(...args),
  updateObservable: (client, ...args) => client.cases.updateObservable(...args),
  replaceCustomField: (client, ...args) => client.cases.replaceCustomField(...args),
  push: (client, ...args) => client.cases.push(...args),
  getTags: (client, ...args) => client.cases.getTags(...args),
} satisfies Operations<'cases'>;

export const attachments = {
  add: (client, ...args) => client.attachments.add(...args),
  bulkCreate: (client, ...args) => client.attachments.bulkCreate(...args),
  bulkDelete: (client, ...args) => client.attachments.bulkDelete(...args),
  getAll: (client, ...args) => client.attachments.getAll(...args),
} satisfies Operations<'attachments'>;

export const configure = {
  get: (client, ...args) => client.configure.get(...args),
  getConnectors: (client, ...args) => client.configure.getConnectors(...args),
} satisfies Operations<'configure'>;

export const templates = {
  getTemplate: (client, ...args) => client.templates.getTemplate(...args),
} satisfies Operations<'templates'>;
