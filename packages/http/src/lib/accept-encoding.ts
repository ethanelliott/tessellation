export type Encoding = 'zstd' | 'br' | 'gzip';

export function negotiateEncoding(
  acceptEncoding: string | undefined,
  offered: readonly Encoding[],
): Encoding | undefined {
  if (acceptEncoding === undefined || acceptEncoding === '') {
    return undefined;
  }

  const quality = new Map<string, number>();
  for (const part of acceptEncoding.split(',')) {
    const [name = '', ...params] = part.trim().toLowerCase().split(';');
    const q = params
      .map((param) => param.trim())
      .find((param) => param.startsWith('q='));
    quality.set(name.trim(), q === undefined ? 1 : qualityValue(q.slice(2)));
  }

  let best: Encoding | undefined;
  let bestQuality = 0;
  for (const encoding of offered) {
    const q = quality.get(encoding) ?? quality.get('*') ?? 0;
    if (q > bestQuality) {
      best = encoding;
      bestQuality = q;
    }
  }
  return best;
}

function qualityValue(text: string): number {
  const value = Number(text);
  return Number.isNaN(value) ? 0 : value;
}
