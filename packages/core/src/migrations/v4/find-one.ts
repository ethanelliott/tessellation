import type ts from 'typescript';

import { codemod } from '../codemod/codemod.js';
import type { Source } from '../codemod/source.js';
import { isRepository } from './repositories.js';

const COMMENT = /\/[/*]/;
const OPTIONS = new Set([
  'forUpdate',
  'offset',
  'orderBy',
  'select',
  'where',
  'with',
]);

type Option = ts.PropertyAssignment | ts.ShorthandPropertyAssignment;

interface OptionsLiteral {
  readonly literal: ts.ObjectLiteralExpression;
  readonly options: readonly Option[];
}

function writtenOptions(
  { compiler }: Source,
  call: ts.CallExpression,
): OptionsLiteral | undefined {
  const [literal, ...others] = call.arguments;
  if (
    call.arguments.length === 0 ||
    others.length > 0 ||
    !compiler.isObjectLiteralExpression(literal)
  ) {
    return undefined;
  }
  const options = literal.properties.filter(
    (property) =>
      compiler.isPropertyAssignment(property) ||
      compiler.isShorthandPropertyAssignment(property),
  );
  const understood =
    options.length > 0 &&
    options.length === literal.properties.length &&
    options.every(({ name }) => OPTIONS.has(name.getText()));
  return understood ? { literal, options } : undefined;
}

function valueOf({ compiler }: Source, option: Option): ts.Node {
  return compiler.isPropertyAssignment(option)
    ? option.initializer
    : option.name;
}

function takeOnly(
  source: Source,
  literal: ts.ObjectLiteralExpression,
  value: ts.Node,
): void {
  const before = [literal.getStart(), value.getStart()] as const;
  const after = [value.getEnd(), literal.getEnd()] as const;
  if (COMMENT.test(source.slice(...before) + source.slice(...after))) {
    return;
  }
  source.replaceRange(...before, '');
  source.replaceRange(...after, '');
}

function takeFirst(
  source: Source,
  literal: ts.ObjectLiteralExpression,
  value: ts.Node,
): void {
  const start = literal.getStart();
  const comma = value.getEnd();
  if (
    COMMENT.test(source.slice(start, value.getStart())) ||
    source.slice(comma, comma + 1) !== ','
  ) {
    return;
  }
  source.replaceRange(start, value.getStart(), '');
  source.replaceRange(comma, comma + 1, ', {');
}

function takeLater(
  source: Source,
  { literal, options }: OptionsLiteral,
  where: Option,
): void {
  const value = valueOf(source, where).getText();
  const start = options[options.indexOf(where) - 1].getEnd();
  if (
    value.includes('findOne') ||
    COMMENT.test(source.slice(start, where.getStart()))
  ) {
    return;
  }
  source.insertBefore(literal, `${value}, `);
  source.replaceRange(start, where.getEnd(), '');
}

function takeWhere(source: Source, written: OptionsLiteral): void {
  const { literal, options } = written;
  const where = options.find(({ name }) => name.getText() === 'where');
  if (where === undefined) {
    source.insertBefore(literal, '{}, ');
  } else if (options.length === 1) {
    takeOnly(source, literal, valueOf(source, where));
  } else if (where === options[0]) {
    takeFirst(source, literal, valueOf(source, where));
  } else {
    takeLater(source, written, where);
  }
}

function takeKept(source: Source, call: ts.CallExpression): void {
  const { compiler } = source;
  const [options, ...others] = call.arguments;
  if (
    call.arguments.length === 0 ||
    others.length > 0 ||
    !compiler.isIdentifier(options)
  ) {
    return;
  }
  const kept = source.symbolOf(options)?.valueDeclaration;
  if (
    kept === undefined ||
    !compiler.isVariableDeclaration(kept) ||
    kept.type !== undefined ||
    (kept.parent.flags & compiler.NodeFlags.Const) === 0 ||
    kept.initializer === undefined
  ) {
    return;
  }
  const literal = compiler.isAsExpression(kept.initializer)
    ? kept.initializer.expression
    : kept.initializer;
  const names = compiler.isObjectLiteralExpression(literal)
    ? literal.properties.map((property) => property.name?.getText())
    : [];
  if (names.length !== 1 || names[0] !== 'where') {
    return;
  }
  source.insertAfter(options, '.where');
}

export const findOneConditions = codemod('@tessellation/', (source) => {
  const { compiler } = source;
  for (const call of source.nodes(compiler.isCallExpression)) {
    const { expression } = call;
    if (
      compiler.isPropertyAccessExpression(expression) &&
      expression.name.text === 'findOne' &&
      isRepository(source, expression.expression)
    ) {
      const written = writtenOptions(source, call);
      if (written === undefined) {
        takeKept(source, call);
      } else {
        takeWhere(source, written);
      }
    }
  }
});
