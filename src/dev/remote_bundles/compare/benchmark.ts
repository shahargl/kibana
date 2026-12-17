/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';

const help = `node scripts/compare_remote_workflows.js --spaces default,other
  [--profiles local,handwritten,generated] [--rounds 3] [--timeout-ms 120000]
  [--require-evidence] [--fourth-step --profiles generated]
  [--cpu] [--dispatch task_manager|direct]
Use --profiles task_process for the separate bundled Task Manager control.
Set KBN_<PROFILE>_URL, KBN_<PROFILE>_AUTHORIZATION (or KBN_AUTHORIZATION)
and optionally KBN_<PROFILE>_TIMING_LOG for each profile (uppercase).
Writes workflows and Cases in two existing disposable spaces. See
src/dev/remote_bundles/compare/README.md for verification and cleanup limits.`;

class BenchmarkError extends Error {}

const positive = (value: string): number => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 3600000) throw new BenchmarkError('invalid number');
  return n;
};

const id = (value?: string): string => {
  if (typeof value !== 'string' || !/^[\w-]{1,256}$/.test(value)) {
    throw new BenchmarkError('invalid identifier');
  }
  return value;
};

const client = (profile: string, spaces: string[]) => {
  const prefix = `KBN_${profile.toUpperCase()}`;
  const url = new URL(process.env[`${prefix}_URL`] ?? '');
  const authorization = process.env[`${prefix}_AUTHORIZATION`] ?? process.env.KBN_AUTHORIZATION;
  const second = process.env[`${prefix}_SECOND_AUTHORIZATION`];
  const actors = process.env[`${prefix}_EXPECTED_ACTORS`]?.split(',');
  if (
    actors &&
    (actors.length !== 2 || actors.some((actor) => !actor) || (actors[0] !== actors[1] && !second))
  ) {
    throw new BenchmarkError('invalid actor configuration');
  }
  if (
    !authorization ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
  ) {
    throw new BenchmarkError('invalid connection');
  }
  const request = async <T>(
    space: string,
    path: string,
    method = 'GET',
    body?: object,
    timeout = 30000
  ): Promise<T> => {
    const response = await fetch(`${url.href.replace(/\/$/, '')}/s/${space}/api/${path}`, {
      method,
      headers: {
        authorization: space === spaces[1] && second ? second : authorization,
        'kbn-xsrf': 'benchmark',
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new BenchmarkError(`HTTP ${response.status}`);
    }
    if (method === 'DELETE') {
      await response.body?.cancel();
      return {} as T;
    }
    return response.json();
  };
  return { profile, request, actors, timingLog: process.env[`${prefix}_TIMING_LOG`] };
};

type Client = ReturnType<typeof client>;
type Fixture = 'baseline' | 'wait10' | 'cases' | 'cpu';
interface Sample {
  space: string;
  executionId?: string;
  submitMs?: number;
  completionMs?: number;
  caseRead?: boolean;
  auditVerified?: boolean;
  otherSpace404?: boolean;
  error?: string;
}

interface Execution {
  status: string;
  stepExecutions?: Array<{
    stepId: string;
    output?: { value?: string; case?: { id: string } } | Array<{ key: string }>;
  }>;
}

const yaml = (fixture: Fixture, marker: string, fourthStep: boolean) => {
  if (fixture === 'cpu') {
    const items = Array.from({ length: 1500 }, (_, i) => ({ key: `item-${i}` }));
    return `version: '1'
name: ${marker}
enabled: true
triggers:
  - type: manual
steps:
  - name: seed
    type: data.set
    with:
      items: ${JSON.stringify(items)}
${Array.from(
  { length: 4 },
  (_, index) => `  - name: map${index}
    type: data.map
    items: "\${{ steps.seed.output.items }}"
    with:
      fields:
        key: "{{ item.key | upcase }}"`
).join('\n')}
`;
  }
  const steps = {
    baseline: `  - name: baseline
    type: data.set
    with:
      value: ${marker}`,
    wait10: `  - name: pause
    type: wait
    with:
      duration: 2s
  - name: done
    type: data.set
    with:
      value: ${marker}`,
    cases: `  - name: create
    type: cases.createCase
    with:
      title: ${marker}-initial
      description: Scoped benchmark write
      owner: cases
  - name: rename
    type: ${fourthStep ? 'cases.markReviewed' : 'cases.setTitle'}
    with:
      case_id: "{{steps.create.output.case.id}}"
      title: ${marker}`,
  };
  return `version: '1'
name: ${marker}
enabled: true
triggers:
  - type: manual
steps:
${steps[fixture]}
`;
};

const failed = <T>(error: T) =>
  error instanceof BenchmarkError ? error.message : 'request or response failure';

interface Definition {
  space: string;
  path: string;
  marker: string;
}

const verifyCase = async (
  request: Client['request'],
  sample: Sample,
  marker: string,
  caseId: string,
  other: string,
  cleanup: Array<() => Promise<void>>,
  expectedActor?: string
) => {
  const { space } = sample;
  const casePath = `cases/${caseId}`;
  const persisted = await request<{ title: string; owner: string }>(space, casePath);
  if (persisted.title !== marker || persisted.owner !== 'cases') {
    throw new BenchmarkError('unexpected case');
  }
  sample.caseRead = true;
  const ids = encodeURIComponent(JSON.stringify([caseId]));
  cleanup.push(() => request(space, `cases?ids=${ids}`, 'DELETE'));
  if (expectedActor) {
    const { userActions } = await request<{
      userActions: Array<{
        type: string;
        created_by: { username: string | null };
        source?: { type: string; run_id?: string };
      }>;
    }>(space, `${casePath}/user_actions/_find`);
    const updates = userActions.filter(({ type }) => type === 'title');
    if (
      updates.length !== 1 ||
      updates[0].created_by.username !== expectedActor ||
      updates[0].source?.type !== 'workflow' ||
      updates[0].source.run_id !== sample.executionId
    ) {
      throw new BenchmarkError('case title audit mismatch');
    }
    sample.auditVerified = true;
  }
  try {
    await request(other, casePath);
  } catch (error) {
    if (!(error instanceof BenchmarkError && error.message === 'HTTP 404')) throw error;
    sample.otherSpace404 = true;
    return;
  }
  throw new BenchmarkError('case visible in other space');
};

const runBatch = async (
  { request, actors }: Client,
  spaces: string[],
  fixture: Fixture,
  round: number,
  timeout: number,
  fourthStep: boolean
) => {
  const cleanup: Array<() => Promise<void>> = [];
  const samples: Sample[] = [];
  const errors: string[] = [];
  let batchMs = 0;
  const readLatencyMs: number[] = [];
  let sampling = false;
  let sampler: Promise<void> | undefined;
  try {
    const definitions: Definition[] = [];
    for (const space of fixture === 'cases' ? spaces : spaces.slice(0, 1)) {
      const marker = `compare-${fixture}-${randomUUID()}`;
      const created = await request<{ id: string }>(space, 'workflows/workflow', 'POST', {
        yaml: yaml(fixture, marker, fourthStep),
      });
      const path = `workflows/workflow/${id(created.id)}`;
      cleanup.push(() => request(space, `${path}?force=true&acknowledgeAclLoss=true`, 'DELETE'));
      definitions.push({ space, path, marker });
    }
    const jobs =
      fixture === 'wait10' ? Array.from({ length: 10 }, () => definitions[0]) : definitions;
    if (fixture === 'cpu') {
      const { space, path } = definitions[0];
      sampling = true;
      sampler = (async () => {
        while (sampling) {
          const before = performance.now();
          await request(space, path, 'GET', undefined, 10000);
          readLatencyMs.push(performance.now() - before);
          await delay(150);
        }
      })().catch((error) => {
        errors.push(`concurrent read: ${failed(error)}`);
      });
    }
    const start = performance.now();
    await Promise.all(
      jobs.map(async ({ space, path, marker }) => {
        const sample: Sample = { space };
        samples.push(sample);
        const begin = performance.now();
        const remaining = () => Math.max(1, Math.ceil(timeout - (performance.now() - begin)));
        let terminal = false;
        try {
          const run = await request<{ workflowExecutionId: string }>(
            space,
            `${path}/run`,
            'POST',
            { inputs: {} },
            remaining()
          );
          sample.submitMs = performance.now() - begin;
          const executionId = id(run.workflowExecutionId);
          sample.executionId = executionId;
          const executionPath = `workflows/executions/${executionId}`;
          for (;;) {
            if (performance.now() - begin >= timeout) {
              throw new BenchmarkError(terminal ? 'missing step output' : 'timeout');
            }
            const execution = await request<Execution>(
              space,
              `${executionPath}?includeOutput=true`,
              'GET',
              undefined,
              remaining()
            ).catch((error) => {
              if (error instanceof BenchmarkError && error.message === 'HTTP 404') return;
              throw error;
            });
            if (execution?.status === 'completed') {
              terminal = true;
              sample.completionMs ??= performance.now() - begin;
              const step =
                fixture === 'cpu'
                  ? 'map3'
                  : fixture === 'cases'
                  ? 'create'
                  : fixture === 'wait10'
                  ? 'done'
                  : 'baseline';
              const output = execution.stepExecutions?.find(
                ({ stepId }) => stepId === step
              )?.output;
              if (Array.isArray(output)) {
                if (
                  fixture !== 'cpu' ||
                  output.length !== 1500 ||
                  output.some(({ key }, i) => key !== `ITEM-${i}`)
                ) {
                  throw new BenchmarkError('unexpected map output');
                }
                return;
              }
              if (output && fixture !== 'cases') {
                if (output.value !== marker) throw new BenchmarkError('unexpected output');
                return;
              }
              if (output?.case && fixture === 'cases') {
                const other = space === spaces[0] ? spaces[1] : spaces[0];
                const title = fourthStep ? `[reviewed] ${marker}` : marker;
                await verifyCase(
                  request,
                  sample,
                  title,
                  id(output.case.id),
                  other,
                  cleanup,
                  actors?.[spaces.indexOf(space)]
                );
                return;
              }
            } else if (
              execution &&
              ['failed', 'cancelled', 'timed_out', 'skipped'].includes(execution.status)
            ) {
              terminal = true;
              throw new BenchmarkError(execution.status);
            }
            await delay(Math.min(250, remaining()));
          }
        } catch (error) {
          sample.error = failed(error);
          if (sample.executionId && !terminal) {
            await request(space, `workflows/executions/${sample.executionId}/cancel`, 'POST').catch(
              () => errors.push('cancel failed')
            );
          }
        }
      })
    );
    batchMs = performance.now() - start;
    const ids = samples.map((sample) => sample.executionId).filter(Boolean);
    if (new Set(ids).size !== ids.length) errors.push('duplicate execution id');
  } catch (error) {
    errors.push(`setup: ${failed(error)}`);
  } finally {
    sampling = false;
    await sampler;
    for (const remove of cleanup.reverse()) {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          await remove();
          break;
        } catch (error) {
          if (failed(error) !== 'HTTP 409' || attempt === 2) {
            errors.push(`cleanup failed: ${failed(error)}`);
            break;
          }
          await delay(500 * (attempt + 1));
        }
      }
    }
  }
  return { fixture, round, batchMs, errors, samples, readLatencyMs };
};

