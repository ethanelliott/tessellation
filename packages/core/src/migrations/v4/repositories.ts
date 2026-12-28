import type ts from 'typescript';

import type { Source } from '../codemod/source.js';

const ORM = '@tessellation/orm';

export function isRepository(
  source: Source,
  expression: ts.Expression,
  seen: ReadonlySet<ts.Node> = new Set(),
): boolean {
  const { compiler } = source;
  if (seen.has(expression)) {
    return false;
  }
  if (compiler.isParenthesizedExpression(expression)) {
    return isRepository(source, expression.expression, seen);
  }
  if (compiler.isCallExpression(expression)) {
    return makesRepository(source, expression, seen);
  }
  const declaration = compiler.isPropertyAccessExpression(expression)
    ? source.symbolOf(expression.name)?.valueDeclaration
    : source.symbolOf(expression)?.valueDeclaration;
  return (
    declaration !== undefined &&
    declaresRepository(source, declaration, new Set([...seen, expression]))
  );
}

function makesRepository(
  source: Source,
  { expression, arguments: given }: ts.CallExpression,
  seen: ReadonlySet<ts.Node>,
): boolean {
  const { compiler } = source;
  if (!compiler.isPropertyAccessExpression(expression)) {
    return false;
  }
  if (expression.name.text === 'withDeleted') {
    return (
      given.length === 0 && isRepository(source, expression.expression, seen)
    );
  }
  return (
    expression.name.text === 'from' &&
    given.length === 1 &&
    !compiler.isStringLiteralLike(given[0]) &&
    expression.expression.getText() !== 'Array'
  );
}

function declaresRepository(
  source: Source,
  declaration: ts.Declaration,
  seen: ReadonlySet<ts.Node>,
): boolean {
  const { compiler } = source;
  if (
    !compiler.isVariableDeclaration(declaration) &&
    !compiler.isPropertyDeclaration(declaration) &&
    !compiler.isParameter(declaration)
  ) {
    return false;
  }
  const { type, initializer } = declaration;
  return type === undefined
    ? initializer !== undefined && isRepository(source, initializer, seen)
    : namesRepository(source, type);
}

function namesRepository(source: Source, type: ts.TypeNode): boolean {
  if (!source.compiler.isTypeReferenceNode(type)) {
    return false;
  }
  return source
    .imported(ORM, 'Repository')
    .flatMap((specifier) => source.references(specifier))
    .some((reference) => reference === type.typeName);
}
