const MAX_TIMER_DELAY = 2 ** 31 - 1;

export function timerDelay(ms: number): number {
  return Math.min(ms, MAX_TIMER_DELAY);
}

export async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  createError: () => Error,
): Promise<T> {
  if (!Number.isFinite(ms)) {
    return promise;
  }

  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(createError()), timerDelay(ms));
    timer.unref();
  });

  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