interface Timing {
  event: string;
  executionId: string;
  stepType?: string;
  dispatch?: string;
  pid: number;
  threadId: number;
  at: number;
}

const evidence = (events: Timing[]) => {
  const elapsed = (start: string, end: string) => {
    const from = events.find(({ event }) => event === start);
    const to = events.find(({ event }) => event === end);
    if (from && to && to.at >= from.at) return to.at - from.at;
  };
  const scheduled = events.find(({ event }) => event === 'task_scheduling');
  const claim = events.find(({ event }) => event === 'claimed');
  const step = events.find(({ event }) => event === 'step_start');
  const dispatch = scheduled?.dispatch;
  const location = (item?: Timing) =>
    item && Number.isInteger(item.pid) && Number.isInteger(item.threadId)
      ? { pid: item.pid, threadId: item.threadId }
      : undefined;
  const coordinator = location(claim);
  const engine = location(step);
  const placement =
    !coordinator || !engine
      ? 'unknown'
      : coordinator.pid !== engine.pid
      ? 'different_process'
      : coordinator.threadId !== engine.threadId
      ? 'different_thread'
      : 'same_thread';
  return {
    dispatch: dispatch === 'direct' || dispatch === 'task_manager' ? dispatch : 'unknown',
    coordinator,
    engine,
    placement,
    titleHandler: location(
      events.find(
        ({ event, stepType }) =>
          event === 'cases_native_handler' &&
          (stepType === 'cases.setTitle' || stepType === 'cases.markReviewed')
      )
    ),
    remoteReceiptObserved: events.some(({ event }) => event === 'received'),
    scheduleToClaimMs: scheduled && claim ? claim.at - scheduled.at : undefined,
    leaseQueueMs: elapsed('lease_requested', 'lease_acquired'),
    leaseHeldMs: elapsed('lease_acquired', 'lease_released'),
    workerToReleaseMs: elapsed('received', 'lease_released'),
    claimToStepMs: claim && step ? step.at - claim.at : undefined,
  };
};

