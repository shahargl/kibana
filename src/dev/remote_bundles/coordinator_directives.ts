/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import ts from 'typescript';
import { discoverRemoteManifests } from './discover';
import { readRemoteManifest } from './manifest';

const parse = (text: string) =>
  ts.createSourceFile('module.ts', text, ts.ScriptTarget.Latest, true);

const declaration = (statement: ts.Statement) => {
  if (
    !ts.isVariableStatement(statement) ||
    !statement.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword) ||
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
      !/^[a-z]\w*$/.test(property.name.text) ||
      seen.has(property.name.text)
    ) {
      throw new Error('Expected unique, explicit coordinator properties');
    }
    seen.add(property.name.text);
    return [property.name.text, property.initializer] as const;
  });
};

/** Check the wire map against the explicit handlers without evaluating either module. */
export const compileCoordinator = (text: string, descriptor: string): Map<string, string> => {
  const [directive, ...statements] = parse(text).statements;
  if (
    !directive ||
    !ts.isExpressionStatement(directive) ||
    !ts.isStringLiteral(directive.expression) ||
    directive.expression.text !== 'use coordinator'
  ) {
    throw new Error('Expected leading "use coordinator" directive');
  }
  const groups = new Set<string>();
  const pending = new Set<string>();
  for (const statement of statements) {
    if (ts.isImportDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) continue;
    const { name, initializer } = declaration(statement);
    if (groups.has(name)) throw new Error(`Duplicate coordinator group: ${name}`);
    groups.add(name);
    const object = ts.isSatisfiesExpression(initializer) ? initializer.expression : initializer;
    for (const [method, handler] of properties(object)) {
      if (!ts.isArrowFunction(handler)) throw new Error(`Expected explicit operation in ${name}`);
      pending.add(`${name}.${method}`);
    }
  }
  if (!pending.size) throw new Error('No coordinator operations');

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
      if (
        !ts.isStringLiteral(rpc) ||
        !/^[a-z]\w*$/.test(rpc.text) ||
        rpc.text === 'then' ||
        rpc.text in Object.prototype ||
        bindings.has(rpc.text)
      ) {
        throw new Error(`Invalid or duplicate RPC binding for ${path}`);
      }
      bindings.set(rpc.text, path);
    }
  }
  if (pending.size) throw new Error(`Unbound coordinator operations: ${[...pending].join(', ')}`);
  return bindings;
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
      if (!files.includes(descriptor) && !text.includes('use coordinator')) continue;
      try {
        const modulePath = source.replace(/_source\.ts$/, '.ts');
        const registered = readRemoteManifest(manifest).providers.some(
          (provider) => provider.placement === 'coordinator' && provider.modulePath === modulePath
        );
        if (!registered) throw new Error(`Missing coordinator provider for ${modulePath}`);
        compileCoordinator(text, readFileSync(join(directory, descriptor), 'utf8'));
      } catch (cause) {
        throw new Error(`Invalid coordinator source ${source}: ${cause}`, { cause });
      }
    }
  }
};
