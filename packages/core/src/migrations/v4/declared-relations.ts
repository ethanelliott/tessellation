import type ts from 'typescript';

import type { Source } from '../codemod/source.js';

const TARGETS = new Map([
  ['one', 1],
  ['many', 1],
  ['manyToMany', 2],
]);

export interface Target {
  readonly node: ts.Identifier;
}

interface TableGiven {
  readonly text: string;
  readonly bare: string | undefined;
}

export interface Declared {
  readonly name: string;
  readonly symbol: ts.Symbol | undefined;
  readonly declaration: ts.VariableDeclaration;
  readonly statement: ts.VariableStatement;
  readonly isExported: boolean;
  readonly callee: string;
  readonly quote: string;
  readonly table: TableGiven;
  readonly builder: ts.ArrowFunction;
  readonly targets: readonly Target[];
}

interface Found {
  readonly scope?: ts.Node;
  readonly declared?: Declared;
}

export function declaredRelations(
  source: Source,
  call: ts.CallExpression,
): Found {
  const { compiler } = source;
  const [table, builder] = call.arguments;
  if (call.arguments.length !== 2 || !compiler.isArrowFunction(builder)) {
    return {};
  }
  const scope = scopeOf(source, call);
  const declaration = call.parent;
  if (!compiler.isVariableDeclaration(declaration)) {
    return { scope };
  }
  const statement = declaration.parent.parent;
  const targets = targetsOf(source, builder);
  if (
    !compiler.isVariableStatement(statement) ||
    !compiler.isIdentifier(declaration.name) ||
    !isPlain(source, declaration, statement) ||
    targets === undefined
  ) {
    return { scope };
  }
  return {
    scope,
    declared: {
      name: declaration.name.text,
      symbol: source.symbolOf(declaration.name),
      declaration,
      statement,
      isExported: statement.modifiers !== undefined,
      callee: call.expression.getText(),
      quote: quoteOf(source),
      table: {
        text: table.getText(),
        bare: compiler.isIdentifier(table) ? table.text : undefined,
      },
      builder,
      targets,
    },
  };
}

function scopeOf({ compiler }: Source, call: ts.Node): ts.Node {
  let scope = call.parent;
  while (!compiler.isSourceFile(scope) && !compiler.isBlock(scope)) {
    scope = scope.parent;
  }
  return scope;
}

function isPlain(
  { compiler }: Source,
  { type }: ts.VariableDeclaration,
  { declarationList, modifiers }: ts.VariableStatement,
): boolean {
  return (
    type === undefined &&
    declarationList.declarations.length === 1 &&
    (declarationList.flags & compiler.NodeFlags.Const) !== 0 &&
    (modifiers ?? []).every(
      ({ kind }) => kind === compiler.SyntaxKind.ExportKeyword,
    )
  );
}

function targetsOf(
  source: Source,
  builder: ts.ArrowFunction,
): Target[] | undefined {
  const { compiler } = source;
  const [parameter, ...others] = builder.parameters;
  if (builder.parameters.length === 0) {
    return [];
  }
  if (others.length > 0 || !compiler.isIdentifier(parameter.name)) {
    return undefined;
  }
  const symbol = source.symbolOf(parameter.name);
  const targets: Target[] = [];
  for (const use of source.within(builder.body, compiler.isIdentifier)) {
    if (source.symbolOf(use) !== symbol) {
      continue;
    }
    const named = targetsNamed(source, use);
    if (named === undefined) {
      return undefined;
    }
    targets.push(...named);
  }
  return targets;
}

function targetsNamed(
  { compiler }: Source,
  { parent }: ts.Identifier,
): Target[] | undefined {
  if (
    !compiler.isPropertyAccessExpression(parent) ||
    !compiler.isCallExpression(parent.parent) ||
    parent.parent.expression !== parent
  ) {
    return undefined;
  }
  const count = TARGETS.get(parent.name.text);
  const given = parent.parent.arguments.slice(0, count);
  const targets = given.filter(compiler.isIdentifier);
  return count === undefined || targets.length < count
    ? undefined
    : targets.map((node) => ({ node }));
}

function quoteOf(source: Source): string {
  const [literal] = source.nodes(source.compiler.isStringLiteral);
  return literal.getText().charAt(0);
}
