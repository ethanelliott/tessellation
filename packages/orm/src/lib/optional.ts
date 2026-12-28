import { Condition } from './comparison.js';

const ABSENT = new Condition<never>('absent', []);

/** A condition that `optional()` left out. It fits any column, relation or key. */
export type Absent = Condition<never>;

/**
 * Leaves a condition out of a `where` when its value is undefined, for filters
 * that a client may or may not send. Without it, undefined is refused: a value
 * that went missing by mistake must not show more rows than were asked for.
 *
 * The second argument makes the condition from the value.
 *
 * ```ts
 * await db.from(recipes).find({
 *   where: {
 *     authorId: optional(query.author),
 *     name: optional(query.q, includes),
 *     servings: optional(query.minServings, gte),
 *   },
 * });
 * ```
 */
export function optional<T>(value: T | undefined): T | Absent;
export function optional<T, C>(
  value: T | undefined,
  condition: (value: T) => C,
): C | Absent;
export function optional(
  value: unknown,
  condition: (value: unknown) => unknown = (given) => given,
): unknown {
  return value === undefined ? ABSENT : condition(value);
}

export function isAbsent(value: unknown): boolean {
  return value === ABSENT;
}
