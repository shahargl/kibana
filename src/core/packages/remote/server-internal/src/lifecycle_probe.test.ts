/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import type { Logger } from '@kbn/logging';
import { RemoteService } from './remote_service';
import {
  DemoCatalogToken,
  DemoRootToken,
  DemoStepKind,
  EchoToken,
} from './__fixtures__/demo_plugin/server/remote/tokens';

interface Probe {
  identify(): Promise<number>;
  waitForCancellation(scopeId: string): Promise<string>;
  stall(scopeId: string): Promise<number>;
}

const logger: Logger = {
  get: () => logger,
  log() {},
  trace() {},
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {},
  isLevelEnabled: () => false,
};

const createProbe = (ids: string[]) => {
  const bundleDirectory = mkdtempSync(join(tmpdir(), 'lifecycle_probe-'));
  const service = new RemoteService(logger, { bundleDirectory, maxOldGenerationSizeMb: 64 });
  const entered = Promise.withResolvers<AbortSignal>();
  const calls: string[] = [];
  service.discover([join(__dirname, '__fixtures__/demo_plugin')]);
  // Use the bundled worker boot contract, but load only a tiny RPC target.
  const entry = execFileSync(require.resolve('esbuild/bin/esbuild'), [
    join(__dirname, '__fixtures__/lifecycle_probe_worker.ts'),
    '--bundle',
    '--platform=node',
    '--format=esm',
  ]);
  for (const id of ids) {
    mkdirSync(join(bundleDirectory, id));
    writeFileSync(join(bundleDirectory, id, 'graph.mjs'), entry);
    service.register({
      id,
      root: DemoRootToken,
      contributions: [DemoStepKind],
      dependencies: [DemoCatalogToken],
    });
  }
  service.bind(EchoToken, (scopes) => {
    class Coordinator {
      async where(scopeId: string) {
        const signal = scopes.getAbortSignal(scopeId);
        calls.push(scopeId);
        entered.resolve(signal);
        await new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve(), { once: true })
        );
        return 'cancelled';
      }
    }
    return new Coordinator();
  });
  return {
    service,
    entered: entered.promise,
    calls,
    stop: async () => {
      try {
        await service.stop();
      } finally {
        rmSync(bundleDirectory, { recursive: true, force: true });
      }
    },
  };
};

jest.setTimeout(15_000);

it('only uses the lease signal for acquisition; closing the scope cancels work without retiring the worker', async () => {
  const { service, entered, stop } = createProbe(['demo']);
  try {
    await service.start('worker_thread');
    const controller = new AbortController();
    const lease = await service.lease<Probe>('demo', { signal: controller.signal });
    const original = await lease.stub.identify();
    const scopeId = lease.openScope({});
    const pending = lease.stub.waitForCancellation(scopeId);
    const signal = await entered;
    controller.abort();
    expect(signal.aborted).toBe(false);
    lease.closeScope(scopeId);
    expect(signal.aborted).toBe(true);
    await expect(pending).resolves.toBe('cancelled');
    await lease.release();
    expect(() => lease.stub.identify()).toThrow('Remote lease is released');
    const next = await service.lease<Probe>('demo');
    await expect(next.stub.identify()).resolves.toBe(original);
    await next.release();
  } finally {
    await stop();
  }
});

it('discards a stalled worker, skips a cancelled waiter and recovers without retiring a neighboring graph', async () => {
  const { service, entered, calls, stop } = createProbe(['demo', 'neighbor']);
  try {
    await service.start('worker_thread');
    const active = await service.lease<Probe>('demo', { runId: 'stalled' });
    const neighbor = await service.lease<Probe>('neighbor');
    const original = await active.stub.identify();
    const neighborId = await neighbor.stub.identify();
    expect(neighborId).not.toBe(original);
    const scopeId = active.openScope({});
    const settled = jest.fn();
    void active.stub.stall(scopeId).then(settled, settled);
    const signal = await entered;
    const controller = new AbortController();
    const cancelled = service.lease('demo', { signal: controller.signal });
    const granted = jest.fn();
    const queued = service.lease<Probe>('demo', { runId: 'queued' }).then((lease) => {
      granted();
      return lease;
    });
    controller.abort();
    await expect(cancelled).rejects.toThrow('Remote lease acquisition aborted');
    await expect(neighbor.stub.identify()).resolves.toBe(neighborId);
    expect(granted).not.toHaveBeenCalled();
    await active.release(true);
    expect(signal.aborted).toBe(true);
    const recovered = await queued;
    const replacement = await recovered.stub.identify();
    expect(replacement).not.toBe(original);
    await recovered.release();
    const next = await service.lease<Probe>('demo');
    await expect(next.stub.identify()).resolves.toBe(replacement);
    await next.release();
    await expect(neighbor.stub.identify()).resolves.toBe(neighborId);
    await neighbor.release();
    expect(settled).not.toHaveBeenCalled();
    expect(calls).toEqual([scopeId]);
  } finally {
    await stop();
  }
});
