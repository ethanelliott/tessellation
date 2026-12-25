export const UNIQUE_BROKEN = 1;
export const NAME_TAKEN = 955;
export const LOCKED = 54;
export const LOCK_TIMED_OUT = 30_006;
export const DEADLOCK = 60;
export const NOT_SERIALIZABLE = 8177;

const DEEPEST_CAUSE = 5;

export function oracleCode(error: unknown): number | undefined {
  let current = error;
  for (let depth = 0; depth < DEEPEST_CAUSE; depth += 1) {
    if (!(current instanceof Error)) {
      return undefined;
    }
    const code = /^ORA-(\d{5}):/.exec(current.message)?.[1];
    if (code !== undefined) {
      return Number(code);
    }
    current = current.cause;
  }
  return undefined;
}
