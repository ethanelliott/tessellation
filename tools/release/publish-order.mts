export interface Publishable {
  readonly name: string;
  readonly needs: readonly string[];
}

export function publishWaves<T extends Publishable>(
  packages: readonly T[],
): T[][] {
  const waves: T[][] = [];
  let waiting = [...packages];
  while (waiting.length > 0) {
    const names = new Set(waiting.map(({ name }) => name));
    const isReady = ({ needs }: T): boolean =>
      !needs.some((need) => names.has(need));
    const wave = waiting.filter(isReady);
    if (wave.length === 0) {
      throw new Error(
        `These packages depend on each other: ${[...names].join(', ')}.`,
      );
    }
    waves.push(wave);
    waiting = waiting.filter((candidate) => !isReady(candidate));
  }
  return waves;
}
