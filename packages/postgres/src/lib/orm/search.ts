import type { SqlQuery } from '@tessellation/orm';
import type { SearchTerms, TextSearch } from '@tessellation/orm/dialect';

import { sql } from '../sql.js';
import { quote, quoteText } from './schema-dialect.js';

const WEIGHTS = ['A', 'B', 'C', 'D'];

function searchVector(columns: readonly string[], language: string): string {
  return columns
    .map(
      (column, index) =>
        `setweight(to_tsvector(${quoteText(language)}, coalesce(${column}, '')), '${WEIGHTS[index]}')`,
    )
    .join(' || ');
}

export function searchIndex(
  columns: readonly string[],
  language: string,
): { method: string; expression: string } {
  return {
    method: 'gin',
    expression: searchVector(columns.map(quote), language),
  };
}

export function search(
  columns: readonly SqlQuery[],
  { text, language }: TextSearch,
): SearchTerms<SqlQuery> {
  const vector = sql.unsafe(
    searchVector(
      columns.map((column) => column.text),
      language,
    ),
  );
  const query = sql`websearch_to_tsquery(${sql.unsafe(quoteText(language))}, ${text})`;
  return {
    matches: sql`(${vector}) @@ ${query}`,
    rank: sql`ts_rank(${vector}, ${query})`,
  };
}
