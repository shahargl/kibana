/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import type { KibanaRequest } from '@kbn/core/server';
import type { ServerHandlerStepDefinition } from '@kbn/workflows-extensions/server';
import { registerWorkerSteps } from '@kbn/workflows-extensions/server/step_registry/worker_step';
import type { CasesServerSetupDependencies } from '../types';
import type { CasesClient } from '../client';
import type { UnifiedAttachmentTypeRegistry } from '../attachment_framework/unified_attachment_registry';
import type { GetWorkflowCasesClient } from './types';

import { casesStepRegistry } from './registry';

type CasesStepFactory = (
  getClient: GetWorkflowCasesClient,
  isTemplatesEnabled: boolean
) => ServerHandlerStepDefinition;

export function registerCaseWorkflowSteps(
  workflowsExtensions: CasesServerSetupDependencies['workflowsExtensions'],
  getCasesClient: (request: KibanaRequest) => Promise<CasesClient>,
  unifiedAttachmentTypeRegistry: UnifiedAttachmentTypeRegistry,
  isCasesAttachmentsEnabled: boolean,
  isTemplatesEnabled: boolean,
  /**
   * Resolves once cases's own `start()` has been called by core. Used by the
   * `cases.addAttachments` loader so the discriminated union sees
   * solution-contributed attachment types.
   */
  waitForStartServices: () => Promise<unknown>
) {
  if (!workflowsExtensions) {
    return;
  }

  registerWorkerSteps(
    casesStepRegistry,
    (factory, { options }) => {
      const fn = factory as CasesStepFactory;
      return options?.includes('templates')
        ? fn(getCasesClient, isTemplatesEnabled)
        : fn(getCasesClient, false);
    },
    { templates: isTemplatesEnabled, attachments: isCasesAttachmentsEnabled },
    (step) => workflowsExtensions.registerStepDefinition(step)
  );

  // `cases.addAttachments` builds its dynamic schema after solution-contributed attachment
  // types have registered (`waitForStartServices`). Its worker handler still shares the
  // unified registry and adapter above.
  if (isCasesAttachmentsEnabled) {
    workflowsExtensions.registerStepDefinition(async () => {
      await waitForStartServices();
      const { addAttachmentsStepDefinition } = await import('./steps/add_attachments');
      return addAttachmentsStepDefinition(unifiedAttachmentTypeRegistry, getCasesClient);
    });
  }
}
