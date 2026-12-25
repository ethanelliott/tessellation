export function quote(name: string): string {
  if (name === '' || name.includes('"') || name.includes('\0')) {
    throw new TypeError(
      `Oracle has no names that are empty or hold quotes, such as ${JSON.stringify(name)}.`,
    );
  }
  if (/^[A-Z][A-Z0-9_$#]*$/.test(name)) {
    throw new TypeError(
      `Write ${name} as ${name.toLowerCase()}: a name in lower case is the one Oracle keeps in upper case, as in SQL without quotes.`,
    );
  }
  return `"${/^[a-z][a-z0-9_$#]*$/.test(name) ? name.toUpperCase() : name}"`;
}

export function nameOf(stored: string): string {
  return /^[A-Z][A-Z0-9_$#]*$/.test(stored) ? stored.toLowerCase() : stored;
}

export function withQuotedNames(sql: string): string {
  return sql.replaceAll(
    /'(?:[^']|'')*'|"([a-z][a-z0-9_$#]*)"/g,
    (token, name?: string) => (name === undefined ? token : quote(name)),
  );
}

export function quoteText(text: string): string {
  return `'${text.replaceAll("'", "''")}'`;
}
