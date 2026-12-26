import type { SearchTerms, SqlFragment, SqlTag } from './dialect.js';

interface Term {
  readonly text: string;
  readonly wanted: boolean;
}

const TOKENS = /-?"[^"]*"|\S+/g;
const MOST_WORDS = 32;
const LONGEST_TEXT = 256;

function termsOf(text: string): Term[][] {
  const groups: Term[][] = [[]];
  let count = 0;
  for (const [token] of text.slice(0, LONGEST_TEXT).matchAll(TOKENS)) {
    if (count === MOST_WORDS) {
      break;
    }
    if (token.toLowerCase() === 'or') {
      groups.push([]);
      continue;
    }
    const words = token.replace(/^-/, '').replaceAll('"', '').trim();
    if (/[\p{L}\p{N}]/u.test(words)) {
      groups.at(-1)?.push({ text: words, wanted: !token.startsWith('-') });
      count += 1;
    }
  }
  return groups.filter((group) => group.length > 0);
}

/**
 * Searches columns for the words someone typed, wherever they are in a word
 * and ignoring case, for databases without a text search of their own. Takes
 * `"a phrase"`, `-without` and `or`. Only the first 32 words within the first
 * 256 characters count, since each one reads every row.
 */
export function wordSearch<Q extends SqlFragment>(
  sql: SqlTag<Q>,
  columns: readonly Q[],
  text: string,
): SearchTerms<Q> {
  const holds = (column: Q, words: string): Q => {
    const pattern = `%${words.replaceAll(/[\\%_]/g, String.raw`\$&`)}%`;
    return sql`(${column} is not null and lower(${column}) like lower(${pattern}) escape '\\')`;
  };
  const joined = (parts: readonly Q[], separator: string): Q =>
    sql`(${sql.join(parts, sql.unsafe(separator))})`;
  const groups = termsOf(text);
  if (groups.length === 0) {
    return { matches: sql`1 = 0`, rank: sql`null` };
  }
  const anywhere = (term: Term): Q => {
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
          sql`case when ${holds(column, term.text)} then ${sql.unsafe(String(2 ** (columns.length - index)))} else 0 end`,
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
