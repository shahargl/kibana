/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { MessageChannel } from 'node:worker_threads';
import { build } from 'esbuild';
import {
  bindCoordinatorFunctions,
  coordinatorFromSource,
  coordinatorProvider,
  expose,
  openPortSession,
  runWithCoordinatorScope,
} from '@kbn/core-remote-common';
import {
  compileCoordinator,
  hasCoordinatorDirective,
  transformCoordinatorForWorker,
  validateCoordinators,
} from './coordinator_directives';

const operation = 'lookup: (client, uid) => client.getProfile(uid)';
const source = `'use coordinator'; import 'never-load'; export const profiles = { ${operation} } satisfies Operations;`;
const descriptor = `export const bindings = { profiles: { lookup: 'resolveUser' } } as const;`;

it('derives deterministic wire names directly from a use coordinator module without a bindings map', () => {
  expect(compileCoordinator(source)).toEqual(new Map([['profiles__lookup', 'profiles.lookup']]));
});

it('still validates an optional explicit wire-name map when supplied', () => {
  expect(compileCoordinator(source, descriptor)).toEqual(
    new Map([['resolveUser', 'profiles.lookup']])
  );
});

it('supports standalone top-level exported async functions in use coordinator modules', () => {
  const fnSource = `
    'use coordinator';
    import { secretDb } from './coordinator_only_db';
    export async function updateProfile(client, uid, name) {
      return secretDb.write(client, uid, name);
    }
    export const deleteProfile = async (client, uid) => secretDb.remove(client, uid);
  `;
  expect(hasCoordinatorDirective(fnSource)).toBe(true);
  expect(compileCoordinator(fnSource)).toEqual(
    new Map([
      ['updateProfile', 'updateProfile'],
      ['deleteProfile', 'deleteProfile'],
    ])
  );
  const transformed = transformCoordinatorForWorker(fnSource);
  expect(transformed).not.toContain('coordinator_only_db');
  expect(transformed).not.toContain('secretDb');
  expect(transformed).toContain('invokeCoordinatorFunction("updateProfile", args)');
  expect(transformed).toContain('invokeCoordinatorFunction("deleteProfile", args)');
});

it.each([
  `export const profiles = { ${operation} };`,
  `'use coordinator'; export const profiles = { ...others };`,
  `'use coordinator'; export const profiles = { ${operation}, ${operation} };`,
  `'use coordinator'; export const profiles = { [key]: () => null };`,
  `'use coordinator'; export * from './other';`,
])('rejects unsupported coordinator source: %s', (text) => {
  expect(() => compileCoordinator(text)).toThrow();
});

it.each(['...others', 'lookup: dynamic', "lookup: 'then'", "other: 'resolveUser'"])(
  'rejects invalid explicit bindings: %s',
  (binding) => {
    expect(() =>
      compileCoordinator(source, `export const bindings = { profiles: { ${binding} } };`)
    ).toThrow();
  }
);

it('rejects duplicate explicit RPC names across groups', () => {
  expect(() =>
    compileCoordinator(
      `${source} export const admins = { ${operation} };`,
      `export const bindings = { profiles: { lookup: 'get' }, admins: { lookup: 'get' } };`
    )
  ).toThrow('duplicate RPC');
});

it('validates the Cases provider directly from client_operations_source.ts with no separate bindings file', () => {
  const directory = resolve(
    __dirname,
    '../../../x-pack/platform/plugins/shared/cases/server/remote'
  );
  validateCoordinators([resolve(directory, 'index.ts')]);
  const text = readFileSync(resolve(directory, 'client_operations_source.ts'), 'utf8');
  const names = compileCoordinator(text);
  expect(names.get('cases__getTags')).toBe('cases.getTags');
  expect(names.get('cases__bulkUpdate')).toBe('cases.bulkUpdate');
  expect(names.get('attachments__add')).toBe('attachments.add');

  const workerStub = transformCoordinatorForWorker(text);
  expect(workerStub).not.toContain('../client');
  expect(workerStub).not.toContain('=>');
  expect(workerStub).toContain('"bulkUpdate": "cases__bulkUpdate"');
});

