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

const resolveRelativeOrPackage = (fromPath: string, request: string): string => {
  const resolveModule = createRequire(fromPath).resolve;
  try {
    return resolveModule(request);
  } catch (error) {
    if (!request.startsWith('.')) throw error;
    return resolveModule(`${request}.ts`);
  }
};

const unwrap = (node: ts.Expression): ts.Expression => {
  let current = node;
  while (
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isParenthesizedExpression(current)
  ) {
    current = current.expression;
  }
  return current;
};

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

const findNamedImport = (
  source: ts.SourceFile,
  fromPath: string,
  identifier: string
): { modulePath: string; exportName: string } | undefined => {
  for (const statement of source.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.importClause?.isTypeOnly
    ) {
      continue;
    }
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    const binding = bindings.elements.find((item) => item.name.text === identifier);
    if (!binding || binding.isTypeOnly) continue;
    return {
      modulePath: resolveRelativeOrPackage(fromPath, statement.moduleSpecifier.text),
      exportName: binding.propertyName?.text ?? binding.name.text,
    };
  }
  return undefined;
};

const findExportDeclaration = (
  source: ts.SourceFile,
  exportName: string
): ts.FunctionDeclaration | ts.VariableDeclaration | undefined => {
  for (const statement of source.statements) {
    if (
      !ts.canHaveModifiers(statement) ||
      !ts.getModifiers(statement)?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword)
    ) {
      continue;
    }
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === exportName) {
      return statement;
    }
    if (ts.isVariableStatement(statement)) {
      const match = statement.declarationList.declarations.find(
        ({ name }) => ts.isIdentifier(name) && name.text === exportName
      );
      if (match) return match;
    }
  }
  return undefined;
};

const findLocalVariableInitializer = (
  source: ts.SourceFile,
  name: string
): ts.Expression | undefined => {
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    const match = statement.declarationList.declarations.find(
      (decl) => ts.isIdentifier(decl.name) && decl.name.text === name
    );
    if (match?.initializer) return match.initializer;
  }
  return undefined;
};

const checkExport = ({
  modulePath,
  exportName,
}: {
  modulePath: string;
  exportName: string;
}): void => {
  if (!findExportDeclaration(parse(modulePath), exportName)) {
    throw new Error(`Missing worker export ${modulePath}#${exportName}`);
  }
};

const resolveStaticString = (
  source: ts.SourceFile,
  filePath: string,
  expr: ts.Expression,
  visited: Set<string>
): string | undefined => {
  const node = unwrap(expr);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  if (!ts.isIdentifier(node)) return undefined;
  const key = `${filePath}#${node.text}`;
  if (visited.has(key)) return undefined;
  visited.add(key);

  const local = findLocalVariableInitializer(source, node.text);
  if (local) return resolveStaticString(source, filePath, local, visited);

  const imported = findNamedImport(source, filePath, node.text);
  if (!imported) return undefined;
  const targetSource = parse(imported.modulePath);
  const decl = findExportDeclaration(targetSource, imported.exportName);
  if (decl && ts.isVariableDeclaration(decl) && decl.initializer) {
    return resolveStaticString(targetSource, imported.modulePath, decl.initializer, visited);
  }
  return undefined;
};

const resolveObjectLiteral = (
  source: ts.SourceFile,
  filePath: string,
  expr: ts.Expression,
  visited: Set<string>
): { source: ts.SourceFile; filePath: string; object: ts.ObjectLiteralExpression } | undefined => {
  const node = unwrap(expr);
  if (ts.isObjectLiteralExpression(node)) {
    return { source, filePath, object: node };
  }
  if (!ts.isIdentifier(node)) return undefined;
  const key = `obj:${filePath}#${node.text}`;
  if (visited.has(key)) return undefined;
  visited.add(key);

  const local = findLocalVariableInitializer(source, node.text);
  if (local) return resolveObjectLiteral(source, filePath, local, visited);

  const imported = findNamedImport(source, filePath, node.text);
  if (!imported) return undefined;
  const targetSource = parse(imported.modulePath);
  const decl = findExportDeclaration(targetSource, imported.exportName);
  if (decl && ts.isVariableDeclaration(decl) && decl.initializer) {
    return resolveObjectLiteral(targetSource, imported.modulePath, decl.initializer, visited);
  }
  return undefined;
};

