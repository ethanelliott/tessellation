export function checkGiven(
  conditions: readonly (readonly [key: string, value: unknown])[],
): void {
  if (
    conditions.length > 0 &&
    conditions.every(([, value]) => value === undefined)
  ) {
    const keys = conditions.map(([key]) => key).join(', ');
    throw new TypeError(
      `A where needs a value for ${keys}, not undefined; leave out what has none.`,
    );
  }
}
