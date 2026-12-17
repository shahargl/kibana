/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { RemoteContributionDeclaration } from '@kbn/core-remote-common';
import type { ServerHandlerStepDefinition } from './types';

interface WorkerRegistry<Flag extends string> {
  readonly kind: RemoteContributionDeclaration['kind'];
  readonly needs?: RemoteContributionDeclaration['needs'];
  readonly adapter: { readonly modulePath: string; readonly exportName: string };
  readonly steps: ReadonlyArray<{
    readonly stepType: string;
    readonly modulePath: string;
    readonly exportName: string;
    readonly flag?: Flag;
  }>;
}

/** Declare a registry for both local registration and lazy worker discovery. */
export function defineWorkerSteps<Flag extends string = never>(registry: WorkerRegistry<Flag>) {
  'use worker';

  const { kind, needs, adapter, steps } = registry;
  const seen = new Set<string>();
  return steps.map(({ stepType, modulePath, exportName, flag }) => {
    if (seen.has(stepType)) throw new Error(`Duplicate worker step: ${stepType}`);
    seen.add(stepType);
    return { kind, needs, stepType, modulePath, exportName, adapter: { ...adapter, flag } };
  });
}

/** Resolve only enabled local factories; workers check flags separately against the coordinator. */
export function registerWorkerSteps<Factory, Flag extends string>(
  registry: ReturnType<typeof defineWorkerSteps<Flag>>,
  makeDefinition: (factory: Factory) => ServerHandlerStepDefinition,
  flags: Readonly<Record<Flag, boolean>>,
  register: (definition: ServerHandlerStepDefinition) => void
): void {
  for (const { stepType, modulePath, exportName, adapter } of registry) {
    if (adapter.flag !== undefined && !flags[adapter.flag]) continue;
    const factories: Record<string, Factory> = require(modulePath);
    const definition = makeDefinition(factories[exportName]);
    if (definition.id !== stepType) {
      throw new Error(`Expected workflow step ${stepType}, received ${definition.id}`);
    }
    register(definition);
  }
}
