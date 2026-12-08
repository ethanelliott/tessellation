export function mergeVary(existing: string | undefined, value: string): string {
  if (existing === undefined || existing === '') {
    return value;
  }
  const listed = existing.toLowerCase().split(/\s*,\s*/);
  if (existing === '*' || listed.includes(value.toLowerCase())) {
    return existing;
  }
  return `${existing}, ${value}`;
}
