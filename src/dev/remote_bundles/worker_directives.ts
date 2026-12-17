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
import ts from 'typescript';

export type StaticData = string | StaticData[] | { [key: string]: StaticData };

const parse = (path: string) =>
  ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);

/** Only follow the named extension binding reached from the exported remote module. */
export const isWorkerRegistry = (source: ts.SourceFile, callee: ts.Expression): boolean => {
  if (!ts.isIdentifier(callee)) return false;
  for (const statement of source.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      !/^@kbn\/[\w-]+\/server\/[\w/-]+$/.test(statement.moduleSpecifier.text) ||
      statement.importClause?.isTypeOnly
    )
      continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    const binding = bindings.elements.find((item) => item.name.text === callee.text);
    if (!binding || binding.isTypeOnly) continue;
    const name = binding.propertyName?.text ?? binding.name.text;
    const lookup = createRequire(__filename);
    const helper = parse(lookup.resolve(`${statement.moduleSpecifier.text}.ts`));
    for (const fn of helper.statements) {
      if (!ts.isFunctionDeclaration(fn) || fn.name?.text !== name || !fn.body) continue;
      if (!fn.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword)) continue;
      for (const line of fn.body.statements) {
        if (!ts.isExpressionStatement(line) || !ts.isStringLiteral(line.expression)) break;
        if (line.expression.text === 'use worker') return true;
      }
    }
  }
  return false;
};

const object = (data: StaticData): Record<string, StaticData> => {
  if (typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid worker descriptor');
  return data;
};

const checkExport = ({ modulePath, exportName }: Record<string, StaticData>): void => {
  if (typeof modulePath !== 'string' || typeof exportName !== 'string') {
    throw new Error('Expected a named worker export');
  }
  const found = parse(modulePath).statements.some((statement) => {
    if (
      !ts.canHaveModifiers(statement) ||
      !ts.getModifiers(statement)?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword)
    )
      return false;
    if (ts.isFunctionDeclaration(statement)) return statement.name?.text === exportName;
    return (
      ts.isVariableStatement(statement) &&
      statement.declarationList.declarations.some(
        ({ name }) => ts.isIdentifier(name) && name.text === exportName
      )
    );
  });
  if (!found) throw new Error(`Missing worker export ${modulePath}#${exportName}`);
};

/** Interpret registry data without executing the extension or importing any contributor code. */
export const collectWorkerBindings = (data: StaticData): StaticData[] => {
  const { kind, needs = [], steps, adapter } = object(data);
  if (!Array.isArray(steps) || typeof kind !== 'string') throw new Error('Invalid worker registry');
  const owner = object(adapter);
  checkExport(owner);
  const seen = new Set<string>();
  return steps.map((entry) => {
    const step = object(entry);
    const { stepType, modulePath, exportName, flag } = step;
    if (
      typeof stepType !== 'string' ||
      !stepType ||
      (flag !== undefined && (typeof flag !== 'string' || !flag))
    ) {
      throw new Error('Invalid worker step or flag');
    }
    if (seen.has(stepType)) throw new Error(`Duplicate worker step: ${stepType}`);
    seen.add(stepType);
    checkExport(step);
    return {
      kind,
      needs,
      stepType,
      modulePath,
      exportName,
      adapter: flag === undefined ? owner : { ...owner, flag },
    };
  });
};
