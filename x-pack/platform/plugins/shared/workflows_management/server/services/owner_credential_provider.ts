/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import Boom from '@hapi/boom';
import { isEqual } from 'lodash';
import type { KibanaRequest } from '@kbn/core/server';
import { SavedObjectsErrorHelpers } from '@kbn/core/server';
import type { TaskManagerSetupContract } from '@kbn/task-manager-plugin/server';
import {
  getWorkflowPermissions,
  isOwner,
  type WorkflowDetailDto,
  WorkflowsManagementApiActions,
} from '@kbn/workflows';
import {
  getOwnerIdentityTaskId,
  getOwnerIdentityTaskParams,
  GLOBAL_WORKFLOW_SPACE_ID,
  OWNER_IDENTITY_TASK_TYPE,
  type OwnerIdentityTaskParams,
} from '@kbn/workflows/server';
import type { WorkflowCrudDeps } from './types';
import { WorkflowIdentities } from './workflow_identities';
import { getSavedRunAs } from './workflow_run_as';
import type { WorkflowProperties } from '../storage/workflow_storage';

type OwnerStatus = Pick<WorkflowDetailDto, 'run_as_needs_repair' | 'run_as_error'>;

const unavailable = () =>
  Boom.serverUnavailable('The workflow owner credential is unavailable. Please retry.');
const stale = () => Boom.conflict('This workflow owner activation is no longer current.');
const missingMetadata = () =>
  Boom.conflict('The workflow owner or activation metadata is missing.');
const accessDenied = () => Boom.forbidden('The workflow owner no longer has access to run it.');

const getParams = (document: WorkflowProperties) => {
  if (document.managed || document.spaceId === GLOBAL_WORKFLOW_SPACE_ID) return;
  const params = getOwnerIdentityTaskParams(document, document.spaceId);
  if (!params || params.owner.profile_uid !== document.owner_id) return;
  return params;
};

/** Identity tasks are disabled and have no executable work, even if manually invoked. */
export const registerOwnerIdentityTask = (taskManager: TaskManagerSetupContract): void => {
  taskManager.registerTaskDefinitions({
    [OWNER_IDENTITY_TASK_TYPE]: {
      title: 'Workflow owner identity',
      createTaskRunner: () => ({ run: async () => undefined }),
    },
  });
};

export class OwnerCredentialProvider {
  private readonly identities: WorkflowIdentities;

  constructor(private readonly deps: WorkflowCrudDeps) {
    this.identities = new WorkflowIdentities(deps.getCoreStart, deps.runAsModesEnabled);
  }

  async afterWrite(
    previous: WorkflowProperties | null | undefined,
    document: WorkflowProperties,
    request?: KibanaRequest
  ): Promise<void> {
    const wasOwner = getSavedRunAs(previous) === 'owner';
    const owner = getSavedRunAs(document) === 'owner';
    if (wasOwner === owner) return;
    if (previous && wasOwner) {
      await this.invalidate(previous);
      return;
    }

    if (!this.deps.runAsModesEnabled || !request || document.deleted_at) return;
    const params = getParams(document);
    if (!params) return;
    try {
      await this.assertCreator(params, request);
      if (!(await this.hasAccess(document, params))) throw accessDenied();
      await this.store(params, request, false);
    } catch {
      // The workflow is already committed. Status distinguishes a missing task from an outage.
      this.deps.logger.warn('Could not activate the workflow owner credential.');
    }
  }

  async invalidate(document: WorkflowProperties): Promise<void> {
    const { workflowUid, run_as_activation_id: activationId } = document;
    if (!workflowUid || !activationId) return;
    await this.remove({ workflowUid, activationId });
  }

  async repair(document: WorkflowProperties, request: KibanaRequest): Promise<void> {
    if (!this.deps.runAsModesEnabled) throw Boom.forbidden('Run as owner repair is disabled.');
    if (document.deleted_at || getSavedRunAs(document) !== 'owner') throw stale();
    const params = getParams(document);
    if (!params) throw missingMetadata();
    await this.assertCreator(params, request);
    const current = await this.readCurrent(params);
    if (!current || current.deleted_at) throw stale();
    if (!(await this.needsRepair(current))) return;
    await this.store(params, request, true);
  }

  private async needsRepair(document: WorkflowProperties): Promise<boolean> {
    const { run_as_error: error, run_as_needs_repair: repair } = await this.status(document);
    if (error === 'access_denied') throw accessDenied();
    if (error === 'missing_metadata') throw missingMetadata();
    if (repair === undefined) throw unavailable();
    return repair;
  }

  async status(document: WorkflowProperties): Promise<OwnerStatus> {
    if (getSavedRunAs(document) !== 'owner') return {};
    const params = getParams(document);
    if (!params) return { run_as_error: 'missing_metadata' };
    try {
      if (!(await this.hasAccess(document, params))) return { run_as_error: 'access_denied' };
      const request = await this.getRequest(params);
      if (request === null) return { run_as_needs_repair: true };
      return await this.authenticate(request, params);
    } catch {
      return { run_as_error: 'unavailable' };
    }
  }

