/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import ts from 'typescript';
import { coordinatorWireName } from '@kbn/core-remote-common';
import { discoverRemoteManifests } from './discover';
import { readRemoteManifest } from './manifest';

const parse = (text: string) =>
  ts.createSourceFile('module.ts', text, ts.ScriptTarget.Latest, true);

const isValidIdentifier = (name: string): boolean =>
  /^[a-z]\w*$/.test(name) && name !== 'then' && !(name in Object.prototype);

export interface ParsedCoordinatorModule {
  readonly groups: ReadonlyMap<string, readonly string[]>;
  readonly functions: readonly string[];
  readonly wireNames: ReadonlyMap<string, string>;
}

const isExported = (statement: ts.Statement): boolean =>
  ts.canHaveModifiers(statement) &&
  Boolean(ts.getModifiers(statement)?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword));

const declaration = (statement: ts.Statement) => {
  if (
    !ts.isVariableStatement(statement) ||
    !isExported(statement) ||
    statement.declarationList.getFirstToken()?.kind !== ts.SyntaxKind.ConstKeyword ||
    statement.declarationList.declarations.length !== 1
  ) {
    throw new Error('Expected an exported const');
  }
  const [{ name, initializer }] = statement.declarationList.declarations;
  if (!ts.isIdentifier(name) || !initializer) throw new Error('Expected a named declaration');
  return { name: name.text, initializer };
};

const properties = (object: ts.Expression) => {
  if (!ts.isObjectLiteralExpression(object) || !object.properties.length) {
    throw new Error('Expected a nonempty coordinator group');
  }
  const seen = new Set<string>();
  return object.properties.map((property) => {
    if (
      !ts.isPropertyAssignment(property) ||
      !ts.isIdentifier(property.name) ||
      !isValidIdentifier(property.name.text) ||
      seen.has(property.name.text)
    ) {
      throw new Error('Expected unique, explicit coordinator properties');
    }
    seen.add(property.name.text);
    return [property.name.text, property.initializer] as const;
  });
};

/** Returns true if a source file starts with the `'use coordinator'` directive. */
export const hasCoordinatorDirective = (text: string): boolean => {
  const [first] = parse(text).statements;
  return Boolean(
    first &&
      ts.isExpressionStatement(first) &&
      ts.isStringLiteral(first.expression) &&
      first.expression.text === 'use coordinator'
  );
};

/** Parses a `'use coordinator'` module (grouped operations and/or top-level functions) without executing it. */
export const parseCoordinatorModule = (text: string): ParsedCoordinatorModule => {
  const [directive, ...statements] = parse(text).statements;
  if (
    !directive ||
    !ts.isExpressionStatement(directive) ||
    !ts.isStringLiteral(directive.expression) ||
    directive.expression.text !== 'use coordinator'
  ) {
    throw new Error('Expected leading "use coordinator" directive');
  }

  const groups = new Map<string, string[]>();
  const functions: string[] = [];
  const wireNames = new Map<string, string>();
  const seenNames = new Set<string>();

  for (const statement of statements) {
    if (
      ts.isImportDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      ts.isInterfaceDeclaration(statement)
    ) {
      continue;
    }

    if (ts.isFunctionDeclaration(statement) && isExported(statement) && statement.name) {
      const fnName = statement.name.text;
      if (!isValidIdentifier(fnName) || seenNames.has(fnName) || wireNames.has(fnName)) {
        throw new Error(`Invalid or duplicate coordinator function: ${fnName}`);
      }
      seenNames.add(fnName);
      functions.push(fnName);
      wireNames.set(fnName, fnName);
      continue;
    }

    const { name, initializer } = declaration(statement);
    if (seenNames.has(name)) throw new Error(`Duplicate coordinator export: ${name}`);
    seenNames.add(name);

    const expr = ts.isSatisfiesExpression(initializer) ? initializer.expression : initializer;
    if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) {
      if (!isValidIdentifier(name) || wireNames.has(name)) {
        throw new Error(`Invalid or duplicate coordinator function: ${name}`);
      }
      functions.push(name);
      wireNames.set(name, name);
      continue;
    }

    const methods: string[] = [];
    for (const [method, handler] of properties(expr)) {
      if (!ts.isArrowFunction(handler) && !ts.isFunctionExpression(handler)) {
        throw new Error(`Expected explicit operation in ${name}`);
      }
      const rpc = coordinatorWireName(name, method);
      if (!isValidIdentifier(rpc) || wireNames.has(rpc)) {
        throw new Error(`Invalid or duplicate RPC binding for ${name}.${method}`);
      }
      methods.push(method);
      wireNames.set(rpc, `${name}.${method}`);
    }
    groups.set(name, methods);
  }

  if (!wireNames.size) throw new Error('No coordinator operations');
  return { groups, functions, wireNames };
};

