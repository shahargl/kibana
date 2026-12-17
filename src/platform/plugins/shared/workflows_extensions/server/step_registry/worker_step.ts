/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { RemoteContributionDeclaration } from '@kbn/core-remote-common';
import type { ServerHandlerStepDefinition } from './types';

const WORKER_STEP_ENTRIES = Symbol.for('@kbn/workflows-extensions/worker-step-entries');
const loadLocalModule = createRequire(__filename);

export interface ModuleExportRef {
  readonly modulePath: string;
  readonly exportName: string;
}

type AnyCallable = (...args: never[]) => unknown;

export interface TypedWorkerStepDescriptor<
  Factory extends AnyCallable,
  Flag extends string = never,
  Option extends string = never
> {
  readonly factory: Factory;
  readonly stepType?: string;
  readonly flag?: Flag;
  readonly options?: readonly Option[];
  readonly localRegistration?: 'default' | 'deferred';
}

export interface LegacyWorkerStepDescriptor<
  Flag extends string = never,
  Option extends string = never
> {
  readonly stepType: string;
  readonly modulePath: string;
  readonly exportName: string;
  readonly flag?: Flag;
  readonly options?: readonly Option[];
  readonly localRegistration?: 'default' | 'deferred';
}

export type WorkerStepEntry<
  Factory extends AnyCallable,
  Flag extends string = never,
  Option extends string = never
> =
  | Factory
  | TypedWorkerStepDescriptor<Factory, Flag, Option>
  | LegacyWorkerStepDescriptor<Flag, Option>;

export interface WorkerRegistry<
  Factory extends AnyCallable,
  Flag extends string = never,
  Option extends string = never
> {
  readonly kind: RemoteContributionDeclaration['kind'];
  readonly needs?: RemoteContributionDeclaration['needs'];
  readonly adapter:
    | ((stepType: string, factory: Factory, flag?: Flag, options?: readonly Option[]) => unknown)
    | ModuleExportRef;
  readonly steps: ReadonlyArray<WorkerStepEntry<Factory, Flag, Option>>;
}

export interface ResolvedLocalWorkerStep<
  Factory,
  Flag extends string = never,
  Option extends string = never
> {
  readonly stepType: string;
  readonly factory?: Factory;
  readonly modulePath: string;
  readonly exportName: string;
  readonly flag?: Flag;
  readonly options?: readonly Option[];
  readonly localRegistration: 'default' | 'deferred';
}

export type DefinedWorkerSteps<
  Factory,
  Flag extends string = never,
  Option extends string = never
> = RemoteContributionDeclaration[] & {
  readonly [WORKER_STEP_ENTRIES]: ReadonlyArray<ResolvedLocalWorkerStep<Factory, Flag, Option>>;
};

const getCallerFile = (): string | undefined => {
  const previous = Error.prepareStackTrace;
  Error.prepareStackTrace = (_, stack) => stack;
  try {
    const holder: { stack?: NodeJS.CallSite[] } = {};
    Error.captureStackTrace(holder, defineWorkerSteps);
    return holder.stack?.[0]?.getFileName() ?? undefined;
  } finally {
    Error.prepareStackTrace = previous;
  }
};

const resolveRelativeOrPackage = (fromFile: string, request: string): string => {
  const resolveModule = createRequire(fromFile).resolve;
  try {
    return resolveModule(request);
  } catch (error) {
    if (!request.startsWith('.')) throw error;
    return resolveModule(`${request}.ts`);
  }
};

const parseNamedImports = (callerFile: string): Map<string, ModuleExportRef> => {
  const text = readFileSync(callerFile, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  const map = new Map<string, ModuleExportRef>();
  const pattern = /import\s+(?!type\b)\{([^}]+)\}\s+from\s+['"]([^'"]+)['"]/g;
  let match: RegExpExecArray | null = pattern.exec(text);
  while (match !== null) {
    const [, specifiers, request] = match;
    let resolved: string | undefined;
    for (const raw of specifiers.split(',')) {
      const cleaned = raw.trim();
      const alias =
        cleaned && !cleaned.startsWith('type ')
          ? cleaned.match(/^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/)
          : null;
      if (alias) {
        const exportName = alias[1];
        const localName = alias[2] ?? exportName;
        resolved ??= resolveRelativeOrPackage(callerFile, request);
        map.set(localName, { modulePath: resolved, exportName });
      }
    }
    match = pattern.exec(text);
  }
  return map;
};

const resolveFunctionRef = (
  fn: AnyCallable,
  imports: ReadonlyMap<string, ModuleExportRef>,
  callerFile: string
): ModuleExportRef => {
  const byName = fn.name ? imports.get(fn.name) : undefined;
  const requireFromCaller = createRequire(callerFile);
  if (
    byName &&
    (requireFromCaller(byName.modulePath) as Record<string, unknown>)[byName.exportName] === fn
  ) {
    return byName;
  }
  for (const candidate of imports.values()) {
    const loaded = requireFromCaller(candidate.modulePath) as Record<string, unknown>;
    if (loaded[candidate.exportName] === fn) return candidate;
  }
  throw new Error(
    `Worker reference "${fn.name || '<anonymous>'}" in ${callerFile} must be a named ES import`
  );
};

