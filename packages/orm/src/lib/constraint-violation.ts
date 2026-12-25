/** The rule of the database that a write broke, as `constraintViolation()` tells it. */
export interface ConstraintViolation {
  /**
   * `unique` for a value that another row has, `reference` for a row that points
   * at none or that others still point at, `required` for null where it is not
   * allowed, and `check` for a `check()` that fails.
   */
  readonly kind: 'unique' | 'reference' | 'required' | 'check';
  /** The names of the columns in the database, when it says. */
  readonly columns: readonly string[];
  /**
   * The constraint's name, when the database says. SQLite does for `check`
   * alone. It contains the name given to `check()` or `.named()`.
   */
  readonly constraint: string | undefined;
}

type Kind = ConstraintViolation['kind'];

const POSTGRES = new Map<unknown, Kind>([
  ['23505', 'unique'],
  ['23P01', 'unique'],
  ['23503', 'reference'],
  ['23001', 'reference'],
  ['23502', 'required'],
  ['23514', 'check'],
]);

const SQLITE = new Map<unknown, Kind>([
  [2067, 'unique'],
  [1555, 'unique'],
  [2579, 'unique'],
  [787, 'reference'],
  [1811, 'reference'],
  [1299, 'required'],
  [275, 'check'],
]);

const ORACLE = new Map<unknown, Kind>([
  [1, 'unique'],
  [2291, 'reference'],
  [2292, 'reference'],
  [1400, 'required'],
  [1407, 'required'],
  [2290, 'check'],
]);

const DEEPEST_CAUSE = 10;

/**
 * Which rule of the database an error is about, or undefined for any other
 * error. It reads the errors of PostgreSQL, SQLite and Oracle, also as the
 * `cause` of another.
 *
 * ```ts
 * try {
 *   await db.from(users).insert({ email });
 * } catch (error) {
 *   if (constraintViolation(error)?.kind === 'unique') {
 *     throw conflict('This address has an account already.');
 *   }
 *   throw error;
 * }
 * ```
 */
export function constraintViolation(
  error: unknown,
): ConstraintViolation | undefined {
  let current = error;
  for (let depth = 0; depth < DEEPEST_CAUSE; depth += 1) {
    if (!(current instanceof Error)) {
      return undefined;
    }
    const found =
      fromPostgres(current) ?? fromSqlite(current) ?? fromOracle(current);
    if (found !== undefined) {
      return found;
    }
    current = current.cause;
  }
  return undefined;
}

function fromPostgres(error: Error): ConstraintViolation | undefined {
  const kind = POSTGRES.get(field(error, 'code'));
  if (kind === undefined) {
    return undefined;
  }
  const column = textField(error, 'column');
  const [, keys = ''] =
    /^Key \((.+?)\)=/.exec(textField(error, 'detail') ?? '') ?? [];
  return {
    kind,
    columns: column === undefined ? names(keys) : [column],
    constraint: textField(error, 'constraint'),
  };
}

function fromSqlite(error: Error): ConstraintViolation | undefined {
  const kind = SQLITE.get(field(error, 'errcode'));
  if (kind === undefined) {
    return undefined;
  }
  const [, about = ''] = /constraint failed: (.+)$/.exec(error.message) ?? [];
  return kind === 'check'
    ? { kind, columns: [], constraint: about }
    : {
        kind,
        columns: about.startsWith('index ')
          ? []
          : names(about).map((name) => name.replace(/^.*\./, '')),
        constraint: undefined,
      };
}

function fromOracle(error: Error): ConstraintViolation | undefined {
  const code = /^ORA-(\d{5}):/.exec(error.message)?.[1];
  const kind = code === undefined ? undefined : ORACLE.get(Number(code));
  if (kind === undefined) {
    return undefined;
  }
  const [, about = ''] = /\((.+?)\)/.exec(error.message) ?? [];
  const name = about.split('.').at(-1)?.replaceAll('"', '') ?? '';
  const [, columns = ''] = / columns \((.+?)\)/.exec(error.message) ?? [];
  return kind === 'required'
    ? { kind, columns: [folded(name)], constraint: undefined }
    : { kind, columns: names(columns).map(folded), constraint: folded(name) };
}

function folded(name: string): string {
  return /^[A-Z][A-Z0-9_$#]*$/.test(name) ? name.toLowerCase() : name;
}

function names(list: string): string[] {
  return list === ''
    ? []
    : list.split(', ').map((name) => name.replaceAll('"', ''));
}

function field(error: Error, name: string): unknown {
  return name in error ? Reflect.get(error, name) : undefined;
}

function textField(error: Error, name: string): string | undefined {
  const value = field(error, name);
  return typeof value === 'string' ? value : undefined;
}
