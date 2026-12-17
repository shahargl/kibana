/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { defineWorkerSteps } from '@kbn/workflows-extensions/server/step_registry/worker_step';
import { WorkflowStepKind } from '../remote/tokens';

/** Ordinary factories share one local and remote registration; no handler is imported at discovery. */
export const casesStepRegistry = defineWorkerSteps({
  kind: WorkflowStepKind,
  adapter: {
    modulePath: require.resolve('../remote/run_cases_step'),
    exportName: 'createCasesWorker',
  },
  steps: [
    {
      stepType: 'cases.getCase',
      modulePath: require.resolve('./steps/get_case'),
      exportName: 'getCaseStepDefinition',
    },
    {
      stepType: 'cases.markReviewed',
      modulePath: require.resolve('./steps/mark_reviewed'),
      exportName: 'markReviewedStepDefinition',
    },
    {
      stepType: 'cases.createCase',
      modulePath: require.resolve('./steps/create_case'),
      exportName: 'createCaseStepDefinition',
    },
    {
      stepType: 'cases.updateCase',
      modulePath: require.resolve('./steps/update_case'),
      exportName: 'updateCaseStepDefinition',
    },
    {
      stepType: 'cases.updateCases',
      modulePath: require.resolve('./steps/update_cases'),
      exportName: 'updateCasesStepDefinition',
    },
    {
      stepType: 'cases.addComment',
      modulePath: require.resolve('./steps/add_comment'),
      exportName: 'addCommentStepDefinition',
    },
    {
      stepType: 'cases.findCases',
      modulePath: require.resolve('./steps/find_cases'),
      exportName: 'findCasesStepDefinition',
    },
    {
      stepType: 'cases.setSeverity',
      modulePath: require.resolve('./steps/simple_steps'),
      exportName: 'setSeverityStepDefinition',
    },
    {
      stepType: 'cases.setStatus',
      modulePath: require.resolve('./steps/simple_steps'),
      exportName: 'setStatusStepDefinition',
    },
    {
      stepType: 'cases.closeCase',
      modulePath: require.resolve('./steps/simple_steps'),
      exportName: 'closeCaseStepDefinition',
    },
    {
      stepType: 'cases.deleteCases',
      modulePath: require.resolve('./steps/delete_cases'),
      exportName: 'deleteCasesStepDefinition',
    },
    {
      stepType: 'cases.assignCase',
      modulePath: require.resolve('./steps/simple_steps'),
      exportName: 'assignCaseStepDefinition',
    },
    {
      stepType: 'cases.unassignCase',
      modulePath: require.resolve('./steps/unassign_case'),
      exportName: 'unassignCaseStepDefinition',
    },
    {
      stepType: 'cases.addAlerts',
      modulePath: require.resolve('./steps/add_alerts'),
      exportName: 'addAlertsStepDefinition',
    },
    {
      stepType: 'cases.addEvents',
      modulePath: require.resolve('./steps/add_events'),
      exportName: 'addEventsStepDefinition',
    },
    {
      stepType: 'cases.findSimilarCases',
      modulePath: require.resolve('./steps/find_similar_cases'),
      exportName: 'findSimilarCasesStepDefinition',
    },
    {
      stepType: 'cases.setDescription',
      modulePath: require.resolve('./steps/simple_steps'),
      exportName: 'setDescriptionStepDefinition',
    },
    {
      stepType: 'cases.setTitle',
      modulePath: require.resolve('./steps/simple_steps'),
      exportName: 'setTitleStepDefinition',
    },
    {
      stepType: 'cases.addObservables',
      modulePath: require.resolve('./steps/add_observables'),
      exportName: 'addObservablesStepDefinition',
    },
    {
      stepType: 'cases.addTags',
      modulePath: require.resolve('./steps/add_tags'),
      exportName: 'addTagsStepDefinition',
    },
    {
      stepType: 'cases.setCategory',
      modulePath: require.resolve('./steps/simple_steps'),
      exportName: 'setCategoryStepDefinition',
    },
    {
      stepType: 'cases.getCasesByAlertId',
      modulePath: require.resolve('./steps/get_cases_by_alert_id'),
      exportName: 'getCasesByAlertIdStepDefinition',
    },
    {
      stepType: 'cases.getAllAttachments',
      modulePath: require.resolve('./steps/get_all_attachments'),
      exportName: 'getAllAttachmentsStepDefinition',
    },
    {
      stepType: 'cases.updateObservable',
      modulePath: require.resolve('./steps/update_observable'),
      exportName: 'updateObservableStepDefinition',
    },
    {
      stepType: 'cases.deleteObservable',
      modulePath: require.resolve('./steps/delete_observable'),
      exportName: 'deleteObservableStepDefinition',
    },
    {
      stepType: 'cases.bulkDeleteObservables',
      modulePath: require.resolve('./steps/bulk_delete_observables'),
      exportName: 'bulkDeleteObservablesStepDefinition',
    },
    {
      stepType: 'cases.getCases',
      modulePath: require.resolve('./steps/get_cases'),
      exportName: 'getCasesStepDefinition',
    },
    {
      stepType: 'cases.setCustomField',
      modulePath: require.resolve('./steps/set_custom_field'),
      exportName: 'setCustomFieldStepDefinition',
    },
    {
      stepType: 'cases.removeTags',
      modulePath: require.resolve('./steps/remove_tags'),
      exportName: 'removeTagsStepDefinition',
    },
    {
      stepType: 'cases.pushCases',
      modulePath: require.resolve('./steps/push_cases'),
      exportName: 'pushCasesStepDefinition',
    },
    {
      stepType: 'cases.deleteAttachments',
      modulePath: require.resolve('./steps/delete_attachments'),
      exportName: 'deleteAttachmentsStepDefinition',
    },
    {
      stepType: 'cases.setExtendedFields',
      modulePath: require.resolve('./steps/set_extended_fields'),
      exportName: 'setExtendedFieldsStepDefinition',
      flag: 'templates',
    },
  ],
});
