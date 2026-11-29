/**
 * Resolves or rejects like `promise`, unless `ms` passes first, in which case
 * it rejects with `createError()`. A non-finite `ms` disables the timeout.
 * The timer does not keep the process alive.
 */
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
    timer = setTimeout(() => reject(createError()), ms);
    timer.unref();
  });

  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
