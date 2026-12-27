/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { randomUUID } from 'node:crypto';
import type { ApiClientFixture, EsClient } from '@kbn/scout';
import { expect } from '@kbn/scout/api';
import type { WorkflowExecutionListDto } from '@kbn/workflows';
import { workflowSystemIndex } from '../../../../server/storage/indices';
import type { Actor, Workflows } from '../fixtures';
import {
  apiTest,
  authenticationStep,
  MULTI_RUN_TIMEOUT,
  publicAccess,
  RUN_TIMEOUT,
  SEARCH_TIMEOUT,
  workflowPath,
  workflowYaml,
} from '../fixtures';

const WORKFLOW_INDEX = workflowSystemIndex('workflows');
const TASK_MANAGER_INDEX_PATTERN = '.kibana_task_manager*';
const SCHEDULED_TRIGGER = 'scheduled\n    with:\n      every: 1h';
const DISPATCH_TIMEOUT = 90_000;

interface StoredTaskDoc {
  index: string;
  id: string;
  seqNo: number;
  primaryTerm: number;
  status: string;
  runAt: string;
  params: Record<string, unknown>;
}

interface RestrictedTransportOptions {
  headers: { 'es-security-runas-user': string };
}

const getScheduledTaskDoc = async (
  esClient: EsClient,
  transportOptions: RestrictedTransportOptions,
  workflowId: string
): Promise<StoredTaskDoc | null> => {
  const docId = `task:workflow:${workflowId}:scheduled`;
  const response = await esClient.search<{
    task?: { status?: string; runAt?: string; params?: string };
  }>(
    {
      index: TASK_MANAGER_INDEX_PATTERN,
      seq_no_primary_term: true,
      query: { ids: { values: [docId] } },
      size: 1,
    },
    transportOptions
  );
  const hit = response.hits.hits[0];
  if (!hit?._source?.task || hit._seq_no == null || hit._primary_term == null) {
    return null;
  }
  const { status = '', runAt = '', params = '{}' } = hit._source.task;
  return {
    index: hit._index,
    id: docId,
    seqNo: hit._seq_no,
    primaryTerm: hit._primary_term,
    status,
    runAt,
    params: JSON.parse(params) as Record<string, unknown>,
  };
};

const waitForIdleScheduledTask = async (
  esClient: EsClient,
  transportOptions: RestrictedTransportOptions,
  workflowId: string,
  requireFutureRunAt = true,
  predicate?: (task: StoredTaskDoc) => boolean
): Promise<StoredTaskDoc> => {
  let task: StoredTaskDoc | null = null;
  await expect
    .poll(
      async () => {
        task = await getScheduledTaskDoc(esClient, transportOptions, workflowId);
        if (!task || task.status !== 'idle') return false;
        if (requireFutureRunAt && Date.parse(task.runAt) <= Date.now() + 30_000) return false;
        if (predicate && !predicate(task)) return false;
        return true;
      },
      { timeout: DISPATCH_TIMEOUT }
    )
    .toBe(true);
  if (!task) throw new Error(`Missing scheduled task for ${workflowId}`);
  return task;
};

const downgradeWorkflowDoc = async (
  esClient: EsClient,
  transportOptions: RestrictedTransportOptions,
  workflowId: string,
  options: {
    removeWorkflowUid?: boolean;
    removeScheduledTrigger?: boolean;
    removeOwnerId?: boolean;
  } = {}
): Promise<void> => {
  const current = await esClient.get<Record<string, unknown>>(
    {
      index: WORKFLOW_INDEX,
      id: workflowId,
    },
    transportOptions
  );
  if (!current._source) throw new Error(`Missing workflow document ${workflowId}`);
  const document: Record<string, unknown> = { ...current._source };
  delete document.run_as_owner;
  delete document.run_as_activation_id;
  if (options.removeOwnerId) {
    delete document.owner_id;
  }
  if (options.removeWorkflowUid) {
    delete document.workflowUid;
  }
  if (
    options.removeScheduledTrigger &&
    typeof document.definition === 'object' &&
    document.definition
  ) {
    document.definition = {
      ...(document.definition as Record<string, unknown>),
      triggers: [{ type: 'manual' }],
    };
  }
  await esClient.index(
    {
      index: WORKFLOW_INDEX,
      id: workflowId,
      document,
      refresh: 'wait_for',
    },
    transportOptions
  );
};

