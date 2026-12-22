export function encodeParam(
  value: string | number,
  kind: 'param' | 'wildcard',
): string | undefined {
  const text = String(value);
  if (kind === 'param') {
    return text === '' || isDots(text) ? undefined : encodeURIComponent(text);
  }
  const segments = text.split('/');
  return segments.some(isDots)
    ? undefined
    : segments.map(encodeURIComponent).join('/');
}

function isDots(segment: string): boolean {
  return segment === '.' || segment === '..';
}
