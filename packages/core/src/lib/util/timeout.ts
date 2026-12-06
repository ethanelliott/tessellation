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