const compare = async (
  stack: Client,
  spaces: string[],
  rounds: number,
  timeout: number,
  fourthStep: boolean,
  cpu: boolean
) => {
  const batches = [];
  const fixtures: Fixture[] = fourthStep ? ['cases'] : ['baseline', 'wait10', 'cases'];
  if (cpu) fixtures.push('cpu');
  for (let round = 1; round <= rounds; round++) {
    for (const fixture of fixtures) {
      batches.push(await runBatch(stack, spaces, fixture, round, timeout, fourthStep));
    }
  }
  const events = new Map<string, Timing[]>();
  for (const sample of batches.flatMap((batch) => batch.samples)) {
    if (sample.executionId) events.set(sample.executionId, []);
  }
  let timingLogError = false;
  if (stack.timingLog) {
    try {
      const lines = createInterface({ input: createReadStream(stack.timingLog) });
      for await (const line of lines) {
        if (!line.trim()) continue;
        const event: Timing = JSON.parse(line);
        events.get(event.executionId)?.push(event);
      }
    } catch {
      timingLogError = true;
    }
  }
  const results = batches.map((batch) => ({
    ...batch,
    samples: batch.samples.map((sample) => ({
      ...sample,
      evidence: evidence(events.get(sample.executionId ?? '') ?? []),
    })),
  }));
  const summary = fixtures.map((fixture) => {
    const subset = results.filter((batch) => batch.fixture === fixture);
    const samples = subset.flatMap((batch) => batch.samples);
    const times = samples
      .flatMap(({ error, completionMs }) =>
        !error && completionMs !== undefined ? [completionMs] : []
      )
      .sort((a, b) => a - b);
    const percentile = (p: number) => times[Math.ceil(times.length * p) - 1] ?? null;
    const distribution = (values: Array<number | undefined>) => {
      const sorted = values
        .filter((value): value is number => value !== undefined)
        .sort((a, b) => a - b);
      if (!sorted.length) return;
      return {
        count: sorted.length,
        p50: sorted[Math.ceil(sorted.length * 0.5) - 1],
        p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
      };
    };
    return {
      fixture,
      expected: rounds * (fixture === 'wait10' ? 10 : fixture === 'cases' ? 2 : 1),
      verified: times.length,
      p50Ms: percentile(0.5),
      p95Ms: percentile(0.95),
      batchMs: subset.map((batch) => batch.batchMs),
      leaseQueueMs: distribution(samples.map(({ evidence: proof }) => proof.leaseQueueMs)),
      leaseHeldMs: distribution(samples.map(({ evidence: proof }) => proof.leaseHeldMs)),
      readMs: distribution(subset.flatMap(({ readLatencyMs }) => readLatencyMs)),
    };
  });
  return { profile: stack.profile, timingLogError, summary, batches: results };
};

