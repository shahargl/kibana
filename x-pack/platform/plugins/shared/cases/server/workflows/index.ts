/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import type { KibanaRequest } from '@kbn/core/server';
import type { ServerHandlerStepDefinition } from '@kbn/workflows-extensions/server';
import type { GetWorkflowCasesClient } from './types';
import { registerWorkerSteps } from '@kbn/workflows-extensions/server/step_registry/worker_step';
import type { CasesServerSetupDependencies } from '../types';
import type { CasesClient } from '../client';
import type { UnifiedAttachmentTypeRegistry } from '../attachment_framework/unified_attachment_registry';

import { casesStepRegistry } from './registry';
import { createCaseFromTemplateStepDefinition } from './steps/create_case_from_template';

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
    (factory: (getClient: GetWorkflowCasesClient) => ServerHandlerStepDefinition) =>
      factory(getCasesClient),
    { templates: isTemplatesEnabled },
    (step) => workflowsExtensions.registerStepDefinition(step)
  );

  // `cases.createCaseFromTemplate` is registered in every flag state: with the templates feature
  // on it prefers a `cases-template` saved object (server-side expansion pins the version); with it
  // off it falls back to the per-space configuration templates. The flag is threaded in so the step
  // knows which lookup to try first.
  workflowsExtensions.registerStepDefinition(
    createCaseFromTemplateStepDefinition(getCasesClient, isTemplatesEnabled)
  );

  // `cases.addAttachments` is registered separately from the uniform registry:
  // it is flag-gated, needs the attachment registry, and must defer until
  // solution-contributed types have registered (see `waitForStartServices`).
  if (isCasesAttachmentsEnabled) {
    workflowsExtensions.registerStepDefinition(async () => {
      await waitForStartServices();
      const { addAttachmentsStepDefinition } = await import('./steps/add_attachments');
      return addAttachmentsStepDefinition(unifiedAttachmentTypeRegistry, getCasesClient);
    });
  }
}
