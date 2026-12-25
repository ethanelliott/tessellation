import type { SqlQuery } from '@tessellation/orm';

import { sql } from './sql.js';

const DAY = 86_400_000;
const LONGEST = 36_500 * DAY;

export const NOW = sql`cast(systimestamp as timestamp with local time zone)`;

export function inMs(ms: number): SqlQuery {
  return sql`${NOW} + ${lasting(ms)}`;
}

export function msAgo(ms: number): SqlQuery {
  return sql`${NOW} - ${lasting(ms)}`;
}

function lasting(ms: number): SqlQuery {
  return sql`numtodsinterval(${Math.min(ms, LONGEST) / DAY}, 'day')`;
}
