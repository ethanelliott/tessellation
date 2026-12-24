export function fill(
  template: string,
  values: Readonly<Record<string, string>>,
): string {
  return template.replace(/__([A-Z_]+)__/g, (match, key: string) =>
    Object.hasOwn(values, key) ? values[key] : match,
  );
}