it('compiles a standalone use coordinator module in esbuild and invokes it directly over RPC', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'coord-fn-'));
  try {
    writeFileSync(
      join(dir, 'secret_db.ts'),
      `throw new Error('coordinator-only module must never enter worker bundle');`
    );
    writeFileSync(
      join(dir, 'actions.ts'),
      `
      'use coordinator';
      import './secret_db';
      export async function renameItem(client: { rename: (id: string, title: string) => Promise<string> }, id: string, title: string) {
        return client.rename(id, title);
      }
      `
    );
    writeFileSync(
      join(dir, 'worker_step.ts'),
      `
      import { renameItem } from './actions';
      export const runStep = (id: string, title: string) => renameItem(id as never, title as never);
      `
    );
    const out = join(dir, 'worker_step.cjs');
    await build({
      entryPoints: [join(dir, 'worker_step.ts')],
      outfile: out,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      external: ['@kbn/core-remote-common'],
      plugins: [
        {
          name: 'use-coordinator-transform',
          setup(bundler) {
            bundler.onLoad({ filter: /\.ts$/ }, ({ path }) => {
              const text = readFileSync(path, 'utf8');
              if (!text.includes('use coordinator') || !hasCoordinatorDirective(text)) return null;
              return { contents: transformCoordinatorForWorker(text), loader: 'js' };
            });
          },
        },
      ],
    });

    const bundledText = readFileSync(out, 'utf8');
    expect(bundledText).not.toContain('secret_db');

    const { runStep } = jest.requireActual<{
      runStep: (id: string, title: string) => Promise<string>;
    }>(out);

    const clients = new Map([
      ['space-a', { rename: async (id: string, title: string) => `A:${id}:${title}` }],
      ['space-b', { rename: async (id: string, title: string) => `B:${id}:${title}` }],
    ]);
    type Client = NonNullable<ReturnType<typeof clients.get>>;
    const hostPrototype = Object.create(null) as object;
    bindCoordinatorFunctions(
      hostPrototype,
      {
        renameItem: (client: Client, id: string, title: string) => client.rename(id, title),
      },
      async (scopeId, _op, _args, run) => {
        const client = clients.get(scopeId);
        if (!client) throw new Error('Unknown scope');
        return run(client);
      }
    );

    const { port1, port2 } = new MessageChannel();
    try {
      openPortSession(port2, expose(Object.create(hostPrototype) as object));
      const api =
        openPortSession<
          Record<string, (scopeId: string, args: readonly unknown[]) => Promise<unknown>>
        >(port1);

      await expect(runStep('1', 'nope')).rejects.toThrow(
        'outside of an active worker execution scope'
      );
      const [first, second] = await Promise.all([
        runWithCoordinatorScope({ scopeId: 'space-a', api }, () => runStep('case-1', 'Alice')),
        runWithCoordinatorScope({ scopeId: 'space-b', api }, () => runStep('case-2', 'Bob')),
      ]);
      expect(first).toBe('A:case-1:Alice');
      expect(second).toBe('B:case-2:Bob');
    } finally {
      port1.close();
      port2.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('shares one derived capability across multiple consumers over RPC without a bindings map', async () => {
  const clients = new Map([
    ['workflow', { getProfile: async (uid: string) => `blue:${uid}` }],
    ['notification', { getProfile: async (uid: string) => `red:${uid}` }],
  ]);
  type Client = NonNullable<ReturnType<typeof clients.get>>;
  const operations = {
    profiles: { lookup: (client: Client, uid: string) => client.getProfile(uid) },
  };
  const provider = coordinatorFromSource<Client, typeof operations>(operations);
  class ProfileProvider {}
  provider.bind(ProfileProvider.prototype, operations, async (scope, _name, _args, run) => {
    const client = clients.get(scope);
    if (!client) throw new Error('Expired scope');
    return run(client);
  });
  const target = expose(new ProfileProvider());
  expect(Object.getOwnPropertyNames(Object.getPrototypeOf(target))).toEqual([
    'constructor',
    'profiles__lookup',
  ]);
  const { port1, port2 } = new MessageChannel();
  try {
    openPortSession(port2, target);
    const api = openPortSession<Parameters<typeof provider.client>[0]>(port1);
    const workflow = provider.client(api, 'workflow');
    const notification = provider.client(api, 'notification');
    await expect(workflow.profiles.lookup('alice')).resolves.toBe('blue:alice');
    await expect(notification.profiles.lookup('alice')).resolves.toBe('red:alice');
    clients.delete('workflow');
    await expect(workflow.profiles.lookup('alice')).rejects.toThrow('Expired scope');
  } finally {
    port1.close();
    port2.close();
  }
});

it('still supports explicit coordinatorProvider wire names when custom names are required', async () => {
  const operations = {
    profiles: {
      lookup: async (client: { get: (id: string) => Promise<string> }, id: string) =>
        client.get(id),
    },
  };
  const provider = coordinatorProvider<
    { get: (id: string) => Promise<string> },
    typeof operations
  >()({
    profiles: { lookup: 'customLookup' },
  });
  const proto = Object.create(null) as object;
  provider.bind(proto, operations, async (_scope, _op, _args, run) =>
    run({ get: async (id) => `ok:${id}` })
  );
  const host = Object.create(proto) as Parameters<typeof provider.client>[0];
  await expect(provider.client(host, 's').profiles.lookup('42')).resolves.toBe('ok:42');
});
