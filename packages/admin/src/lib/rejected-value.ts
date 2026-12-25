const REJECTED_VALUE = /^22\w{3}$/;

export function isRejectedValue(error: unknown): error is Error {
  return (
    error instanceof Error &&
    'code' in error &&
    REJECTED_VALUE.test(String(error.code))
  );
}

export async function unlessRejected<R>(
  query: Promise<R>,
  otherwise: () => R,
): Promise<R> {
  try {
    return await query;
  } catch (error) {
    if (isRejectedValue(error)) {
      return otherwise();
    }
    throw error;
  }
}
