/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { AsyncLocalStorage } from 'node:async_hooks';

type Groups<T> = Record<string, Record<string, T>>;
type Operation<Client> = (client: Client, ...args: never[]) => Promise<unknown>;
type Bindings<Source> = {
  [Group in keyof Source]: { [Method in keyof Source[Group]]: string };
};

export type DerivedBindings<Source> = {
  [Group in keyof Source]: {
    [Method in keyof Source[Group]]: `${Group & string}__${Method & string}`;
  };
};

type ClientFor<Source> = {
  readonly [Group in keyof Source]: {
    [Method in keyof Source[Group]]: Source[Group][Method] extends (
      client: never,
      ...args: infer Args
    ) => infer Result
      ? (...args: Args) => Result
      : never;
  };
};

type RpcFor<Source, Names extends Bindings<Source>> = {
  [Group in keyof Source]: {
    [Method in keyof Source[Group] & keyof Names[Group] as Names[Group][Method] &
      string]: ClientFor<Source>[Group][Method] extends (...args: infer Args) => infer Result
      ? (scopeId: string, args: Args) => Result
      : never;
  };
};

type Intersection<Union> = (Union extends object ? (value: Union) => void : never) extends (
  value: infer Result
) => void
  ? Result
  : never;

type Runner<Client, Host> = (
  this: Host,
  scopeId: string,
  operation: string,
  args: readonly unknown[],
  run: (client: Client) => Promise<unknown>
) => Promise<unknown>;

export type CoordinatorOperationsFor<
  Source,
  Names extends Bindings<Source> = DerivedBindings<Source>
> = Intersection<RpcFor<Source, Names>[keyof Source]>;

export interface CoordinatorProvider<Client, Source, Names extends Bindings<Source>> {
  bind<Host extends object>(prototype: Host, source: Source, runner: Runner<Client, Host>): void;
  client(
    api: CoordinatorOperationsFor<Source, Names>,
    scopeId: string,
    project?: <T>(result: Promise<T>) => Promise<T>
  ): ClientFor<Source>;
}

const assertValidRpcName = (rpc: string, seen: Set<string>): void => {
  if (!/^[a-z]\w*$/.test(rpc) || rpc === 'then' || rpc in Object.prototype || seen.has(rpc)) {
    throw new Error(`Invalid or duplicate coordinator operation: ${rpc}`);
  }
  seen.add(rpc);
};

/** Derives a deterministic wire name for a grouped `'use coordinator'` operation. */
export const coordinatorWireName = (group: string, method: string): string => `${group}__${method}`;

/** Shares only the named wire contract with consumers; handlers are supplied by the host. */
export const coordinatorProvider =
  <Client, Source extends Groups<Operation<Client>>>() =>
  <const Names extends Bindings<Source> & Groups<string>>(
    bindings: Names
  ): CoordinatorProvider<Client, Source, Names> => {
    const names = new Set<string>();
    const methods = Object.entries(bindings).flatMap(([group, entries]) =>
      Object.entries(entries).map(([method, rpc]) => {
        assertValidRpcName(rpc, names);
        return { group, method, rpc };
      })
    );

    return {
      bind(prototype, source, runner) {
        for (const { group, method, rpc } of methods) {
          const operation = source[group]?.[method];
          if (
            rpc in prototype ||
            !Object.hasOwn(source, group) ||
            !Object.hasOwn(source[group], method) ||
            typeof operation !== 'function'
          ) {
            throw new Error(`Invalid coordinator binding: ${rpc}`);
          }
          Object.defineProperty(prototype, rpc, {
            value(this: typeof prototype, scopeId: string, args: never[]) {
              return runner.call(this, scopeId, `${group}.${method}`, args, (client) =>
                operation(client, ...args)
              );
            },
          });
        }
      },

      client(api, scopeId, project = (result) => result) {
        const facade: Groups<(...args: never[]) => Promise<unknown>> = Object.create(null);
        const remote = api as Record<string, (scope: string, args: never[]) => Promise<unknown>>;
        for (const { group, method, rpc } of methods) {
          const target = (facade[group] ??= Object.create(null));
          target[method] = (...args: never[]) => project(remote[rpc](scopeId, args));
        }
        return facade as ClientFor<Source>;
      },
    };
  };

/**
 * Derives a typed coordinator provider directly from a `'use coordinator'` module without a
 * separate wire-name bindings file. Works identically with real handlers (dev/coordinator) and
 * bundler-transformed metadata stubs (packaged worker).
 */
export const coordinatorFromSource = <Client, Source extends Groups<Operation<Client>>>(
  source: Source
): CoordinatorProvider<Client, Source, DerivedBindings<Source>> => {
  const bindings: Record<string, Record<string, string>> = Object.create(null);
  for (const [group, entries] of Object.entries(source)) {
    if (typeof entries !== 'object' || entries === null) continue;
    const groupBindings: Record<string, string> = Object.create(null);
    for (const [method, entry] of Object.entries(entries)) {
      if (typeof entry !== 'function' && typeof entry !== 'string') continue;
      groupBindings[method] =
        typeof entry === 'string' ? entry : coordinatorWireName(group, method);
    }
    if (Object.keys(groupBindings).length > 0) {
      bindings[group] = groupBindings;
    }
  }
  return coordinatorProvider<Client, Source>()(
    bindings as unknown as DerivedBindings<Source> & Groups<string>
  ) as unknown as CoordinatorProvider<Client, Source, DerivedBindings<Source>>;
};

export interface CoordinatorScopeContext {
  readonly scopeId: string;
  readonly api: Readonly<
    Record<string, (scopeId: string, args: readonly unknown[]) => Promise<unknown>>
  >;
  readonly project?: <T>(result: Promise<T>) => Promise<T>;
}

const coordinatorScopeStorage = new AsyncLocalStorage<CoordinatorScopeContext>();

/** Runs a worker handler with an ambient coordinator RPC scope for direct `'use coordinator'` calls. */
export const runWithCoordinatorScope = <T>(
  context: CoordinatorScopeContext,
  fn: () => Promise<T>
): Promise<T> => coordinatorScopeStorage.run(context, fn);

/** Invokes a standalone `'use coordinator'` function stub using the active worker execution scope. */
export const invokeCoordinatorFunction = <T>(
  rpcName: string,
  args: readonly unknown[]
): Promise<T> => {
  const context = coordinatorScopeStorage.getStore();
  if (!context) {
    return Promise.reject(
      new Error(
        `Coordinator function "${rpcName}" called outside of an active worker execution scope`
      )
    );
  }
  const fn = context.api[rpcName];
  if (typeof fn !== 'function') {
    return Promise.reject(new Error(`Missing coordinator RPC method "${rpcName}" on active scope`));
  }
  const result = fn(context.scopeId, args) as Promise<T>;
  return context.project ? context.project(result) : result;
};

/** Binds top-level `'use coordinator'` async functions directly onto a coordinator host prototype. */
export const bindCoordinatorFunctions = <Client, Host extends object>(
  prototype: Host,
  source: Readonly<Record<string, Operation<Client>>>,
  runner: Runner<Client, Host>
): void => {
  const seen = new Set<string>();
  for (const [name, operation] of Object.entries(source)) {
    if (typeof operation !== 'function') continue;
    assertValidRpcName(name, seen);
    if (name in prototype) {
      throw new Error(`Invalid coordinator binding: ${name}`);
    }
    Object.defineProperty(prototype, name, {
      value(this: Host, scopeId: string, args: never[]) {
        return runner.call(this, scopeId, name, args, (client) => operation(client, ...args));
      },
    });
  }
};