const patchScheduledTask = async (
  esClient: EsClient,
  transportOptions: RestrictedTransportOptions,
  workflowId: string,
  options: { stripDefinitionHash: boolean; triggerNow: boolean; expectOwnerTask?: boolean }
): Promise<void> => {
  for (let attempt = 0; attempt < 5; attempt++) {
    const task = await waitForIdleScheduledTask(
      esClient,
      transportOptions,
      workflowId,
      true,
      options.expectOwnerTask
        ? (candidate) =>
            typeof candidate.params.workflowUid === 'string' &&
            typeof candidate.params.activationId === 'string'
        : undefined
    );
    if (options.expectOwnerTask) {
      expect(typeof task.params.workflowUid).toBe('string');
      expect(typeof task.params.activationId).toBe('string');
      expect(task.params.apiKeyId).toBeUndefined();
    } else {
      expect(task.params.workflowUid).toBeUndefined();
      expect(task.params.activationId).toBeUndefined();
    }
    const nextParams: Record<string, unknown> = { ...task.params };
    if (options.stripDefinitionHash) {
      expect(typeof nextParams.definitionHash).toBe('string');
      delete nextParams.definitionHash;
    }
    try {
      await esClient.update(
        {
          index: task.index,
          id: task.id,
          if_seq_no: task.seqNo,
          if_primary_term: task.primaryTerm,
          refresh: 'wait_for',
          doc: {
            task: {
              params: JSON.stringify(nextParams),
              ...(options.triggerNow ? { runAt: new Date().toISOString() } : {}),
            },
          },
        },
        transportOptions
      );
      return;
    } catch (error) {
      const err = error as { statusCode?: number; meta?: { statusCode?: number } };
      const statusCode = err?.statusCode ?? err?.meta?.statusCode;
      if (statusCode !== 409 || attempt === 4) throw error;
    }
  }
};

const listExecutions = async (
  apiClient: ApiClientFixture,
  workflowId: string,
  actor: Actor,
  filters: Record<string, string> = {}
): Promise<WorkflowExecutionListDto['results']> => {
  const query = new URLSearchParams(filters).toString();
  const suffix = query ? `?${query}` : '';
  const response = await apiClient.get(`${workflowPath}/${workflowId}/executions${suffix}`, {
    headers: actor.headers,
  });
  expect(response).toHaveStatusCode(200);
  const { results }: WorkflowExecutionListDto = response.body;
  return results;
};

const waitForInitialTickSettled = async (
  apiClient: ApiClientFixture,
  workflows: Workflows,
  esClient: EsClient,
  transportOptions: RestrictedTransportOptions,
  workflowId: string,
  actor: Actor
): Promise<Set<string>> => {
  await waitForIdleScheduledTask(esClient, transportOptions, workflowId);
  let initialId: string | undefined;
  await expect
    .poll(
      async () => {
        const results = await listExecutions(apiClient, workflowId, actor);
        initialId = results[0]?.id;
        return initialId;
      },
      { timeout: DISPATCH_TIMEOUT }
    )
    .toBeDefined();
  if (initialId) {
    await workflows.wait(initialId, 'completed', actor);
  }
  const settled = await listExecutions(apiClient, workflowId, actor);
  return new Set(settled.map((run) => run.id));
};

const waitForNewExecution = async (
  apiClient: ApiClientFixture,
  workflows: Workflows,
  workflowId: string,
  actor: Actor,
  previousIds: Set<string>
) => {
  let executionId: string | undefined;
  await expect
    .poll(
      async () => {
        const results = await listExecutions(apiClient, workflowId, actor);
        executionId = results.find((run) => !previousIds.has(run.id))?.id;
        return executionId;
      },
      { timeout: DISPATCH_TIMEOUT }
    )
    .toBeDefined();
  if (!executionId) throw new Error(`Missing scheduled execution for ${workflowId}`);
  return workflows.wait(executionId, 'completed', actor);
};

