/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import assert from 'node:assert/strict';
import { parentPort, threadId, workerData, type MessagePort } from 'node:worker_threads';
import { openPortSession, type RemoteWorkerSpec } from '@kbn/core-remote-common';

interface Step {
  run(scope: string, args: object, context: object): Promise<{ output?: object; error?: Error }>;
}

const {
  entry,
  port,
  type,
  scopes,
}: {
  entry: string;
  port: MessagePort;
  type: string;
  scopes: string[];
} = workerData;
const graph: {
  spec: RemoteWorkerSpec;
  implementations: Record<string, () => Promise<Record<string, new (rpc: object) => Step>>>;
} = await import(entry);
const matches = graph.spec.contributions.filter(({ stepType }) => stepType === type);
assert.equal(matches.length, 1, `Expected one contribution for ${type}`);
const [{ modulePath, exportName }] = matches;
const StepClass = (await graph.implementations[modulePath]())[exportName];
const step = new StepClass(openPortSession(port));
const started = performance.now();
await Promise.all(
  scopes.map(async (scope) => {
    const input = { case_id: `case-${scope}`, version: 'v1', title: `updated-${scope}` };
    const result = await step.run(
      scope,
      {},
      {
        handlerContext: {
          input,
          rawInput: input,
          config: {},
          stepId: type,
          stepType: type,
          abortSignal: new AbortController().signal,
          logger: { debug() {}, info() {}, warn() {}, error() {} },
          contextManager: {
            getFakeRequest: () => ({}),
            getContext: () => ({ execution: { id: scope }, workflow: { id: 'workflow' } }),
            renderInputTemplate: <T>(value: T) => value,
          },
        },
      }
    );
    assert(!result.error, result.error?.message);
    assert(result.output);
  })
);
parentPort?.postMessage({ threadId, type, exportName, elapsedMs: performance.now() - started });
port.close();
