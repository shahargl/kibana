/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import Boom from '@hapi/boom';
import { randomUUID } from 'node:crypto';
import type { KibanaRequest } from '@kbn/core/server';
import {
  type CreateWorkflowCommand,
  findRunAsMode,
  getRunAsServiceAccountId,
  isOwner,
  type WorkflowDetailDto,
} from '@kbn/workflows';
import { GLOBAL_WORKFLOW_SPACE_ID } from '@kbn/workflows/server';
import {
  InvalidYamlSchemaError,
  isRecord,
  parseYamlToJSONWithoutValidation,
} from '@kbn/workflows-yaml';
import type { WorkflowAccessControlService } from './workflow_access_control';
import type { WorkflowIdentities } from './workflow_identities';
import { getRunAsModeUnavailableMessage, readYamlRunAs } from '../api/lib/workflow_prepare';
import type { WorkflowProperties } from '../storage/workflow_storage';

export const getSavedRunAs = (
  workflow?: Pick<WorkflowDetailDto, 'definition' | 'yaml'> | null
): string | undefined => {
  if (!workflow) return;
  const value = workflow.definition
    ? workflow.definition.settings?.run_as
    : readYamlRunAs(workflow.yaml ?? '');
  return typeof value === 'string' ? (findRunAsMode(value) ?? value) : undefined;
};

export const assertDraftRunAsUnchanged = (
  workflow: WorkflowDetailDto | null,
  next?: string
): void => {
  if (getSavedRunAs(workflow) !== (next && (findRunAsMode(next) ?? next))) {
    throw Boom.badRequest('Save the Run as change before testing this workflow.');
  }
};

export const INITIATOR_TRIGGER_ERROR =
  'Run as initiator does not support schedules, events or alert actions. Remove the trigger or choose Owner or a service account.';

/** Invalid drafts retain their trigger choices in YAML even when the definition is cleared. */
export const hasIncompatibleInitiatorTriggers = (
  document: WorkflowProperties,
  next: string | undefined
): boolean => {
  if (next !== 'initiator' || document.deleted_at) return false;
  const draft = !document.definition && parseYamlToJSONWithoutValidation(document.yaml);
  const triggers =
    document.definition?.triggers ??
    (draft && draft.success && isRecord(draft.json) ? draft.json.triggers : undefined);
  return (
    Array.isArray(triggers) &&
    triggers.some(
      (trigger) => !isRecord(trigger) || (trigger.type !== 'manual' && trigger.type !== 'page')
    )
  );
};

type AccessInput = CreateWorkflowCommand['access_control'];

interface SaveContext {
  id: string;
  previous?: WorkflowProperties | null;
  document: WorkflowProperties;
  request?: KibanaRequest;
  input?: AccessInput;
  identities: WorkflowIdentities;
  access: WorkflowAccessControlService;
}

const assertCreator = async ({
  previous,
  document,
  request,
  identities,
}: SaveContext): Promise<void> => {
  const owner = previous ? previous.run_as_owner : document.run_as_owner;
  if (!owner?.profile_uid || !owner.username || !owner.realm) {
    throw Boom.forbidden('Cannot change Run as: owner_has_no_profile.');
  }
  const caller = request && (await identities.resolveCreatorIdentity(request));
  if (!caller?.profile_uid || !isOwner(owner, caller)) {
    throw Boom.forbidden(`Only ${owner.username} can select or remove a Run as mode.`);
  }
};

/** Authorize a destination after the ordinary edit check, before touching any binding or task. */
export const assertRunAsChangeAllowed = async (
  context: SaveContext & { before: string | undefined; next: string | undefined }
): Promise<void> => {
  const { before, next, previous, document, identities, request } = context;
  if (before === next) return;
  const mode = findRunAsMode(next ?? '');
  if (mode && (!identities.runAsModesEnabled || !request)) {
    throw new InvalidYamlSchemaError(getRunAsModeUnavailableMessage(mode));
  }
  if (!mode && !findRunAsMode(before ?? '')) return;
  // Only a real binding, checked by withWorkflowBindingChange, is an alternative to ownership.
  if (getRunAsServiceAccountId(document.definition?.settings)) return;
  await assertCreator(context);
  if (
    mode &&
    (!document.workflowUid ||
      document.spaceId === GLOBAL_WORKFLOW_SPACE_ID ||
      request?.spaceId !== document.spaceId ||
      previous?.managed ||
      document.managed)
  ) {
    const label = mode === 'owner' ? 'Owner' : 'Initiator';
    throw Boom.badRequest(`${label} mode requires a user workflow with a UID in this space.`);
  }
};

/** An old public ACL or list of editors is not consent to delegate the owner's privileges. */
export const applyOwnerAccessDefault = (
  document: WorkflowProperties,
  input?: AccessInput
): void => {
  document.owner_id = document.run_as_owner?.profile_uid;
  if (!input) document.access_control = { access_mode: 'private', entries: [] };
};

/** Finalize the candidate that the OCC writer will persist and return to the caller. */
export const prepareRunAsSave = async (context: SaveContext): Promise<void> => {
  const { previous, document, input, request, id, access } = context;
  const before = getSavedRunAs(previous);
  const next = getSavedRunAs(document);
  if (previous?.spaceId && previous.spaceId !== document.spaceId && (before || next || input)) {
    throw Boom.forbidden('Run as and access cannot be transferred across spaces.');
  }
  await assertRunAsChangeAllowed({ ...context, before, next });
  if (hasIncompatibleInitiatorTriggers(document, next)) {
    throw new InvalidYamlSchemaError(INITIATOR_TRIGGER_ERROR);
  }
  const wasOwner = before === 'owner';
  const owner = next === 'owner';
  if (owner && !wasOwner) {
    document.run_as_activation_id = randomUUID();
    applyOwnerAccessDefault(document, input);
  } else if (wasOwner && !owner) {
    delete document.run_as_activation_id;
  }
  if (input) {
    if (!request) throw Boom.forbidden('Changing access requires a user request.');
    Object.assign(
      document,
      await access.prepareForSave({
        id,
        spaceId: document.spaceId,
        input,
        request,
        existing: previous,
        ownerId: document.owner_id,
      })
    );
  }
};