const inferRuntimeStepType = (factory: AnyCallable): string => {
  const noopClient = async () => {
    throw new Error('Step factory must not invoke client during registration discovery');
  };
  const invoke = factory as (client: () => Promise<never>, flag: boolean) => { id?: unknown };
  const definition = invoke(noopClient, false);
  if (typeof definition?.id !== 'string' || !definition.id) {
    throw new Error(
      `Cannot infer stepType from "${factory.name || '<anonymous>'}"; provide an explicit stepType`
    );
  }
  return definition.id;
};

/** Declare a registry for both local registration and lazy worker discovery. */
export function defineWorkerSteps<
  Factory extends AnyCallable = AnyCallable,
  Flag extends string = never,
  Option extends string = never
>(registry: WorkerRegistry<Factory, Flag, Option>): DefinedWorkerSteps<Factory, Flag, Option> {
  'use worker';

  const { kind, needs, adapter, steps } = registry;
  const callerFile = getCallerFile();
  let callerContext: { file: string; imports: Map<string, ModuleExportRef> } | undefined;
  const getCallerContext = (): { file: string; imports: Map<string, ModuleExportRef> } => {
    if (!callerFile) {
      throw new Error('Cannot resolve typed worker step imports without a source filename');
    }
    return (callerContext ??= { file: callerFile, imports: parseNamedImports(callerFile) });
  };

  const resolvedAdapter: ModuleExportRef =
    typeof adapter === 'function'
      ? (() => {
          const ctx = getCallerContext();
          return resolveFunctionRef(adapter as AnyCallable, ctx.imports, ctx.file);
        })()
      : adapter;

  const seen = new Set<string>();
  const localEntries: ResolvedLocalWorkerStep<Factory, Flag, Option>[] = [];
  const declarations: RemoteContributionDeclaration[] = steps.map((entry) => {
    const normalized = typeof entry === 'function' ? { factory: entry } : entry;
    const { flag, options, localRegistration = 'default' } = normalized;
    let modulePath: string;
    let exportName: string;
    let stepType: string;
    let factory: Factory | undefined;

    if ('factory' in normalized) {
      factory = normalized.factory;
      const ctx = getCallerContext();
      const ref = resolveFunctionRef(factory, ctx.imports, ctx.file);
      modulePath = ref.modulePath;
      exportName = ref.exportName;
      stepType = normalized.stepType ?? inferRuntimeStepType(factory);
    } else {
      modulePath = normalized.modulePath;
      exportName = normalized.exportName;
      stepType = normalized.stepType;
    }

    if (seen.has(stepType)) throw new Error(`Duplicate worker step: ${stepType}`);
    seen.add(stepType);
    localEntries.push({
      stepType,
      factory,
      modulePath,
      exportName,
      flag,
      options,
      localRegistration,
    });
    return {
      kind,
      needs,
      stepType,
      modulePath,
      exportName,
      adapter: {
        ...resolvedAdapter,
        ...(flag !== undefined ? { flag } : {}),
        ...(options !== undefined && options.length > 0 ? { options } : {}),
      },
    };
  });

  Object.defineProperty(declarations, WORKER_STEP_ENTRIES, {
    value: localEntries,
    enumerable: false,
  });
  return declarations as DefinedWorkerSteps<Factory, Flag, Option>;
}

/** Resolve only enabled local factories; workers check flags separately against the coordinator. */
export function registerWorkerSteps<
  Factory,
  Flag extends string,
  Option extends string = never,
  Definition extends { readonly id: string } = ServerHandlerStepDefinition
>(
  registry: DefinedWorkerSteps<Factory, Flag, Option>,
  makeDefinition: (
    factory: Factory,
    meta: { readonly stepType: string; readonly options?: readonly Option[] }
  ) => Definition,
  flags: Readonly<Record<Flag, boolean>>,
  register: (definition: Definition) => void
): void {
  const entries = registry[WORKER_STEP_ENTRIES];
  for (const entry of entries) {
    const enabled = entry.flag === undefined || flags[entry.flag];
    if (entry.localRegistration !== 'deferred' && enabled) {
      const factory =
        entry.factory ??
        (loadLocalModule(entry.modulePath) as Record<string, Factory>)[entry.exportName];
      const definition = makeDefinition(factory, {
        stepType: entry.stepType,
        options: entry.options,
      });
      if (definition.id !== entry.stepType) {
        throw new Error(`Expected workflow step ${entry.stepType}, received ${definition.id}`);
      }
      register(definition);
    }
  }
}
