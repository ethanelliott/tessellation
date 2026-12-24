import type { SqlQuery } from '@tessellation/orm';
import type { SearchTerms, TextSearch } from '@tessellation/orm/dialect';

import { sql } from '../sql.js';

interface Term {
  readonly text: string;
  readonly wanted: boolean;
}

const TOKENS = /-?"[^"]*"|\S+/g;

function termsOf(text: string): Term[][] {
  const groups: Term[][] = [[]];
  for (const [token] of text.matchAll(TOKENS)) {
    if (token.toLowerCase() === 'or') {
      groups.push([]);
      continue;
    }
    const words = token.replace(/^-/, '').replaceAll('"', '').trim();
    if (/[\p{L}\p{N}]/u.test(words)) {
      groups.at(-1)?.push({ text: words, wanted: !token.startsWith('-') });
    }
  }
  return groups.filter((group) => group.length > 0);
}

function holds(column: SqlQuery, text: string): SqlQuery {
  const pattern = `%${text.replaceAll(/[\\%_]/g, String.raw`\$&`)}%`;
  return sql`coalesce(${column}, '') like ${pattern} escape '\\'`;
}

function joined(parts: readonly SqlQuery[], separator: string): SqlQuery {
  return sql`(${sql.join(parts, sql.unsafe(separator))})`;
}

export function search(
  columns: readonly SqlQuery[],
  { text }: TextSearch,
): SearchTerms<SqlQuery> {
  const groups = termsOf(text);
  if (groups.length === 0) {
    return { matches: sql`1 = 0`, rank: sql`null` };
  }
  const anywhere = (term: Term): SqlQuery => {
    const found = joined(
      columns.map((column) => holds(column, term.text)),
      ' or ',
    );
    return term.wanted ? found : sql`not ${found}`;
  };
  const score = groups
    .flat()
    .filter(({ wanted }) => wanted)
    .flatMap((term) =>
      columns.map(
        (column, index) =>
          sql`(${holds(column, term.text)}) * ${sql.unsafe(String(2 ** (columns.length - index)))}`,
      ),
    );
  return {
    matches: joined(
      groups.map((group) => joined(group.map(anywhere), ' and ')),
      ' or ',
    ),
    rank: score.length === 0 ? sql`null` : joined(score, ' + '),
  };
}
