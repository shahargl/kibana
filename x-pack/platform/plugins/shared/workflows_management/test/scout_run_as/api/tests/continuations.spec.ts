/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { randomUUID } from 'node:crypto';
import type { SamlAuth } from '@kbn/scout';
import { expect } from '@kbn/scout/api';
import {
  apiTest,
  authenticationStep,
  CONTINUATION_TIMEOUT,
  MULTI_RUN_TIMEOUT,
  privateAccess,
  publicAccess,
  readWorkflow,
  RUN_TIMEOUT,
  SEARCH_TIMEOUT,
  workflowPath,
  workflowRole,
  workflowYaml,
} from '../fixtures';

const callChild = (id: string) => `  - name: child
    type: workflow.execute
    with:
      workflow-id: ${id}
${authenticationStep}`;

const approval = `  - name: approval
    type: waitForApproval
    timeout: 2m
    with:
      message: Continue this execution?
`;

const pause = `  - name: pause
    type: wait
    with:
      duration: 15s
`;

// The editor fixture owns the worker's custom role. Use it as the owner and leave the ACL intact.
const withoutWorkflowsAccess = async (samlAuth: SamlAuth, check: () => Promise<void>) => {
  try {
    await samlAuth.setCustomRole({ cluster: [] });
    await check();
  } finally {
    await samlAuth.setCustomRole(workflowRole);
  }
};

