/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MessageChannel, Worker } from 'node:worker_threads';
import { build } from 'esbuild';
import { expose, openPortSession } from '@kbn/core-remote-common';
import { createCaseResponseFixture } from '@kbn/cases-plugin/common/fixtures/create_case';

// Resolve the coordinator from the checkout being measured, not the probe's checkout.
const load = createRequire(resolve('package.json'));
const { CasesClientOperations } = load(
  './x-pack/platform/plugins/shared/cases/server/remote/client_operations'
);

const main = async () => {
  const [directory = '.scratch/directives/generated', type = 'cases.setTitle'] =
    process.argv.slice(2);
  const entry = pathToFileURL(resolve(directory, 'graph.mjs')).href;
  const outfile = resolve(directory, 'directive_write_worker.mjs');
  await build({
    entryPoints: [resolve(__dirname, '__fixtures__/directive_write_worker.ts')],
    absWorkingDir: resolve(__dirname, '../../..'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
  });
  const scopes = ['alpha', 'beta'];
  const requests = new Map(scopes.map((id) => [id, { user: `user-${id}`, space: `space-${id}` }]));
  const writes: string[] = [];
  const signal = new AbortController().signal;
  const operations = new CasesClientOperations(
    {
      get: (id: string) => requests.get(id),
      getAbortSignal: () => signal,
      getRunState: (id: string) => ({
        workflowId: 'workflow',
        workflowName: 'Workflow',
        workflowRunId: id,
        spaceId: requests.get(id)?.space,
      }),
    },
    async (request: object, { actionSource }: { actionSource: { run_id: string } }) => {
      const id = actionSource.run_id;
      assert(scopes.includes(id));
      assert.equal(request, requests.get(id));
      return {
        cases: {
          bulkUpdate: async ({ cases }: { cases: Array<{ id: string; title: string }> }) => {
            assert.equal(cases.length, 1);
            const [patch] = cases;
            assert.equal(patch.id, `case-${id}`);
            const prefix = type === 'cases.markReviewed' ? '[reviewed] ' : '';
            assert.equal(patch.title, `${prefix}updated-${id}`);
            writes.push(id);
            return [
              {
                ...createCaseResponseFixture,
                ...patch,
                comments: [],
                assignees: [],
                category: null,
                customFields: [],
                owner: 'cases',
              },
            ];
          },
        },
      };
    },
    true,
    () => false
  );
  const { port1, port2 } = new MessageChannel();
  const session = openPortSession(port1, expose(operations));
  const worker = new Worker(outfile, {
    execArgv: [],
    workerData: { entry, type, scopes, port: port2 },
    transferList: [port2],
  });
  try {
    const [result] = await once(worker, 'message', { signal: AbortSignal.timeout(30_000) });
    assert(result.threadId > 0);
    assert.deepEqual(writes.sort(), scopes);
    process.stdout.write(`${JSON.stringify({ ...result, fixtureWrites: writes })}\n`);
  } finally {
    session[Symbol.dispose]();
    port1.close();
    await worker.terminate();
  }
};

main().catch((error: Error) => {
  process.stderr.write(`${error.stack ?? error.message}\n`);
  process.exitCode = 1;
});
