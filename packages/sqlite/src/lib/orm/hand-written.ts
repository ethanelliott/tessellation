import {
  type HandWrittenConstraint,
  type HandWrittenParts,
  isManagedCheck,
} from '@tessellation/orm/dialect';

import { quote } from './columns.js';

const TOKEN =
  /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|[\w$\u0080-\uFFFF]+|\S/g;
const TABLE_CONSTRAINT = /^(?:constraint|primary|unique|check|foreign)$/i;

interface Token {
  readonly text: string;
  readonly start: number;
  readonly end: number;
  readonly depth: number;
}

export function handWrittenIn(
  definition: string,
): Omit<HandWrittenParts, 'statements'> {
  const tokens = tokensOf(definition);
  const open = tokens.findIndex(({ text }) => text === '(');
  const close = closing(tokens, open);
  const items = split(tokens.slice(open + 1, close));
  return {
    constraints: items.flatMap((item) => constraintsOf(definition, item)),
    collations: new Map(items.flatMap(collationOf)),
    options: definition.slice(tokens.at(close)?.end).trim(),
  };
}

function tokensOf(definition: string): Token[] {
  const tokens: Token[] = [];
  let depth = 0;
  for (const { 0: text, index: start } of definition.matchAll(TOKEN)) {
    if (/^(?:--|\/\*)/.test(text)) {
      continue;
    }
    depth -= text === ')' ? 1 : 0;
    tokens.push({ text, start, end: start + text.length, depth });
    depth += text === '(' ? 1 : 0;
  }
  return tokens;
}

function closing(tokens: readonly Token[], open: number): number {
  const depth = tokens.at(open)?.depth;
  return tokens.findIndex(
    (token, index) =>
      index > open && token.text === ')' && token.depth === depth,
  );
}

function split(tokens: readonly Token[]): Token[][] {
  const items: Token[][] = [[]];
  for (const token of tokens) {
    if (token.text === ',' && token.depth === 1) {
      items.push([]);
    } else {
      items.at(-1)?.push(token);
    }
  }
  return items;
}

function columnOf(item: readonly Token[]): string | undefined {
  const first = item.at(0);
  return first === undefined || TABLE_CONSTRAINT.test(first.text)
    ? undefined
    : nameIn(first.text);
}

function nameIn(text: string): string {
  const [mark] = text;
  if (mark === '[') {
    return text.slice(1, -1);
  }
  return mark === '"' || mark === '`' || mark === "'"
    ? text.slice(1, -1).replaceAll(mark + mark, mark)
    : text;
}

function isWord(token: Token | undefined, word: string): boolean {
  return token?.depth === 1 && token.text.toLowerCase() === word;
}

function collationOf(item: readonly Token[]): [string, string][] {
  const column = columnOf(item);
  const at = item.findIndex((token) => isWord(token, 'collate'));
  const collation = item.at(at + 1);
  return column === undefined || at === -1 || collation === undefined
    ? []
    : [[column, collation.text]];
}

function constraintsOf(
  definition: string,
  item: readonly Token[],
): HandWrittenConstraint[] {
  const column = columnOf(item);
  return item.flatMap((token, at) => {
    const kind = ['check', 'unique'].find((word) => isWord(token, word));
    const name = isWord(item[at - 2], 'constraint')
      ? nameIn(item[at - 1].text)
      : undefined;
    if (kind === undefined || (name !== undefined && isManagedCheck(name))) {
      return [];
    }
    const start = name === undefined ? '' : `constraint ${quote(name)} `;
    const rest = item.slice(at + 1);
    const end = rest[0]?.text === '(' ? closing(rest, 0) + 1 : 0;
    const subject =
      end === 0
        ? `(${quote(column ?? '')})`
        : definition.slice(rest[0].start, rest[end - 1].end);
    return [
      {
        column,
        definition: `${start}${kind} ${subject}${conflictOf(rest.slice(end))}`,
      },
    ];
  });
}

function conflictOf(rest: readonly Token[]): string {
  return isWord(rest[0], 'on') && isWord(rest[1], 'conflict')
    ? ` on conflict ${rest[2].text}`
    : '';
}
