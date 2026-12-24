/** A rule every row of a table must pass, made by `check()`. */
export interface CheckDefinition {
  readonly name: string;
  readonly condition: string;
}

/**
 * A rule the database holds every row to, for a table's `checks` option.
 * `condition` is SQL, with column names from the columns the option is given:
 * `` check('positive', `${c.servings.sql} > 0`) ``. A null result passes.
 */
export function check(name: string, condition: string): CheckDefinition {
  return { name, condition };
}