  private async assertCreator(params: OwnerIdentityTaskParams, request: KibanaRequest) {
    const caller = await this.identities.resolveCreatorIdentity(request);
    if (
      request.spaceId !== params.spaceId ||
      !caller?.profile_uid ||
      !isOwner(params.owner, caller)
    ) {
      throw Boom.forbidden('Only the workflow creator can set the owner credential.');
    }
  }

  private async hasAccess(
    document: WorkflowProperties,
    { owner, spaceId }: OwnerIdentityTaskParams
  ) {
    const { authz } = this.deps;
    const uid = owner.profile_uid;
    if (!getWorkflowPermissions(document, uid).execute) return false;
    if (!authz) throw unavailable();
    const result = await authz.checkUserProfilesPrivileges(new Set([uid])).atSpace(spaceId, {
      kibana: [authz.actions.api.get(WorkflowsManagementApiActions.execute)],
    });
    if (result.errors?.count) throw unavailable();
    return result.hasPrivilegeUids.includes(uid);
  }

  private async getRequest(params: OwnerIdentityTaskParams): Promise<KibanaRequest | null> {
    const { taskManager } = this.deps;
    if (!taskManager) throw unavailable();
    try {
      return await taskManager.getFakeRequestForTask(getOwnerIdentityTaskId(params), {
        taskType: OWNER_IDENTITY_TASK_TYPE,
        params,
      });
    } catch (error) {
      // Task Manager can also refuse mismatched metadata. Only a missing task proves absence.
      if (SavedObjectsErrorHelpers.isNotFoundError(error)) return null;
      throw unavailable();
    }
  }

  private async authenticate(
    request: KibanaRequest,
    params: OwnerIdentityTaskParams
  ): Promise<OwnerStatus> {
    if (request.spaceId !== params.spaceId) throw unavailable();
    const client = this.deps.getCoreStart().elasticsearch.client.asScoped(request);
    try {
      const user = await client.asCurrentUser.security.authenticate();
      if (user.username !== params.owner.username) throw unavailable();
      return { run_as_needs_repair: false };
    } catch (error) {
      if (error?.statusCode === 401) return { run_as_needs_repair: true };
      if (error?.statusCode === 403) return { run_as_error: 'access_denied' };
      throw unavailable();
    }
  }

  private async store(params: OwnerIdentityTaskParams, request: KibanaRequest, repair: boolean) {
    const { taskManager } = this.deps;
    if (!taskManager) throw unavailable();
    try {
      await taskManager.ensureScheduled(
        {
          id: getOwnerIdentityTaskId(params),
          taskType: OWNER_IDENTITY_TASK_TYPE,
          params,
          scope: ['workflows'],
          state: {},
          enabled: false,
        },
        { request, cloneApiKey: true, ...(repair && { regenerateApiKey: true }) }
      );
    } catch {
      throw unavailable();
    }

    // A purge or mode change can finish its own cleanup before ensureScheduled completes.
    const current = await this.readCurrent(params);
    if (!current) {
      await this.remove(params);
      throw stale();
    }
    if (repair) {
      if (current.deleted_at) throw stale();
      // A concurrent removal can make ensureScheduled resolve without replacing anything.
      if (await this.needsRepair(current)) throw unavailable();
    }
  }

  private async readCurrent(params: OwnerIdentityTaskParams): Promise<WorkflowProperties | null> {
    const { workflowUid, spaceId } = params;
    // Include soft-deleted documents: they still own their activation until purge.
    const response = await this.deps.workflowStorage
      .getClient()
      .search({
        query: { bool: { filter: [{ term: { workflowUid } }, { term: { spaceId } }] } },
        size: 2,
        track_total_hits: false,
        allow_partial_search_results: false,
      })
      .catch(() => {
        throw unavailable();
      });
    const { hits } = response.hits;
    if (response.timed_out || response._shards.failed || hits.length > 1) throw unavailable();
    if (!hits.length) return null;
    const current = hits[0]._source;
    if (!current) throw unavailable();
    if (
      current.workflowUid !== workflowUid ||
      current.spaceId !== spaceId ||
      current.run_as_activation_id !== params.activationId ||
      getSavedRunAs(current) !== 'owner'
    ) {
      return null;
    }
    if (!isEqual(getParams(current), params)) throw missingMetadata();
    return current;
  }

  private async remove(params: Pick<OwnerIdentityTaskParams, 'workflowUid' | 'activationId'>) {
    const { taskManager } = this.deps;
    if (!taskManager) throw unavailable();
    try {
      await taskManager.removeIfExists(getOwnerIdentityTaskId(params));
    } catch {
      throw unavailable();
    }
  }
}
