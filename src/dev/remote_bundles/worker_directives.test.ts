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
import { loadExport } from '@kbn/core-remote-server-internal/src/build_executor';
import { formatBoundaryViolations } from './build';
import { readRemoteManifest } from './manifest';

const plugins = resolve(__dirname, '../../../x-pack/platform/plugins/shared');
const extension = '@kbn/workflows-extensions/server/step_registry/worker_step';
const legacyStep = `{ stepType: 'example.do_it', modulePath: require.resolve('./factory.ts'), exportName: 'create', flag: 'enabled' }`;

const fixture = (steps: string, helper = extension, extraImports = '') => {
  const directory = mkdtempSync(join(tmpdir(), 'worker-registry-'));
  try {
    const file = join(directory, 'index.ts');
    writeFileSync(
      join(directory, 'common.ts'),
      `export const StepId = 'example.inferred'; export const commonDef = { id: StepId };`
    );
    writeFileSync(
      join(directory, 'factory.ts'),
      `throw new Error('unexpected import');
       import { commonDef } from './common';
       export const create = () => createServerStepDefinition({ ...commonDef });
       export const overridden = () => createServerStepDefinition({ ...commonDef, id: 'example.override' });
       export function adapt() {}`
    );
    writeFileSync(
      file,
      `
      import { defineWorkerSteps as declare } from '${helper}';
      ${extraImports}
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
  expect(fixture(legacyStep)).toEqual([
    expect.objectContaining({
      stepType: 'example.do_it',
      exportName: 'create',
      adapter: expect.objectContaining({ exportName: 'adapt', flag: 'enabled' }),
    }),
  ]);
});

it('resolves typed ES imports and statically infers stepType without executing plugin code', () => {
  const entries = fixture(
    `create, { factory: overridden, flag: 'beta', options: ['templates'], localRegistration: 'deferred' }`,
    extension,
    `import { adapt, create, overridden } from './factory';`
  );
  expect(entries).toEqual([
    expect.objectContaining({
      stepType: 'example.inferred',
      exportName: 'create',
      adapter: expect.objectContaining({ exportName: 'adapt' }),
    }),
    expect.objectContaining({
      stepType: 'example.override',
      exportName: 'overridden',
      adapter: expect.objectContaining({
        exportName: 'adapt',
        flag: 'beta',
        options: ['templates'],
      }),
    }),
  ]);
});

it('rejects impostor helpers, dynamic entries, missing named exports and duplicate IDs', () => {
  expect(() => fixture(legacyStep, './other')).toThrow('Invalid static remote declaration');
  expect(() => fixture('dynamic()')).toThrow('Invalid static remote declaration');
  expect(() => fixture(legacyStep.replace("'create'", "'missing'"))).toThrow(
    'Missing worker export'
  );
  expect(() => fixture(`${legacyStep}, ${legacyStep}`)).toThrow('Duplicate worker step');
});

it('adapts a named export on demand in the unbundled executor including options', () => {
  const directory = mkdtempSync(join(tmpdir(), 'worker-load-'));
  try {
    const modulePath = join(directory, 'implementation.js');
    const adapterPath = join(directory, 'adapter.js');
    writeFileSync(modulePath, `exports.factory = () => 'handler';`);
    writeFileSync(
      adapterPath,
      `exports.adapt = (id, factory, flag, options) => class { run() { return [id, factory(), flag, options]; } };`
    );
    const loaded: string[] = [];
    const Worker = loadExport(modulePath, 'factory', loaded, {
      modulePath,
      stepType: 'example.do_it',
      exportName: 'factory',
      adapter: {
        modulePath: adapterPath,
        exportName: 'adapt',
        flag: 'enabled',
        options: ['templates'],
      },
    }) as new () => { run(): unknown[] };
    expect(new Worker().run()).toEqual(['example.do_it', 'handler', 'enabled', ['templates']]);
    expect(loaded).toEqual([modulePath, adapterPath]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it.each([
  { plugin: 'cases', count: 34 },
  { plugin: 'alerting_v2', count: 1 },
])(
  'derives the same lazy $plugin bindings for dev and bundle with zero custom wrappers',
  ({ plugin, count }) => {
    const manifest = join(plugins, plugin, 'server/remote/index.ts');
    const { contributions } = readRemoteManifest(manifest);
    const { remoteModule } = jest.requireActual<{ remoteModule: RemoteModule }>(manifest);
    expect(contributions.filter(({ adapter }) => adapter)).toHaveLength(count);
    expect(contributions).toHaveLength(count);
    expect(contributions).toEqual(
      remoteModule.contributions?.map(({ kind, needs, ...entry }) => ({
        ...entry,
        kind: remoteTokenId(kind),
        needs: (needs ?? []).map(remoteTokenId),
      }))
    );
    expect(contributions.some(({ modulePath }) => /generated|registry/.test(modulePath))).toBe(
      false
    );
  }
);

it('keeps conditional, option-driven, and deferred steps discoverable via shared adapters', () => {
  const read = (plugin: string) =>
    readRemoteManifest(join(plugins, plugin, 'server/remote/index.ts')).contributions;
  const cases = read('cases');
  expect(cases.find(({ stepType }) => stepType === 'cases.setExtendedFields')).toMatchObject({
    adapter: { exportName: 'createCasesWorker', flag: 'templates' },
  });
  expect(cases.find(({ stepType }) => stepType === 'cases.createCaseFromTemplate')).toMatchObject({
    adapter: { exportName: 'createCasesWorker', options: ['templates'] },
  });
  expect(cases.find(({ stepType }) => stepType === 'cases.addAttachments')).toMatchObject({
    adapter: { exportName: 'createCasesWorker', flag: 'attachments' },
  });
  expect(read('alerting_v2')[0]).toMatchObject({
    stepType: 'alerting.create_alert',
    needs: ['alertingV2.alertEventStorage'],
    exportName: 'createAlertEventHandler',
    adapter: { exportName: 'createAlertWorker' },
  });
});

it('formats actionable build-time worker boundary violations with the exact step import chain', () => {
  const stepFile = 'x-pack/cases/steps/set_title.ts';
  const helperFile = 'x-pack/cases/steps/helper.ts';
  const forbiddenFile = 'src/core/packages/saved-objects/server-internal/index.ts';
  const message = formatBoundaryViolations(
    {
      inputs: {
        [stepFile]: { bytes: 10, imports: [{ path: helperFile, kind: 'import-statement' }] },
        [helperFile]: { bytes: 10, imports: [{ path: forbiddenFile, kind: 'import-statement' }] },
        [forbiddenFile]: { bytes: 10, imports: [] },
      },
      outputs: {},
    },
    [{ stepType: 'cases.setTitle', modulePath: stepFile }],
    [forbiddenFile],
    new Set(),
    (path) => path
  );
  expect(message).toContain('cases.setTitle:');
  expect(message).toContain(`${stepFile}\n    -> ${helperFile}\n    -> ${forbiddenFile}`);
  expect(message).toContain('coordinator-only core server internal service');
  expect(message).toContain("'use coordinator'");
});
