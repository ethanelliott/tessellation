const TIMED = /^~(\d+)~/;

export interface CachedValue {
  readonly value: unknown;
  readonly stale: boolean;
}

export function encodeCached(
  value: unknown,
  staleAt: number | undefined,
): string {
  const text = JSON.stringify(value);
  return staleAt === undefined ? text : `~${staleAt}~${text}`;
}

export function decodeCached(text: string): CachedValue {
  const timed = TIMED.exec(text);
  return timed === null
    ? { value: JSON.parse(text), stale: false }
    : {
        value: JSON.parse(text.slice(timed[0].length)),
        stale: Number(timed[1]) <= Date.now(),
      };
}
