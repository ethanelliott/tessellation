import type ts from 'typescript';

import { codemod } from '../codemod/codemod.js';
import type { Source } from '../codemod/source.js';
import {
  type Declared,
  declaredRelations,
  type Target,
} from './declared-relations.js';
import { startWithComments } from './leading-comments.js';

const ORM = '@tessellation/orm';

interface Group {
  readonly scope: ts.Node;
  readonly members: readonly Declared[];
}

function groupsOf(source: Source): Group[] {
  const scopes = new Map<ts.Node, (Declared | undefined)[]>();
  const calls = source
    .imported(ORM, 'relations')
    .flatMap((specifier) => source.callsOf(specifier))
    .toSorted((a, b) => a.getStart() - b.getStart());
  for (const call of calls) {
    const { scope, declared } = declaredRelations(source, call);
    if (scope !== undefined) {
      scopes.set(scope, [...(scopes.get(scope) ?? []), declared]);
    }
  }
  return [...scopes].flatMap(([scope, found]) => {
    const members = found.filter((member) => member !== undefined);
    return members.length === found.length ? [{ scope, members }] : [];
  });
}

function tableNames({ members }: Group): Map<string, string> {
  const names = new Map<string, string>();
  for (const { name, table } of members) {
    names.set(name, name);
    if (table.bare !== undefined) {
      names.set(table.bare, name);
    }
  }
  return names;
}

function sharesTable({ members }: Group): boolean {
  const bare = members.flatMap(({ table }) => table.bare ?? []);
  return new Set(bare).size < bare.length;
}

function isUsedEarly(source: Source, { scope, members }: Group): boolean {
  const { compiler } = source;
  const own = new Set(members.map(({ symbol }) => symbol));
  const targets = new Set<ts.Node>(
    members.flatMap((member) => member.targets.map(({ node }) => node)),
  );
  const last = members[members.length - 1].statement.getEnd();
  const waits = (node: ts.Node): boolean => {
    for (let at = node.parent; at !== scope; at = at.parent) {
      if (compiler.isTypeNode(at) || compiler.isFunctionLike(at)) {
        return true;
      }
    }
    return false;
  };
  return source
    .within(scope, compiler.isIdentifier)
    .some(
      (use) =>
        use.getStart() < last &&
        !targets.has(use) &&
        !members.some(({ declaration }) => declaration.name === use) &&
        own.has(source.symbolOf(use)) &&
        !waits(use),
    );
}

function builderText(
  source: Source,
  { builder, targets }: Declared,
  nameOf: (target: Target) => string,
): string {
  let text = '';
  let position = builder.getStart();
  for (const target of targets) {
    text += source.slice(position, target.node.getStart()) + nameOf(target);
    position = target.node.getEnd();
  }
  return text + source.slice(position, builder.getEnd());
}

function entries(lines: readonly string[]): string {
  return `{\n${lines.map((line) => `    ${line},\n`).join('')}  }`;
}

function groupedStatement(
  source: Source,
  group: Group,
): { text: string; start: number } {
  const { members } = group;
  const names = tableNames(group);
  const quote = members[0].quote;
  const others = new Set<string>();
  const builders = members.map((member) => {
    const text = builderText(source, member, ({ node }) => {
      const name = names.get(node.text) ?? node.text;
      if (!names.has(node.text)) {
        others.add(name);
      }
      return `${quote}${name}${quote}`;
    });
    return `${member.name}: ${text}`;
  });
  const starts = members.map(({ statement }) =>
    startWithComments(source, statement),
  );
  const tables = members.map(({ name, table, statement }, index) => {
    const comments = source
      .slice(starts[index], statement.getStart())
      .replaceAll('\n', '\n    ');
    return `${comments}${name === table.text ? name : `${name}: ${table.text}`}`;
  });
  const exported = members.filter((member) => member.isExported);
  const all = members.map(({ name }) => name).join(', ');
  const together = exported.length === members.length;
  const callee = members[0].callee;
  const statement = `${together ? 'export ' : ''}const { ${all} } = ${callee}(\n  ${entries([...tables, ...others])},\n  ${entries(builders)},\n);`;
  const exports =
    together || exported.length === 0
      ? ''
      : `\nexport { ${exported.map(({ name }) => name).join(', ')} };`;
  return { text: statement + exports, start: starts[starts.length - 1] };
}

function writeGroup(source: Source, group: Group): void {
  const { members } = group;
  const { text, start } = groupedStatement(source, group);
  for (const { statement } of members.slice(0, -1)) {
    const end = statement.getEnd();
    const blank = /^(?:[ \t]*\r?\n)*/.exec(source.slice(end, end + 200))?.[0];
    source.replaceRange(
      startWithComments(source, statement),
      end + (blank?.length ?? 0),
      '',
    );
  }
  source.replaceRange(
    start,
    members[members.length - 1].statement.getEnd(),
    text,
  );
}

export const groupedRelations = codemod(ORM, (source) => {
  for (const group of groupsOf(source)) {
    if (!sharesTable(group) && !isUsedEarly(source, group)) {
      writeGroup(source, group);
    }
  }
});
