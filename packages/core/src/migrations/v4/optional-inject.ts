import type ts from 'typescript';

import { codemod } from '../codemod/codemod.js';
import { namesProperty } from '../codemod/names.js';
import type { Source } from '../codemod/source.js';

const CORE = '@tessellation/core';

type Held = ts.PropertyDeclaration | ts.VariableDeclaration;

function asksOptionally(
  { compiler }: Source,
  options: ts.Expression | undefined,
): boolean {
  return (
    options !== undefined &&
    compiler.isObjectLiteralExpression(options) &&
    options.properties.some(
      (property) =>
        compiler.isPropertyAssignment(property) &&
        property.name.getText() === 'optional' &&
        property.initializer.kind === compiler.SyntaxKind.TrueKeyword,
    )
  );
}

function optionalCalls(source: Source): ts.CallExpression[] {
  const { compiler } = source;
  const injected = source
    .imported(CORE, 'inject')
    .flatMap((specifier) => source.callsOf(specifier));
  const got = source
    .nodes(compiler.isCallExpression)
    .filter(
      ({ expression, arguments: given }) =>
        given.length === 2 &&
        compiler.isPropertyAccessExpression(expression) &&
        expression.name.text === 'get',
    );
  return [...injected, ...got].filter((call) =>
    asksOptionally(source, call.arguments.at(1)),
  );
}

function isNull({ compiler }: Source, node: ts.Node): boolean {
  return node.kind === compiler.SyntaxKind.NullKeyword;
}

function operandTreatsAlike(
  source: Source,
  node: ts.Node,
  binary: ts.BinaryExpression,
): boolean {
  const { SyntaxKind } = source.compiler;
  const { left, right, operatorToken } = binary;
  const isLeft = left === node;
  switch (operatorToken.kind) {
    case SyntaxKind.QuestionQuestionToken:
    case SyntaxKind.BarBarToken:
      return isLeft || treatsAlike(source, binary);
    case SyntaxKind.AmpersandAmpersandToken:
      return treatsAlike(source, binary);
    case SyntaxKind.EqualsEqualsToken:
    case SyntaxKind.ExclamationEqualsToken:
      return isNull(source, isLeft ? right : left);
    default:
      return false;
  }
}

function treatsAlike(source: Source, node: ts.Node): boolean {
  const { compiler } = source;
  const { parent } = node;
  if (compiler.isParenthesizedExpression(parent)) {
    return treatsAlike(source, parent);
  }
  if (compiler.isBinaryExpression(parent)) {
    return operandTreatsAlike(source, node, parent);
  }
  if (
    compiler.isPropertyAccessExpression(parent) ||
    compiler.isElementAccessExpression(parent) ||
    compiler.isCallExpression(parent)
  ) {
    return parent.expression === node && parent.questionDotToken !== undefined;
  }
  if (compiler.isIfStatement(parent) || compiler.isWhileStatement(parent)) {
    return true;
  }
  if (compiler.isConditionalExpression(parent)) {
    return parent.condition === node || treatsAlike(source, parent);
  }
  return (
    compiler.isExpressionStatement(parent) ||
    compiler.isNonNullExpression(parent) ||
    (compiler.isPrefixUnaryExpression(parent) &&
      parent.operator === compiler.SyntaxKind.ExclamationToken) ||
    (isHeld(source, parent) && isUsedAlike(source, parent))
  );
}

function isHeld({ compiler }: Source, node: ts.Node): node is Held {
  if (compiler.isVariableDeclaration(node)) {
    const statement = node.parent.parent;
    return (
      node.type === undefined &&
      compiler.isIdentifier(node.name) &&
      compiler.isVariableStatement(statement) &&
      statement.modifiers === undefined
    );
  }
  return (
    compiler.isPropertyDeclaration(node) &&
    node.type === undefined &&
    (compiler.isPrivateIdentifier(node.name) ||
      node.modifiers?.some(
        ({ kind }) => kind === compiler.SyntaxKind.PrivateKeyword,
      ) === true)
  );
}

function isUsedAlike(source: Source, held: Held): boolean {
  const { compiler } = source;
  const symbol = source.symbolOf(held.name);
  const uses = source.nodes(
    (node): node is ts.Identifier | ts.PrivateIdentifier =>
      (compiler.isIdentifier(node) || compiler.isPrivateIdentifier(node)) &&
      node.text === held.name.getText() &&
      node !== held.name,
  );
  return uses.every((use) => {
    if (
      compiler.isBindingElement(use.parent) ||
      (compiler.isIdentifier(use) && namesProperty(compiler, use))
    ) {
      return false;
    }
    if (source.symbolOf(use) !== symbol) {
      return true;
    }
    return treatsAlike(
      source,
      compiler.isPropertyAccessExpression(use.parent) && use.parent.name === use
        ? use.parent
        : use,
    );
  });
}

function standsAlone({ compiler }: Source, call: ts.CallExpression): boolean {
  const { parent } = call;
  if (compiler.isCallExpression(parent)) {
    return parent.expression !== call;
  }
  return [
    compiler.isArrayLiteralExpression,
    compiler.isArrowFunction,
    compiler.isParenthesizedExpression,
    compiler.isPropertyAssignment,
    compiler.isPropertyDeclaration,
    compiler.isReturnStatement,
    compiler.isTemplateSpan,
    compiler.isVariableDeclaration,
  ].some((matches) => matches(parent));
}

export const optionalInject = codemod(CORE, (source) => {
  for (const call of optionalCalls(source)) {
    if (treatsAlike(source, call)) {
      continue;
    }
    const alone = standsAlone(source, call);
    source.insertBefore(call, alone ? '' : '(');
    source.insertAfter(call, alone ? ' ?? null' : ' ?? null)');
  }
});
