/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { defineWorkerSteps } from '@kbn/workflows-extensions/server/step_registry/worker_step';
import { createAlertWorker } from '../../remote/create_alert_step';
import { AlertEventStorageToken, WorkflowStepKind } from '../../remote/tokens';
import { createAlertEventHandler } from './steps/create_alert_event_handler';

export const alertEventSteps = defineWorkerSteps({
  kind: WorkflowStepKind,
  needs: [AlertEventStorageToken],
  adapter: createAlertWorker,
  steps: [{ stepType: 'alerting.create_alert', factory: createAlertEventHandler }],
});
