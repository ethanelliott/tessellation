export function appendVary(
  headers: Record<string, string>,
  value: string,
): void {
  const existing = headers['vary'] as string | undefined;
  if (existing === undefined || existing === '') {
    headers['vary'] = value;
  } else if (
    existing !== '*' &&
    !existing
      .toLowerCase()
      .split(/\s*,\s*/)
      .includes(value.toLowerCase())
  ) {
    headers['vary'] = `${existing}, ${value}`;
  }
}