const extractIdFromObject = (
  source: ts.SourceFile,
  filePath: string,
  object: ts.ObjectLiteralExpression,
  visited: Set<string>
): string | undefined => {
  let id: string | undefined;
  for (const prop of object.properties) {
    if (
      ts.isPropertyAssignment(prop) &&
      ((ts.isIdentifier(prop.name) && prop.name.text === 'id') ||
        (ts.isStringLiteral(prop.name) && prop.name.text === 'id'))
    ) {
      const value = resolveStaticString(source, filePath, prop.initializer, visited);
      if (value) id = value;
    } else if (ts.isSpreadAssignment(prop)) {
      const spreadObj = resolveObjectLiteral(source, filePath, prop.expression, visited);
      if (spreadObj) {
        const nested = extractIdFromObject(
          spreadObj.source,
          spreadObj.filePath,
          spreadObj.object,
          visited
        );
        if (nested) id = nested;
      }
    }
  }
  return id;
};

const findReturnedExpression = (body: ts.ConciseBody): ts.Expression | undefined => {
  if (!ts.isBlock(body)) return body;
  for (const statement of body.statements) {
    if (ts.isReturnStatement(statement) && statement.expression) {
      return statement.expression;
    }
  }
  return undefined;
};

/** Statically infers stepType from a factory returning createServerStepDefinition({...}) or { id }. */
const inferStepType = (modulePath: string, exportName: string): string => {
  const source = parse(modulePath);
  const decl = findExportDeclaration(source, exportName);
  if (!decl) throw new Error(`Missing worker export ${modulePath}#${exportName}`);

  let returned: ts.Expression | undefined;
  if (ts.isFunctionDeclaration(decl) && decl.body) {
    returned = findReturnedExpression(decl.body);
  } else if (ts.isVariableDeclaration(decl) && decl.initializer) {
    const init = unwrap(decl.initializer);
    if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) {
      returned = findReturnedExpression(init.body);
    }
  }

  if (returned) {
    const expr = unwrap(returned);
    const candidate =
      ts.isCallExpression(expr) && expr.arguments.length >= 1 ? unwrap(expr.arguments[0]) : expr;
    const resolved = resolveObjectLiteral(source, modulePath, candidate, new Set());
    if (resolved) {
      const id = extractIdFromObject(
        resolved.source,
        resolved.filePath,
        resolved.object,
        new Set()
      );
      if (id) return id;
    }
  }

  throw new Error(
    `Cannot statically infer stepType for ${modulePath}#${exportName}; provide an explicit stepType`
  );
};

const getObjectProperties = (expr: ts.Expression): Map<string, ts.Expression> | undefined => {
  const node = unwrap(expr);
  if (!ts.isObjectLiteralExpression(node)) return undefined;
  const map = new Map<string, ts.Expression>();
  for (const prop of node.properties) {
    if (!ts.isPropertyAssignment(prop)) {
      throw new Error('Invalid static remote declaration');
    }
    if (!ts.isIdentifier(prop.name) && !ts.isStringLiteral(prop.name)) {
      throw new Error('Invalid static remote declaration');
    }
    if (map.has(prop.name.text)) throw new Error('Invalid static remote declaration');
    map.set(prop.name.text, prop.initializer);
  }
  return map;
};

const resolveExportRef = (
  source: ts.SourceFile,
  filePath: string,
  expr: ts.Expression,
  read: (node: ts.Expression) => StaticData
): { modulePath: string; exportName: string } => {
  const node = unwrap(expr);
  if (ts.isIdentifier(node)) {
    const imported = findNamedImport(source, filePath, node.text);
    if (!imported) {
      throw new Error(
        `Invalid static remote declaration: "${node.text}" must be a named ES import`
      );
    }
    checkExport(imported);
    return imported;
  }
  const data = read(node);
  if (
    typeof data !== 'object' ||
    Array.isArray(data) ||
    typeof data.modulePath !== 'string' ||
    typeof data.exportName !== 'string'
  ) {
    throw new Error('Expected a named worker export');
  }
  const ref = { modulePath: data.modulePath, exportName: data.exportName };
  checkExport(ref);
  return ref;
};

