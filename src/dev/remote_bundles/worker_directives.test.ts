/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { remoteTokenId, type RemoteModule } from '@kbn/core-remote-common';
import { loadExport } from '../../core/packages/remote/server-internal/src/build_executor';
import { readRemoteManifest } from './manifest';

const plugins = resolve(__dirname, '../../../x-pack/platform/plugins/shared');
const extension = '@kbn/workflows-extensions/server/step_registry/worker_step';
const step = `{ stepType: 'example.do_it', modulePath: require.resolve('./factory.ts'), exportName: 'create', flag: 'enabled' }`;

const fixture = (steps: string, helper = extension) => {
  const directory = mkdtempSync(join(tmpdir(), 'worker-registry-'));
  try {
    const file = join(directory, 'index.ts');
    writeFileSync(
      join(directory, 'factory.ts'),
      `throw new Error('unexpected import'); export const create = () => {}; export function adapt() {}`
    );
    writeFileSync(
      file,
      `
      import { defineWorkerSteps as declare } from '${helper}';
      const unused = declare(dynamic());
      if (false) declare(dynamic());
      function neverCalled() { return declare(dynamic()); }
      const active = declare({
        kind: 'workflows.step',
        adapter: { modulePath: require.resolve('./factory.ts'), exportName: 'adapt' },
        steps: [${steps}],
      });
      export const remoteModule = { contributions: [...active] };
    `
    );
    return readRemoteManifest(file).contributions;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

it('follows only the registered alias and ignores unused calls without executing code', () => {
  expect(fixture(step)).toEqual([
    expect.objectContaining({
      stepType: 'example.do_it',
      exportName: 'create',
      adapter: expect.objectContaining({ exportName: 'adapt', flag: 'enabled' }),
    }),
  ]);
});

it('rejects impostor helpers, dynamic entries, missing named exports and duplicate IDs', () => {
  expect(() => fixture(step, './other')).toThrow('Invalid static remote declaration');
  expect(() => fixture('dynamic()')).toThrow('Invalid static remote declaration');
  expect(() => fixture(step.replace("'create'", "'missing'"))).toThrow('Missing worker export');
  expect(() => fixture(`${step}, ${step}`)).toThrow('Duplicate worker step');
});

it('adapts a named export on demand in the unbundled executor', () => {
  const directory = mkdtempSync(join(tmpdir(), 'worker-load-'));
  try {
    const modulePath = join(directory, 'implementation.js');
    const adapterPath = join(directory, 'adapter.js');
    writeFileSync(modulePath, `exports.factory = () => 'handler';`);
    writeFileSync(
      adapterPath,
      `exports.adapt = (id, factory, flag) => class { run() { return [id, factory(), flag]; } };`
    );
    const loaded: string[] = [];
    const Worker = loadExport(modulePath, 'factory', loaded, {
      modulePath,
      stepType: 'example.do_it',
      exportName: 'factory',
      adapter: { modulePath: adapterPath, exportName: 'adapt', flag: 'enabled' },
    }) as new () => { run(): string[] };
    expect(new Worker().run()).toEqual(['example.do_it', 'handler', 'enabled']);
    expect(loaded).toEqual([modulePath, adapterPath]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it.each([
  { plugin: 'cases', count: 32 },
  { plugin: 'alerting_v2', count: 1 },
])('derives the same lazy $plugin bindings for dev and bundle', ({ plugin, count }) => {
  const manifest = join(plugins, plugin, 'server/remote/index.ts');
  const { contributions } = readRemoteManifest(manifest);
  const { remoteModule } = jest.requireActual<{ remoteModule: RemoteModule }>(manifest);
  expect(contributions.filter(({ adapter }) => adapter)).toHaveLength(count);
  expect(contributions).toEqual(
    remoteModule.contributions?.map(({ kind, needs, ...entry }) => ({
      ...entry,
      kind: remoteTokenId(kind),
      needs: (needs ?? []).map(remoteTokenId),
    }))
  );
  expect(contributions.some(({ modulePath }) => /generated|registry/.test(modulePath))).toBe(false);
});

it('keeps conditional workers discoverable and preserves plugin-owned dependencies', () => {
  const read = (plugin: string) =>
    readRemoteManifest(join(plugins, plugin, 'server/remote/index.ts')).contributions;
  expect(
    read('cases').find(({ stepType }) => stepType === 'cases.setExtendedFields')
  ).toMatchObject({
    adapter: { exportName: 'createCasesWorker', flag: 'templates' },
  });
  expect(read('alerting_v2')[0]).toMatchObject({
    stepType: 'alerting.create_alert',
    needs: ['alertingV2.alertEventStorage'],
    exportName: 'createAlertEventHandler',
    adapter: { exportName: 'createAlertWorker' },
  });
});
