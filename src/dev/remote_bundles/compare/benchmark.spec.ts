/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const exercise = async (leak: boolean, fourthStep = false, wrongActor = false) => {
  const directory = mkdtempSync(join(tmpdir(), 'workflow-compare-'));
  const log = join(directory, 'timing.jsonl');
  const sentinel = randomUUID();
  const workflows = new Map<string, string>();
  const runs = new Map<string, string>();
  const cases = new Map<string, { space: string; title: string }>();
  const pending: Array<() => void> = [];
  let retryCleanup = fourthStep;
  const send = (res: ServerResponse, data: object, status = 200) =>
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data));
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '', 'http://localhost');
    const [, , space, , group, action, resource, operation] = url.pathname.split('/');
    assert.equal(
      req.headers.authorization,
      fourthStep && space === 'b' ? `${sentinel}-b` : sentinel
    );
    let body = '';
    for await (const chunk of req) body += chunk;
    if (group === 'cases') {
      if (req.method === 'DELETE') {
        const [caseId] = JSON.parse(url.searchParams.get('ids') ?? '[]');
        assert.equal(cases.get(caseId)?.space, space);
        cases.delete(caseId);
        return send(res, {});
      }
      const found = cases.get(action);
      if (!found || (!leak && space !== found.space)) return send(res, { sentinel }, 404);
      if (resource === 'user_actions') {
        return send(res, {
          userActions: [
            {
              type: 'title',
              created_by: { username: wrongActor ? 'unexpected' : space },
              source: { type: 'workflow', run_id: action },
            },
          ],
        });
      }
      return send(res, { title: found.title, owner: 'cases', sentinel });
    }
    assert.equal(group, 'workflows');
    if (req.method === 'DELETE') {
      assert.equal(url.searchParams.get('force'), 'true');
      if (retryCleanup) {
        retryCleanup = false;
        return send(res, {}, 409);
      }
      assert.ok(workflows.delete(resource));
      return send(res, {});
    }
    if (operation === 'run') {
      assert.deepEqual(JSON.parse(body), { inputs: {} });
      assert.equal(url.search, '');
      const yaml = workflows.get(resource);
      assert.ok(yaml);
      const executionId = randomUUID();
      runs.set(executionId, yaml);
      const reply = () => send(res, { workflowExecutionId: executionId });
      if (yaml.includes('type: wait')) {
        // No response until all ten submissions are outstanding.
        pending.push(reply);
        if (pending.length === 10) pending.splice(0).forEach((respond) => respond());
        return;
      }
      return reply();
    }
    if (action === 'workflow') {
      if (req.method === 'GET') return send(res, { id: resource });
      const workflowId = randomUUID();
      workflows.set(workflowId, JSON.parse(body).yaml);
      return send(res, { id: workflowId });
    }
    assert.equal(action, 'executions');
    assert.equal(url.searchParams.get('includeOutput'), 'true');
    const yaml = runs.get(resource);
    assert.ok(yaml);
    const marker = /^name: (.*)$/m.exec(yaml)?.[1];
    assert.ok(marker);
    for (const [at, event] of [
      'task_scheduling',
      'claimed',
      'lease_requested',
      'lease_acquired',
      'step_start',
      'lease_released',
    ].entries()) {
      const pid = event === 'step_start' ? 200 : 100;
      const timing = {
        event,
        pid,
        threadId: 0,
        at,
        executionId: resource,
        dispatch: 'direct',
        sentinel,
      };
      appendFileSync(log, `${JSON.stringify(timing)}\n`);
    }
    if (yaml.includes('type: data.map')) {
      const output = Array.from({ length: 1500 }, (_, i) => ({ key: `ITEM-${i}` }));
      return send(res, { status: 'completed', stepExecutions: [{ stepId: 'map3', output }] });
    }
    const stepId = yaml.includes('cases.createCase')
      ? 'create'
      : yaml.includes('type: wait')
      ? 'done'
      : 'baseline';
    if (stepId === 'create') {
      assert.ok(yaml.includes(`title: ${marker}-initial`));
      const stepType = fourthStep ? 'cases.markReviewed' : 'cases.setTitle';
      assert.ok(yaml.includes(`type: ${stepType}`));
      assert.ok(yaml.includes('case_id: "{{steps.create.output.case.id}}"'));
      assert.ok(yaml.endsWith(`title: ${marker}\n`));
      cases.set(resource, { space, title: fourthStep ? `[reviewed] ${marker}` : marker });
      const handler = {
        event: 'cases_native_handler',
        executionId: resource,
        stepType,
        pid: 200,
        threadId: 1,
      };
      appendFileSync(log, `${JSON.stringify(handler)}\n`);
    }
    const output = stepId === 'create' ? { case: { id: resource } } : { value: marker };
    return send(res, { status: 'completed', stepExecutions: [{ stepId, output }], sentinel });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}`;
    const args = [
      'scripts/compare_remote_workflows.js',
      '--spaces',
      'a,b',
      '--rounds',
      '1',
      '--timeout-ms',
      '3000',
      '--require-evidence',
      ...(fourthStep ? ['--profiles', 'generated', '--fourth-step'] : ['--cpu']),
    ];
    const env = {
      KBN_AUTHORIZATION: sentinel,
      KBN_LOCAL_URL: base,
      KBN_HANDWRITTEN_URL: base,
      KBN_GENERATED_URL: base,
      KBN_GENERATED_SECOND_AUTHORIZATION: fourthStep ? `${sentinel}-b` : undefined,
      KBN_GENERATED_EXPECTED_ACTORS: fourthStep ? 'a,b' : undefined,
      KBN_LOCAL_TIMING_LOG: log,
      KBN_HANDWRITTEN_TIMING_LOG: log,
      KBN_GENERATED_TIMING_LOG: leak ? undefined : log,
    };
    const result = await new Promise<{ code: number; stdout: string; stderr: string }>(
      (resolve) => {
        execFile(process.execPath, args, { env, timeout: 15000 }, (error, stdout, stderr) =>
          resolve({ code: error ? Number(error.code) : 0, stdout, stderr })
        );
      }
    );
    assert.ok(!`${result.stdout}${result.stderr}`.includes(sentinel));
    assert.equal(result.code, leak || wrongActor ? 1 : 0, result.stderr);
    assert.equal(workflows.size, 0);
    assert.equal(cases.size, 0);
    assert.equal(runs.size, fourthStep ? 2 : 42);
    return JSON.parse(result.stdout).comparisons;
  } finally {
    server.close();
    rmSync(directory, { recursive: true, force: true });
  }
};

test('submits ten waits concurrently and reports measured placement, not profile labels', async () => {
  const comparisons = await exercise(false);
  assert.equal(comparisons.length, 3);
  for (const { summary, batches } of comparisons) {
    assert.equal(summary[0].verified, 1);
    assert.equal(summary[1].verified, 10);
    assert.equal(summary[2].verified, 2);
    assert.equal(summary[3].verified, 1);
    assert.ok(batches[3].readLatencyMs.length);
    assert.equal(batches[1].samples[0].evidence.leaseQueueMs, 1);
    assert.equal(batches[1].samples[0].evidence.leaseHeldMs, 2);
    assert.equal(batches[0].samples[0].evidence.placement, 'different_process');
    assert.equal(batches[0].samples[0].evidence.dispatch, 'direct');
    for (const sample of batches[2].samples) {
      assert.equal(sample.caseRead, true);
      assert.equal(sample.otherSpace404, true);
    }
  }
});

test('checks the fourth step result and worker placement in both spaces', async () => {
  const [result] = await exercise(false, true);
  assert.equal(result.summary[0].verified, 2);
  for (const sample of result.batches[0].samples) {
    assert.deepEqual(sample.evidence.titleHandler, { pid: 200, threadId: 1 });
    assert.equal(sample.auditVerified, true);
  }
});

test('rejects correctly persisted writes with incorrect attribution', async () => {
  const [result] = await exercise(false, true, true);
  assert.equal(result.summary[0].verified, 0);
  assert.equal(result.batches[0].samples[0].error, 'case title audit mismatch');
});

test('rejects cross-space reads and preserves missing evidence as unknown', async () => {
  const comparisons = await exercise(true);
  assert.equal(comparisons[2].batches[1].samples[0].evidence.placement, 'unknown');
  assert.equal(comparisons[2].summary[2].verified, 0);
  assert.equal(comparisons[2].batches[2].samples[0].error, 'case visible in other space');
});
