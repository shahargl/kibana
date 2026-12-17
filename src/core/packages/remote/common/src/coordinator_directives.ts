/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

type Groups<T> = Record<string, Record<string, T>>;
type Operation<Client> = (client: Client, ...args: never[]) => Promise<unknown>;
type Bindings<Source> = {
  [Group in keyof Source]: { [Method in keyof Source[Group]]: string };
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

export interface CoordinatorProvider<Client, Source, Names extends Bindings<Source>> {
  bind<Host extends object>(prototype: Host, source: Source, runner: Runner<Client, Host>): void;
  client(
    api: Intersection<RpcFor<Source, Names>[keyof Source]>,
    scopeId: string,
    project?: <T>(result: Promise<T>) => Promise<T>
  ): ClientFor<Source>;
}

/** Shares only the named wire contract with consumers; handlers are supplied by the host. */
export const coordinatorProvider =
  <Client, Source extends Groups<Operation<Client>>>() =>
  <const Names extends Bindings<Source> & Groups<string>>(
    bindings: Names
  ): CoordinatorProvider<Client, Source, Names> => {
    const names = new Set<string>();
    const methods = Object.entries(bindings).flatMap(([group, entries]) =>
      Object.entries(entries).map(([method, rpc]) => {
        if (
          !/^[a-z]\w*$/.test(rpc) ||
          rpc === 'then' ||
          rpc in Object.prototype ||
          names.has(rpc)
        ) {
          throw new Error(`Invalid or duplicate coordinator operation: ${rpc}`);
        }
        names.add(rpc);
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