apiTest.describe(
  'Backward compatibility for upgraded 9.6 scheduled workflows',
  { tag: '@local-stateful-classic' },
  () => {
    let restrictedUser = '';
    let transportOptions: RestrictedTransportOptions = {
      headers: { 'es-security-runas-user': '' },
    };

    apiTest.beforeAll(async ({ esClient }) => {
      restrictedUser = `workflow-legacy-upgrade-${randomUUID()}`;
      await esClient.security.putRole({
        name: restrictedUser,
        indices: [
          {
            names: [WORKFLOW_INDEX, TASK_MANAGER_INDEX_PATTERN],
            privileges: ['read', 'write'],
            allow_restricted_indices: true,
          },
        ],
      });
      await esClient.security.putUser({
        username: restrictedUser,
        password: randomUUID(),
        roles: [restrictedUser],
      });
      transportOptions = { headers: { 'es-security-runas-user': restrictedUser } };
    });

    apiTest.afterAll(async ({ esClient }) => {
      if (!restrictedUser) return;
      await esClient.security.deleteUser({ username: restrictedUser }).catch(() => undefined);
      await esClient.security.deleteRole({ name: restrictedUser }).catch(() => undefined);
    });

    apiTest(
      'pre-hash 9.6 public scheduled workflow keeps running as legacy and lets only its owner_id opt into Owner',
      async ({ apiClient, esClient, workflows, creator, editor }) => {
        apiTest.setTimeout(MULTI_RUN_TIMEOUT);
        const created = await workflows.create({
          yaml: workflowYaml(undefined, SCHEDULED_TRIGGER),
          access_control: publicAccess,
        });
        try {
          const beforeIds = await waitForInitialTickSettled(
            apiClient,
            workflows,
            esClient,
            transportOptions,
            created.id,
            creator
          );
          await downgradeWorkflowDoc(esClient, transportOptions, created.id);
          await patchScheduledTask(esClient, transportOptions, created.id, {
            stripDefinitionHash: true,
            triggerNow: true,
          });

          const run = await waitForNewExecution(
            apiClient,
            workflows,
            created.id,
            creator,
            beforeIds
          );
          expect(run).toMatchObject({
            triggeredBy: 'scheduled',
            executedBy: creator.uid,
            stepExecutions: [{ output: { username: creator.username } }],
          });
          expect(run.effectiveIdentity).toBeUndefined();

          await expect
            .poll(async () => (await listExecutions(apiClient, created.id, creator)).length, {
              timeout: SEARCH_TIMEOUT,
            })
            .toBeGreaterThanOrEqual(1);
          expect(
            await listExecutions(apiClient, created.id, creator, { runAsMode: 'owner' })
          ).toStrictEqual([]);
          expect(
            await listExecutions(apiClient, created.id, creator, { runAsMode: 'initiator' })
          ).toStrictEqual([]);
          expect(
            await listExecutions(apiClient, created.id, creator, {
              ranAsProfileUid: creator.uid,
            })
          ).toStrictEqual([]);

          const editorRead = await workflows.read(created.id, editor);
          expect(editorRead.run_as_owner).toBeUndefined();
          expect(editorRead.run_as_permissions).toMatchObject({
            owner: { allowed: false, reason: 'not_owner' },
            initiator: { allowed: false, reason: 'not_owner' },
          });
          const editorOptIn = await apiClient.put(`${workflowPath}/${created.id}`, {
            headers: editor.headers,
            body: { yaml: workflowYaml('owner', SCHEDULED_TRIGGER) },
          });
          expect(editorOptIn).toHaveStatusCode(403);

          const creatorRead = await workflows.read(created.id, creator);
          expect(creatorRead.run_as_owner).toBeUndefined();
          expect(creatorRead.run_as_permissions).toMatchObject({
            owner: { allowed: true },
            initiator: { allowed: false, reason: 'has_schedule' },
          });

          const optIn = await apiClient.put(`${workflowPath}/${created.id}`, {
            headers: creator.headers,
            body: { yaml: workflowYaml('owner', SCHEDULED_TRIGGER) },
          });
          expect(optIn).toHaveStatusCode(200);

          const optedIn = await workflows.read(created.id, creator);
          expect(optedIn.run_as_owner).toMatchObject({
            profile_uid: creator.uid,
            username: creator.username,
          });
          expect(optedIn.access_control).toMatchObject({ access_mode: 'private', entries: [] });

          const beforeOwnerIds = new Set(
            (await listExecutions(apiClient, created.id, creator)).map((item) => item.id)
          );
          await patchScheduledTask(esClient, transportOptions, created.id, {
            stripDefinitionHash: false,
            triggerNow: true,
            expectOwnerTask: true,
          });

          const ownerRun = await waitForNewExecution(
            apiClient,
            workflows,
            created.id,
            creator,
            beforeOwnerIds
          );
          expect(ownerRun).toMatchObject({
            triggeredBy: 'scheduled',
            effectiveIdentity: {
              mode: 'owner',
              profileUid: creator.uid,
              username: creator.username,
            },
            stepExecutions: [{ output: { username: creator.username } }],
          });
        } finally {
          await workflows.update(created.id, { enabled: false });
        }
      }
    );

    apiTest(
      'pre-ACL legacy workflow without owner_id or run_as_owner refuses user-mode opt-in',
      async ({ apiClient, esClient, workflows, creator }) => {
        const created = await workflows.create({
          yaml: workflowYaml(undefined),
          access_control: publicAccess,
        });
        await downgradeWorkflowDoc(esClient, transportOptions, created.id, {
          removeOwnerId: true,
        });

        const read = await workflows.read(created.id, creator);
        expect(read.run_as_owner).toBeUndefined();
        expect(read.run_as_permissions).toMatchObject({
          owner: { allowed: false, reason: 'owner_has_no_profile' },
          initiator: { allowed: false, reason: 'owner_has_no_profile' },
        });

        const optIn = await apiClient.put(`${workflowPath}/${created.id}`, {
          headers: creator.headers,
          body: { yaml: workflowYaml('owner') },
        });
        expect(optIn).toHaveStatusCode(403);
        expect(optIn.body.message).toContain('owner_has_no_profile');
      }
    );

    apiTest(
      'pre-hash 9.6 private scheduled workflow without run_as_owner still passes private ACL checks',
      async ({ apiClient, esClient, workflows, creator, editor }) => {
        apiTest.setTimeout(MULTI_RUN_TIMEOUT);
        const created = await workflows.create({
          yaml: workflowYaml(undefined, SCHEDULED_TRIGGER),
          access_control: { access_mode: 'private', entries: [] },
        });
        try {
          const beforeIds = await waitForInitialTickSettled(
            apiClient,
            workflows,
            esClient,
            transportOptions,
            created.id,
            creator
          );
          await downgradeWorkflowDoc(esClient, transportOptions, created.id);
          await patchScheduledTask(esClient, transportOptions, created.id, {
            stripDefinitionHash: true,
            triggerNow: true,
          });

          const scheduledRun = await waitForNewExecution(
            apiClient,
            workflows,
            created.id,
            creator,
            beforeIds
          );
          expect(scheduledRun).toMatchObject({
            triggeredBy: 'scheduled',
            stepExecutions: [{ output: { username: creator.username } }],
          });
          expect(scheduledRun.effectiveIdentity).toBeUndefined();

          expect(
            await apiClient.get(`${workflowPath}/${created.id}`, { headers: editor.headers })
          ).toHaveStatusCode(404);
          expect(
            await apiClient.post(`${workflowPath}/${created.id}/run`, {
              headers: editor.headers,
              body: { inputs: {} },
            })
          ).toHaveStatusCode(404);

          const manualRun = await workflows.wait(await workflows.start(created.id, creator));
          expect(manualRun.effectiveIdentity).toBeUndefined();
          expect(manualRun.stepExecutions).toMatchObject([
            { output: { username: creator.username } },
          ]);
        } finally {
          await workflows.update(created.id, { enabled: false });
        }
      }
    );

    apiTest(
      '9.6 hashed scheduled workflow without run_as_owner or workflowUid keeps firing after upgrade',
      async ({ apiClient, esClient, workflows, creator }) => {
        apiTest.setTimeout(RUN_TIMEOUT);
        const created = await workflows.create({
          yaml: workflowYaml(undefined, SCHEDULED_TRIGGER),
          access_control: publicAccess,
        });
        try {
          const beforeIds = await waitForInitialTickSettled(
            apiClient,
            workflows,
            esClient,
            transportOptions,
            created.id,
            creator
          );
          await downgradeWorkflowDoc(esClient, transportOptions, created.id, {
            removeWorkflowUid: true,
          });
          await patchScheduledTask(esClient, transportOptions, created.id, {
            stripDefinitionHash: false,
            triggerNow: true,
          });

          const run = await waitForNewExecution(
            apiClient,
            workflows,
            created.id,
            creator,
            beforeIds
          );
          expect(run).toMatchObject({
            triggeredBy: 'scheduled',
            stepExecutions: [{ output: { username: creator.username } }],
          });
          expect(run.effectiveIdentity).toBeUndefined();

          const read = await workflows.read(created.id, creator);
          expect(read.run_as_permissions).toMatchObject({
            owner: { allowed: false, reason: 'missing_workflow_uid' },
            initiator: { allowed: false, reason: 'missing_workflow_uid' },
          });

          const ownerOptIn = await apiClient.put(`${workflowPath}/${created.id}`, {
            headers: creator.headers,
            body: { yaml: workflowYaml('owner', SCHEDULED_TRIGGER) },
          });
          expect(ownerOptIn).toHaveStatusCode(400);
          expect(ownerOptIn.body.message).toContain('UID');

          const initiatorOptIn = await apiClient.put(`${workflowPath}/${created.id}`, {
            headers: creator.headers,
            body: { yaml: workflowYaml('initiator') },
          });
          expect(initiatorOptIn).toHaveStatusCode(400);
          expect(initiatorOptIn.body.message).toContain('UID');
        } finally {
          await workflows.update(created.id, { enabled: false });
        }
      }
    );

    apiTest(
      'editing an upgraded 9.6 scheduled workflow preserves legacy mode and refreshes its keyed task',
      async ({ apiClient, esClient, workflows, creator, editor }) => {
        apiTest.setTimeout(MULTI_RUN_TIMEOUT);
        const created = await workflows.create({
          yaml: workflowYaml(undefined, SCHEDULED_TRIGGER),
          access_control: publicAccess,
        });
        try {
          await waitForInitialTickSettled(
            apiClient,
            workflows,
            esClient,
            transportOptions,
            created.id,
            creator
          );
          await downgradeWorkflowDoc(esClient, transportOptions, created.id);
          await patchScheduledTask(esClient, transportOptions, created.id, {
            stripDefinitionHash: true,
            triggerNow: false,
          });

          const editedYaml = workflowYaml(
            undefined,
            SCHEDULED_TRIGGER,
            `${authenticationStep}  - name: note\n    type: console\n    with:\n      message: "edited legacy"\n`
          );
          const updated = await workflows.update(created.id, { yaml: editedYaml }, editor);
          expect(updated.run_as_owner).toBeUndefined();
          expect(updated.definition?.settings?.run_as).toBeUndefined();

          await expect
            .poll(
              async () => {
                const task = await getScheduledTaskDoc(esClient, transportOptions, created.id);
                return task?.status === 'idle' && typeof task.params.definitionHash === 'string';
              },
              { timeout: SEARCH_TIMEOUT }
            )
            .toBe(true);
          const refreshedTask = await waitForIdleScheduledTask(
            esClient,
            transportOptions,
            created.id
          );
          expect(typeof refreshedTask.params.definitionHash).toBe('string');
          expect(refreshedTask.params.workflowUid).toBeUndefined();
          expect(refreshedTask.params.activationId).toBeUndefined();

          const beforeIds = new Set(
            (await listExecutions(apiClient, created.id, creator)).map((run) => run.id)
          );
          await patchScheduledTask(esClient, transportOptions, created.id, {
            stripDefinitionHash: false,
            triggerNow: true,
          });

          const run = await waitForNewExecution(
            apiClient,
            workflows,
            created.id,
            creator,
            beforeIds
          );
          expect(run).toMatchObject({
            triggeredBy: 'scheduled',
            stepExecutions: expect.arrayContaining([
              expect.objectContaining({
                stepId: 'authenticate',
                output: { username: editor.username },
              }),
            ]),
          });
          expect(run.effectiveIdentity).toBeUndefined();
        } finally {
          await workflows.update(created.id, { enabled: false });
        }
      }
    );

    apiTest(
      'pre-hash 9.6 scheduled task is skipped cleanly when its scheduled trigger is gone',
      async ({ apiClient, esClient, workflows, creator }) => {
        apiTest.setTimeout(RUN_TIMEOUT);
        const created = await workflows.create({
          yaml: workflowYaml(undefined, SCHEDULED_TRIGGER),
          access_control: publicAccess,
        });
        try {
          const beforeIds = await waitForInitialTickSettled(
            apiClient,
            workflows,
            esClient,
            transportOptions,
            created.id,
            creator
          );
          await downgradeWorkflowDoc(esClient, transportOptions, created.id, {
            removeScheduledTrigger: true,
          });
          const triggeredAt = Date.now();
          await patchScheduledTask(esClient, transportOptions, created.id, {
            stripDefinitionHash: true,
            triggerNow: true,
          });

          // Wait until Task Manager processes the due tick and advances runAt to the next minute.
          await expect
            .poll(
              async () => {
                const task = await getScheduledTaskDoc(esClient, transportOptions, created.id);
                if (!task || task.status !== 'idle') return 0;
                return Date.parse(task.runAt);
              },
              { timeout: DISPATCH_TIMEOUT }
            )
            .toBeGreaterThan(triggeredAt + 15_000);

          const afterIds = (await listExecutions(apiClient, created.id, creator)).filter(
            (run) => !beforeIds.has(run.id)
          );
          expect(afterIds).toStrictEqual([]);
        } finally {
          await workflows.update(created.id, { enabled: false });
        }
      }
    );
  }
);
