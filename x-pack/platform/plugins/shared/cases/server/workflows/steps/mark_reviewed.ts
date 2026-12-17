/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { createServerStepDefinition } from '@kbn/workflows-extensions/server/step_registry/types';
import {
  setTitleStepCommonDefinition,
  type SetTitleStepInput,
} from '../../../common/workflows/steps/set_title';
import { MarkReviewedStepTypeId } from '../../../common/workflows/steps/mark_reviewed';
import type { GetWorkflowCasesClient } from '../types';
import { createUpdateSingleCaseStepHandler } from './update_case_helpers';

export const markReviewedStepDefinition = (getCasesClient: GetWorkflowCasesClient) =>
  createServerStepDefinition({
    ...setTitleStepCommonDefinition,
    id: MarkReviewedStepTypeId,
    handler: createUpdateSingleCaseStepHandler<SetTitleStepInput>(getCasesClient, ({ title }) => ({
      title: `[reviewed] ${title}`,
    })),
  });