/** Runs the same public API workload sequentially on each configured stack. */
export const main = async (): Promise<void> => {
  const { values } = parseArgs({
    options: {
      help: { type: 'boolean' },
      profiles: { type: 'string', default: 'local,handwritten,generated' },
      spaces: { type: 'string' },
      rounds: { type: 'string', default: '3' },
      'timeout-ms': { type: 'string', default: '120000' },
      'require-evidence': { type: 'boolean' },
      'fourth-step': { type: 'boolean', default: false },
      cpu: { type: 'boolean', default: false },
      dispatch: { type: 'string' },
    },
  });
  if (values.help) {
    process.stdout.write(`${help}\n`);
    return;
  }
  const spaces = values.spaces?.split(',').map(id) ?? [];
  const profiles = values.profiles.split(',');
  if (
    (values['fourth-step'] && (values.profiles !== 'generated' || values.cpu)) ||
    (values.dispatch !== undefined && !['direct', 'task_manager'].includes(values.dispatch)) ||
    spaces.length !== 2 ||
    spaces[0] === spaces[1] ||
    profiles.some(
      (name) => !['local', 'handwritten', 'generated', 'task_process'].includes(name)
    ) ||
    new Set(profiles).size !== profiles.length
  )
    throw new BenchmarkError('invalid options');
  const rounds = positive(values.rounds);
  const timeout = positive(values['timeout-ms']);
  const comparisons = [];
  for (const stack of profiles.map((profile) => client(profile, spaces))) {
    const result = await compare(stack, spaces, rounds, timeout, values['fourth-step'], values.cpu);
    comparisons.push(result);
    if (result.timingLogError) process.exitCode = 1;
    for (const batch of result.batches) {
      if (
        batch.errors.length ||
        batch.samples.some(
          ({ error, evidence: proof }) =>
            error ||
            (values.dispatch !== undefined && proof.dispatch !== values.dispatch) ||
            (values['fourth-step'] &&
              values['require-evidence'] &&
              (!proof.titleHandler ||
                !proof.coordinator ||
                (proof.titleHandler.pid === proof.coordinator.pid &&
                  proof.titleHandler.threadId === proof.coordinator.threadId))) ||
            (values['require-evidence'] &&
              (proof.placement === 'unknown' || proof.dispatch === 'unknown'))
        )
      )
        process.exitCode = 1;
    }
  }
  process.stdout.write(
    `${JSON.stringify(
      { rounds, timeout, spaces, fourthStep: values['fourth-step'], comparisons },
      null,
      2
    )}\n`
  );
};
