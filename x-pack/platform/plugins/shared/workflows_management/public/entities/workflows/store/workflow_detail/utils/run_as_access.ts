/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { isEqual } from 'lodash';
import { type Document, isMap, isSeq, parseDocument } from 'yaml';
import type { AccessControlInput } from '@kbn/entity-access-control';
import { i18n } from '@kbn/i18n';
import type {
  RunAsPermissionReason,
  WorkflowAccessControlRole,
  WorkflowDetailDto,
} from '@kbn/workflows';
import { findRunAsMode } from '@kbn/workflows';

export type WorkflowAccessInput = AccessControlInput<WorkflowAccessControlRole>;

export interface PendingAccess {
  value: WorkflowAccessInput;
  ownerMode: boolean;
}

export const readRunAs = (document: Document): string | undefined => {
  const value = document.getIn(['settings', 'run_as']);
  return typeof value === 'string' && value ? (findRunAsMode(value) ?? value) : undefined;
};

export const noInitiatorMessage = i18n.translate('workflows.editor.runAs.noInitiator', {
  defaultMessage: 'Remove the schedule, event or alert trigger to use Initiator.',
});

/** Check triggers in the current draft, which the server's saved permissions cannot see. */
export const getInitiatorRestriction = (document: Document): RunAsPermissionReason | undefined => {
  const triggers = document.get('triggers', true);
  if (!isSeq(triggers)) return;
  for (const trigger of triggers.items.filter(isMap)) {
    const type = trigger.get('type');
    if (type === 'scheduled') return 'has_schedule';
    if (type === 'alert') return 'has_alert_action';
    if (type !== 'manual' && type !== 'page') return 'has_event_trigger';
  }
};

export const isOwnerMode = (yaml: string): boolean => readRunAs(parseDocument(yaml)) === 'owner';

export const canManageAccess = (workflow?: WorkflowDetailDto): boolean =>
  !workflow || workflow.permissions?.manage === true;

/** Entering Owner discards old grants too. Only a choice against this default is consent. */
export const getAccessDefault = (
  workflow: WorkflowDetailDto | undefined,
  ownerMode: boolean
): WorkflowAccessInput => {
  if (ownerMode && (!workflow || !isOwnerMode(workflow.yaml))) {
    return { access_mode: 'private', entries: [] };
  }
  return {
    access_mode: workflow?.access_control?.access_mode ?? 'public',
    entries:
      workflow?.access_control?.entries.map(({ type, id, role }) => ({ type, id, role })) ?? [],
  };
};

export const getPendingAccess = (
  workflow: WorkflowDetailDto | undefined,
  ownerMode: boolean,
  value: WorkflowAccessInput
): PendingAccess | undefined =>
  canManageAccess(workflow) && !isEqual(getAccessDefault(workflow, ownerMode), value)
    ? { ownerMode, value }
    : undefined;

export const getAccessToSave = (
  workflow: WorkflowDetailDto | undefined,
  pending: PendingAccess | undefined,
  yaml: string
): WorkflowAccessInput | undefined =>
  pending && canManageAccess(workflow) && pending.ownerMode === isOwnerMode(yaml)
    ? pending.value
    : undefined;
