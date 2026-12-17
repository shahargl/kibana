/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import type { RemoteModule } from '@kbn/core-remote-common';
import { casesStepRegistry } from '../workflows/registry';
import { WorkflowStepKind } from './tokens';
import { CasesClientOperationsToken } from './client_operations_tokens';

export const remoteModule: RemoteModule = {
  providers: [
    {
      token: CasesClientOperationsToken,
      placement: 'coordinator',
      modulePath: require.resolve('./client_operations'),
      exportName: 'CasesClientOperations',
    },
  ],
  contributions: [
    ...casesStepRegistry,
    {
      kind: WorkflowStepKind,
      stepType: 'cases.addAttachments',
      modulePath: require.resolve('./add_attachments_step'),
      exportName: 'AddAttachmentsStep',
    },
    {
      kind: WorkflowStepKind,
      stepType: 'cases.createCaseFromTemplate',
      modulePath: require.resolve('./create_case_from_template_step'),
      exportName: 'CreateCaseFromTemplateStep',
    },
  ],
};