/** Interpret registry AST (typed imports or explicit descriptors) without executing plugin code. */
export const collectWorkerBindingsFromAst = (
  source: ts.SourceFile,
  filePath: string,
  argument: ts.Expression,
  read: (node: ts.Expression) => StaticData
): StaticData[] => {
  const props = getObjectProperties(argument);
  if (!props) throw new Error('Invalid worker registry');

  const kindExpr = props.get('kind');
  const adapterExpr = props.get('adapter');
  const stepsExpr = props.get('steps');
  if (!kindExpr || !adapterExpr || !stepsExpr) throw new Error('Invalid worker registry');

  const kind = read(kindExpr);
  if (typeof kind !== 'string') throw new Error('Invalid worker registry');

  const needsExpr = props.get('needs');
  const needs = needsExpr ? read(needsExpr) : [];
  if (!Array.isArray(needs)) throw new Error('Invalid worker registry');

  const owner = resolveExportRef(source, filePath, adapterExpr, read);

  const stepsNode = unwrap(stepsExpr);
  if (!ts.isArrayLiteralExpression(stepsNode)) throw new Error('Invalid worker registry');

  const seen = new Set<string>();
  return stepsNode.elements.map((element) => {
    if (ts.isSpreadElement(element)) throw new Error('Invalid static remote declaration');
    const item = unwrap(element);

    let ref: { modulePath: string; exportName: string };
    let stepType: string;
    let flag: string | undefined;
    let options: string[] | undefined;

    if (ts.isIdentifier(item)) {
      ref = resolveExportRef(source, filePath, item, read);
      stepType = inferStepType(ref.modulePath, ref.exportName);
    } else {
      const stepProps = getObjectProperties(item);
      if (!stepProps) throw new Error('Invalid static remote declaration');

      const factoryExpr = stepProps.get('factory');
      if (factoryExpr) {
        ref = resolveExportRef(source, filePath, factoryExpr, read);
      } else {
        const modulePathExpr = stepProps.get('modulePath');
        const exportNameExpr = stepProps.get('exportName');
        if (!modulePathExpr || !exportNameExpr) {
          throw new Error('Expected a named worker export');
        }
        const modulePath = read(modulePathExpr);
        const exportName = read(exportNameExpr);
        if (typeof modulePath !== 'string' || typeof exportName !== 'string') {
          throw new Error('Expected a named worker export');
        }
        ref = { modulePath, exportName };
        checkExport(ref);
      }

      const stepTypeExpr = stepProps.get('stepType');
      if (stepTypeExpr) {
        const rawStepType = read(stepTypeExpr);
        if (typeof rawStepType !== 'string' || !rawStepType) {
          throw new Error('Invalid worker step or flag');
        }
        stepType = rawStepType;
      } else {
        stepType = inferStepType(ref.modulePath, ref.exportName);
      }

      const flagExpr = stepProps.get('flag');
      if (flagExpr) {
        const rawFlag = read(flagExpr);
        if (typeof rawFlag !== 'string' || !rawFlag) {
          throw new Error('Invalid worker step or flag');
        }
        flag = rawFlag;
      }

      const optionsExpr = stepProps.get('options');
      if (optionsExpr) {
        const rawOptions = read(optionsExpr);
        if (
          !Array.isArray(rawOptions) ||
          rawOptions.some((opt) => typeof opt !== 'string' || !opt)
        ) {
          throw new Error('Invalid worker step options');
        }
        if (rawOptions.length > 0) {
          options = rawOptions as string[];
        }
      }
    }

    if (seen.has(stepType)) throw new Error(`Duplicate worker step: ${stepType}`);
    seen.add(stepType);

    const adapterData: Record<string, StaticData> = {
      modulePath: owner.modulePath,
      exportName: owner.exportName,
    };
    if (flag !== undefined) adapterData.flag = flag;
    if (options !== undefined) adapterData.options = options;

    return {
      kind,
      needs,
      stepType,
      modulePath: ref.modulePath,
      exportName: ref.exportName,
      adapter: adapterData,
    };
  });
};