apiTest.describe('Run as across execution boundaries', { tag: '@local-stateful-classic' }, () => {
  apiTest(
    'A4: owner access loss prevents admission until Workflows access returns',
    async ({ workflows, creator: runner, editor: owner, apiClient, samlAuth }) => {
      apiTest.setTimeout(RUN_TIMEOUT);
      const { id } = await workflows.create(
        {
          yaml: workflowYaml('owner'),
          access_control: privateAccess(runner, 'executor'),
        },
        owner
      );
      await withoutWorkflowsAccess(samlAuth, async () => {
        expect(await workflows.read(id, runner)).toMatchObject({
          run_as_error: 'access_denied',
          permissions: { execute: true },
        });
        const { headers } = runner;
        const start = await apiClient.post(`${workflowPath}/${id}/run`, {
          headers,
          body: { inputs: {} },
        });
        expect(start).toHaveStatusCode(403);
        expect(start.body.message).toContain('owner no longer has access');
        const history = await apiClient.get(`${workflowPath}/${id}/executions`, { headers });
        expect(history).toHaveStatusCode(200);
        expect(history.body.total).toBe(0);
      });
      const recovered = await workflows.wait(await workflows.start(id, runner));
      expect(recovered.stepExecutions).toMatchObject([{ output: { username: owner.username } }]);
    }
  );

  apiTest(
    'E2: approval stays pending while the owner lacks access and succeeds after restoration',
    async ({ workflows, creator: runner, editor: owner, apiClient, samlAuth }) => {
      apiTest.setTimeout(CONTINUATION_TIMEOUT);
      const { id } = await workflows.create(
        {
          yaml: workflowYaml('owner', 'manual', approval + authenticationStep),
          access_control: privateAccess(runner, 'executor'),
        },
        owner
      );
      const executionId = await workflows.start(id, runner);
      const waiting = await workflows.wait(executionId, 'waiting_for_input');
      const stepExecutionId = waiting.stepExecutions.find((step) => step.stepId === 'approval')?.id;
      expect(stepExecutionId).toBeDefined();
      const approve = () =>
        apiClient.post(`api/workflows/executions/${executionId}/resume`, {
          headers: runner.headers,
          body: { input: { approved: true }, stepExecutionId },
        });
      await withoutWorkflowsAccess(samlAuth, async () => {
        const blocked = await approve();
        expect(blocked).toHaveStatusCode(403);
        expect(blocked.body.message).toContain('owner no longer has access');
        const pending = await workflows.wait(executionId, 'waiting_for_input');
        expect(pending.stepExecutions.map((step) => step.stepId)).toStrictEqual(['approval']);
      });
      expect(await approve()).toHaveStatusCode(200);
      const completed = await workflows.wait(executionId);
      expect(completed.effectiveIdentity).toStrictEqual(waiting.effectiveIdentity);
      expect(completed.stepExecutions).toMatchObject([
        { stepId: 'approval', status: 'completed' },
        { stepId: 'authenticate', output: { username: owner.username } },
      ]);
    }
  );

  apiTest(
    'E2: a timed wait rechecks the owner on wake-up without an interactive approver',
    async ({ apiClient, workflows, creator: runner, editor: owner, samlAuth }) => {
      apiTest.setTimeout(CONTINUATION_TIMEOUT);
      const { id } = await workflows.create(
        {
          yaml: workflowYaml('owner', 'manual', pause + authenticationStep),
          access_control: privateAccess(runner, 'executor'),
        },
        owner
      );
      const executionId = await workflows.start(id, runner);
      await workflows.wait(executionId, 'waiting');
      await withoutWorkflowsAccess(samlAuth, async () => {
        expect((await readWorkflow(apiClient, id, runner)).run_as_error).toBe('access_denied');
        const failed = await workflows.wait(executionId, 'failed');
        expect(failed.error?.message).toContain('owner no longer has access');
        expect(failed.stepExecutions.map((step) => step.stepId)).not.toContain('authenticate');
      });
    }
  );

  for (const mode of ['initiator', 'owner'] as const) {
    apiTest(
      `D8: the parent owner starts a private ${mode} child owned by a third user`,
      async ({ workflows, creator, editor, admin, apiClient }) => {
        apiTest.setTimeout(MULTI_RUN_TIMEOUT);
        const child = await workflows.create(
          {
            yaml: workflowYaml(mode),
            access_control: privateAccess(creator, 'executor'),
          },
          admin
        );
        const parent = await workflows.create({
          yaml: workflowYaml('owner', 'manual', callChild(child.id)),
          access_control: privateAccess(editor, 'executor'),
        });
        const run = await workflows.wait(await workflows.start(parent.id, editor));
        expect(run).toMatchObject({
          executedBy: editor.uid,
          effectiveIdentity: { mode: 'owner', username: creator.username },
        });
        expect(
          run.stepExecutions.find((step) => step.stepId === 'authenticate')?.output
        ).toStrictEqual({
          username: creator.username,
        });
        // Each test creates its own private child, so exactly one invocation must be visible.
        const history = async () => {
          const result = await apiClient.get(`${workflowPath}/${child.id}/executions`, {
            headers: creator.headers,
          });
          expect(result).toHaveStatusCode(200);
          return result.body.results;
        };
        await expect.poll(history, { timeout: SEARCH_TIMEOUT }).toHaveLength(1);
        const [invocation] = await history();
        const childRun = await workflows.wait(invocation.id, 'completed', admin);
        const { username } = { owner: admin, initiator: creator }[mode];
        expect(childRun).toMatchObject({
          executedByUser: { username: creator.username },
          effectiveIdentity: { mode, username },
          stepExecutions: [{ output: { username } }],
        });
      }
    );

    apiTest(
      `a third user approves without replacing the ${mode} identity`,
      async ({ apiClient, workflows, creator, editor, admin }) => {
        apiTest.setTimeout(MULTI_RUN_TIMEOUT);
        const before = authenticationStep.replace('name: authenticate', 'name: before');
        const { id } = await workflows.create({
          yaml: workflowYaml(mode, 'manual', before + approval + authenticationStep),
          access_control: publicAccess,
        });
        const executionId = await workflows.start(id, editor);
        const waiting = await workflows.wait(executionId, 'waiting_for_input');
        const step = waiting.stepExecutions.find(({ stepId }) => stepId === 'approval');
        expect(step?.id).toBeDefined();
        const resume = await apiClient.post(`api/workflows/executions/${executionId}/resume`, {
          headers: admin.headers,
          body: { input: { approved: true }, stepExecutionId: step?.id },
        });
        expect(resume).toHaveStatusCode(200);
        const completed = await workflows.wait(executionId);
        const { username } = { owner: creator, initiator: editor }[mode];
        expect(completed).toMatchObject({
          executedBy: editor.uid,
          effectiveIdentity: { mode, username },
        });
        expect(completed.effectiveIdentity).toStrictEqual(waiting.effectiveIdentity);
        expect(completed.stepExecutions.find((s) => s.stepId === 'approval')?.output).toMatchObject(
          {
            response: { approved: true },
            respondedBy: admin.username,
          }
        );
        for (const name of ['before', 'authenticate']) {
          expect(
            completed.stepExecutions.find(({ stepId }) => stepId === name)?.output
          ).toStrictEqual({ username });
        }
      }
    );
  }

  apiTest(
    'an Initiator parent uses the caller when opening a private child',
    async ({ workflows, editor, creator, apiClient }) => {
      apiTest.setTimeout(RUN_TIMEOUT);
      const child = await workflows.create({
        yaml: workflowYaml('initiator'),
        access_control: { access_mode: 'private', entries: [] },
      });
      const parent = await workflows.create({
        yaml: workflowYaml('initiator', 'manual', callChild(child.id)),
        access_control: privateAccess(editor, 'executor'),
      });
      const run = await workflows.wait(await workflows.start(parent.id, editor), 'failed');
      expect(run.effectiveIdentity).toMatchObject({
        mode: 'initiator',
        username: editor.username,
      });
      expect(run.stepExecutions.find((step) => step.stepId === 'child')?.status).toBe('failed');
      const history = await apiClient.get(`${workflowPath}/${child.id}/executions`, {
        headers: creator.headers,
      });
      expect(history).toHaveStatusCode(200);
      expect(history.body.total).toBe(0);
    }
  );

  apiTest(
    'rechecks an executor grant when a queued Owner run reaches the front',
    async ({ workflows, creator, editor, apiClient }) => {
      apiTest.setTimeout(CONTINUATION_TIMEOUT);
      const yaml = workflowYaml('owner', 'manual', approval + authenticationStep).replace(
        'settings:',
        `settings:
  concurrency:
    key: scout-${randomUUID()}
    max: 1
    strategy: queue
    queue-size: 3`
      );
      const { id } = await workflows.create({
        yaml,
        access_control: privateAccess(editor, 'executor'),
      });
      const first = await workflows.start(id);
      const waiting = await workflows.wait(first, 'waiting_for_input');
      const second = await workflows.start(id, editor);
      await workflows.wait(second, 'queued');
      await workflows.update(id, {
        access_control: { access_mode: 'private', entries: [] },
      });
      const stepExecutionId = waiting.stepExecutions.find((step) => step.stepId === 'approval')?.id;
      expect(stepExecutionId).toBeDefined();
      const resume = await apiClient.post(`api/workflows/executions/${first}/resume`, {
        headers: creator.headers,
        body: { input: { approved: true }, stepExecutionId },
      });
      expect(resume).toHaveStatusCode(200);
      await workflows.wait(first);
      const stopped = await workflows.wait(second, 'failed');
      expect(stopped.executedBy).toBe(editor.uid);
      expect(stopped.stepExecutions.some((step) => step.stepId === 'authenticate')).toBe(false);
    }
  );

  apiTest(
    'restoring identical Owner YAML starts a new activation, not the paused run',
    async ({ apiClient, workflows, editor, creator }) => {
      apiTest.setTimeout(CONTINUATION_TIMEOUT);
      const yaml = workflowYaml('owner', 'manual', pause + authenticationStep);
      const { id } = await workflows.create({
        yaml,
        access_control: publicAccess,
      });
      const original = await workflows.start(id, editor);
      await workflows.wait(original, 'waiting');
      await workflows.update(id, {
        yaml: yaml.replace('run_as: owner', 'run_as: initiator'),
      });
      await workflows.update(id, { yaml, access_control: publicAccess });
      const restored = await readWorkflow(apiClient, id, editor);
      expect(restored.yaml).toBe(yaml);
      const stopped = await workflows.wait(original, 'failed');
      expect(stopped.error?.message).toContain('activation');
      expect(
        stopped.stepExecutions.some(
          (step) => step.stepId === 'authenticate' && step.status === 'completed'
        )
      ).toBe(false);
      const next = await workflows.wait(await workflows.start(id, editor));
      expect(
        next.stepExecutions.find((step) => step.stepId === 'authenticate')?.output
      ).toStrictEqual({
        username: creator.username,
      });
    }
  );
});
