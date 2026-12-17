/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { defineWorkerSteps } from '@kbn/workflows-extensions/server/step_registry/worker_step';
import { createCasesWorker } from '../remote/run_cases_step';
import { WorkflowStepKind } from '../remote/tokens';
import { addAlertsStepDefinition } from './steps/add_alerts';
import { addAttachmentsWorkerStepDefinition } from './steps/add_attachments_handler';
import { addCommentStepDefinition } from './steps/add_comment';
import { addEventsStepDefinition } from './steps/add_events';
import { addObservablesStepDefinition } from './steps/add_observables';
import { addTagsStepDefinition } from './steps/add_tags';
import { bulkDeleteObservablesStepDefinition } from './steps/bulk_delete_observables';
import { createCaseStepDefinition } from './steps/create_case';
import { createCaseFromTemplateStepDefinition } from './steps/create_case_from_template';
import { deleteAttachmentsStepDefinition } from './steps/delete_attachments';
import { deleteCasesStepDefinition } from './steps/delete_cases';
import { deleteObservableStepDefinition } from './steps/delete_observable';
import { findCasesStepDefinition } from './steps/find_cases';
import { findSimilarCasesStepDefinition } from './steps/find_similar_cases';
import { getAllAttachmentsStepDefinition } from './steps/get_all_attachments';
import { getCaseStepDefinition } from './steps/get_case';
import { getCasesStepDefinition } from './steps/get_cases';
import { getCasesByAlertIdStepDefinition } from './steps/get_cases_by_alert_id';
import { markReviewedStepDefinition } from './steps/mark_reviewed';
import { pushCasesStepDefinition } from './steps/push_cases';
import { removeTagsStepDefinition } from './steps/remove_tags';
import { setCustomFieldStepDefinition } from './steps/set_custom_field';
import { setExtendedFieldsStepDefinition } from './steps/set_extended_fields';
import {
  assignCaseStepDefinition,
  closeCaseStepDefinition,
  setCategoryStepDefinition,
  setDescriptionStepDefinition,
  setSeverityStepDefinition,
  setStatusStepDefinition,
  setTitleStepDefinition,
} from './steps/simple_steps';
import { unassignCaseStepDefinition } from './steps/unassign_case';
import { updateCaseStepDefinition } from './steps/update_case';
import { updateCasesStepDefinition } from './steps/update_cases';
import { updateObservableStepDefinition } from './steps/update_observable';

/**
 * Single typed registry shared by local registration and worker discovery.
 * The bundler extracts module paths, export names, and step IDs statically from these ES imports.
 */
export const casesStepRegistry = defineWorkerSteps({
  kind: WorkflowStepKind,
  adapter: createCasesWorker,
  steps: [
    getCaseStepDefinition,
    markReviewedStepDefinition,
    createCaseStepDefinition,
    updateCaseStepDefinition,
    updateCasesStepDefinition,
    addCommentStepDefinition,
    findCasesStepDefinition,
    setSeverityStepDefinition,
    setStatusStepDefinition,
    closeCaseStepDefinition,
    deleteCasesStepDefinition,
    assignCaseStepDefinition,
    unassignCaseStepDefinition,
    addAlertsStepDefinition,
    addEventsStepDefinition,
    findSimilarCasesStepDefinition,
    setDescriptionStepDefinition,
    setTitleStepDefinition,
    addObservablesStepDefinition,
    addTagsStepDefinition,
    setCategoryStepDefinition,
    getCasesByAlertIdStepDefinition,
    getAllAttachmentsStepDefinition,
    updateObservableStepDefinition,
    deleteObservableStepDefinition,
    bulkDeleteObservablesStepDefinition,
    getCasesStepDefinition,
    setCustomFieldStepDefinition,
    removeTagsStepDefinition,
    pushCasesStepDefinition,
    deleteAttachmentsStepDefinition,
    { factory: setExtendedFieldsStepDefinition, flag: 'templates' },
    { factory: createCaseFromTemplateStepDefinition, options: ['templates'] },
    {
      factory: addAttachmentsWorkerStepDefinition,
      flag: 'attachments',
      localRegistration: 'deferred',
    },
  ],
});
