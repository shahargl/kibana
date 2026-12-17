/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import type { KibanaRequest } from '@kbn/core/server';
import type { WorkflowsExtensionsServerPluginSetup } from '@kbn/workflows-extensions/server';
import { registerWorkerSteps } from '@kbn/workflows-extensions/server/step_registry/worker_step';
import type { AlertEventsClientApi } from '../../types';
import { alertEventSteps } from './registry';
import type { createAlertEventHandler } from './steps/create_alert_event_handler';
import { getCreateAlertEventStepDefinition } from './steps/create_alert_event_step';

export function registerCreateAlertEventStep(
  workflowsExtensions: WorkflowsExtensionsServerPluginSetup,
  getAlertEventsClient: (request: KibanaRequest) => Promise<AlertEventsClientApi>,
  checkAlertWritePrivilege: (request: KibanaRequest) => Promise<boolean>
): void {
  registerWorkerSteps(
    alertEventSteps,
    (factory: typeof createAlertEventHandler) =>
      getCreateAlertEventStepDefinition(getAlertEventsClient, checkAlertWritePrivilege, factory),
    {},
    (step) => workflowsExtensions.registerStepDefinition(step)
  );
}