/**
 * Validates a `'use coordinator'` module. If an optional explicit `bindings` descriptor is
 * supplied, checks it against the source; otherwise derives deterministic RPC wire names directly.
 */
export const compileCoordinator = (text: string, descriptor?: string): Map<string, string> => {
  const parsed = parseCoordinatorModule(text);
  if (descriptor === undefined) {
    return new Map(parsed.wireNames);
  }

  const pending = new Set<string>();
  for (const [group, methods] of parsed.groups) {
    for (const method of methods) pending.add(`${group}.${method}`);
  }

  const maps = parse(descriptor).statements.filter(
    (statement) =>
      ts.isVariableStatement(statement) &&
      statement.declarationList.declarations.some(
        ({ name }) => ts.isIdentifier(name) && name.text === 'bindings'
      )
  );
  if (maps.length !== 1) throw new Error('Expected a single bindings map');
  const { initializer } = declaration(maps[0]);
  const bindings = new Map<string, string>();
  for (const [group, methods] of properties(
    ts.isAsExpression(initializer) ? initializer.expression : initializer
  )) {
    for (const [method, rpc] of properties(methods)) {
      const path = `${group}.${method}`;
      if (!pending.delete(path)) throw new Error(`Unknown coordinator operation: ${path}`);
      if (!ts.isStringLiteral(rpc) || !isValidIdentifier(rpc.text) || bindings.has(rpc.text)) {
        throw new Error(`Invalid or duplicate RPC binding for ${path}`);
      }
      bindings.set(rpc.text, path);
    }
  }
  if (pending.size) throw new Error(`Unbound coordinator operations: ${[...pending].join(', ')}`);
  return bindings;
};

/**
 * Compiles a `'use coordinator'` module for worker bundles: strips all implementation code and
 * coordinator imports, emitting pure wire-name metadata for grouped operations and direct
 * scope-bound RPC stubs for top-level exported functions.
 */
export const transformCoordinatorForWorker = (text: string): string => {
  const { groups, functions } = parseCoordinatorModule(text);
  const lines: string[] = [];
  if (functions.length > 0) {
    lines.push("import { invokeCoordinatorFunction } from '@kbn/core-remote-common';");
  }
  for (const [group, methods] of groups) {
    const entries = methods
      .map(
        (method) =>
          `  ${JSON.stringify(method)}: ${JSON.stringify(coordinatorWireName(group, method))}`
      )
      .join(',\n');
    lines.push(`export const ${group} = {\n${entries}\n};`);
  }
  for (const fnName of functions) {
    lines.push(
      `export async function ${fnName}(...args) { return invokeCoordinatorFunction(${JSON.stringify(
        fnName
      )}, args); }`
    );
  }
  return `${lines.join('\n')}\n`;
};

/** Validate colocated coordinator sources before bundling; no generated files are needed. */
export const validateCoordinators = (
  manifests: readonly string[] = discoverRemoteManifests(process.cwd())
): void => {
  for (const manifest of manifests) {
    const directory = dirname(manifest);
    const files = readdirSync(directory);
    for (const file of files) {
      if (!file.endsWith('_source.ts')) continue;
      const source = join(directory, file);
      const text = readFileSync(source, 'utf8');
      const descriptor = file.replace(/_source\.ts$/, '_provider.ts');
      const hasDescriptor = existsSync(join(directory, descriptor));
      if (!hasDescriptor && !text.includes('use coordinator')) continue;
      try {
        const modulePath = source.replace(/_source\.ts$/, '.ts');
        const registered = readRemoteManifest(manifest).providers.some(
          (provider) => provider.placement === 'coordinator' && provider.modulePath === modulePath
        );
        if (!registered) throw new Error(`Missing coordinator provider for ${modulePath}`);
        compileCoordinator(
          text,
          hasDescriptor ? readFileSync(join(directory, descriptor), 'utf8') : undefined
        );
      } catch (cause) {
        throw new Error(`Invalid coordinator source ${source}: ${cause}`, { cause });
      }
    }
  }
};
