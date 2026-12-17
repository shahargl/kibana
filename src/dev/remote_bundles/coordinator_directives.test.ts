/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MessageChannel } from 'node:worker_threads';
import { coordinatorProvider, expose, openPortSession } from '@kbn/core-remote-common';
import { compileCoordinator, validateCoordinators } from './coordinator_directives';

const operation = 'lookup: (client, uid) => client.getProfile(uid)';
const source = `'use coordinator'; import 'never-load'; export const profiles = { ${operation} } satisfies Operations;`;
const descriptor = `export const bindings = { profiles: { lookup: 'resolveUser' } } as const;`;

it('uses the explicit wire name independently of group and method names', () => {
  expect(compileCoordinator(source, descriptor)).toEqual(
    new Map([['resolveUser', 'profiles.lookup']])
  );
});

it.each([
  `export const profiles = { ${operation} };`,
  `'use coordinator'; export const profiles = { ...others };`,
  `'use coordinator'; export const profiles = { ${operation}, ${operation} };`,
  `'use coordinator'; export const profiles = { [key]: () => null };`,
  `'use coordinator'; export const other = { ${operation} };`,
  `'use coordinator'; export * from './other';`,
  `${source} export const extra = { ${operation} };`,
])('rejects unsupported or unbound source: %s', (text) => {
  expect(() => compileCoordinator(text, descriptor)).toThrow();
});

it.each(['...others', 'lookup: dynamic', "lookup: 'then'", "other: 'resolveUser'"])(
  'rejects invalid bindings: %s',
  (binding) => {
    expect(() =>
      compileCoordinator(source, `export const bindings = { profiles: { ${binding} } };`)
    ).toThrow();
  }
);

it('rejects duplicate RPC names across groups', () => {
  expect(() =>
    compileCoordinator(
      `${source} export const admins = { ${operation} };`,
      `export const bindings = { profiles: { lookup: 'get' }, admins: { lookup: 'get' } };`
    )
  ).toThrow('duplicate RPC');
});

it('validates the Cases provider without generating any TypeScript', () => {
  const directory = resolve(
    __dirname,
    '../../../x-pack/platform/plugins/shared/cases/server/remote'
  );
  validateCoordinators([resolve(directory, 'index.ts')]);
  const read = (file: string) => readFileSync(resolve(directory, file), 'utf8');
  const names = compileCoordinator(
    read('client_operations_source.ts'),
    read('client_operations_provider.ts')
  );
  expect(names.get('caseGetTags')).toBe('cases.getTags');
  expect(names.get('attachmentAdd')).toBe('attachments.add');
});

it('shares one profile capability across a workflow and a notification consumer over RPC', async () => {
  const clients = new Map([
    ['workflow', { getProfile: async (uid: string) => `blue:${uid}` }],
    ['notification', { getProfile: async (uid: string) => `red:${uid}` }],
  ]);
  type Client = NonNullable<ReturnType<typeof clients.get>>;
  const operations = {
    profiles: { lookup: (client: Client, uid: string) => client.getProfile(uid) },
  };
  const provider = coordinatorProvider<Client, typeof operations>()({
    profiles: { lookup: 'resolveUser' },
  });
  class ProfileProvider {}
  provider.bind(ProfileProvider.prototype, operations, async (scope, name, args, run) => {
    const client = clients.get(scope);
    if (!client) throw new Error('Expired scope');
    return run(client);
  });
  const target = expose(new ProfileProvider());
  expect(Object.getOwnPropertyNames(Object.getPrototypeOf(target))).toEqual([
    'constructor',
    'resolveUser',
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
