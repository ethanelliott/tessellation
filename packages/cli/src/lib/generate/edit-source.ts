const NOT_CODE =
  /\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g;

/** The source with comments blanked and strings masked, every character still in its place. */
function codeOf(source: string): string {
  return source.replace(NOT_CODE, (text) =>
    text.replace(/[^\n]/g, text.startsWith('/') ? ' ' : '_'),
  );
}

function closingOf(code: string, open: number): number | undefined {
  let depth = 0;
  for (let index = open; index < code.length; index += 1) {
    if ('([{'.includes(code.charAt(index))) {
      depth += 1;
    } else if (')]}'.includes(code.charAt(index))) {
      depth -= 1;
      if (depth === 0) {
        return index;
      }
    }
  }
  return undefined;
}

/**
 * Adds an item to the end of the list whose opening bracket `opening` ends
 * with. Undefined when the source has no such list.
 */
export function addItem(
  source: string,
  opening: RegExp,
  item: string,
): string | undefined {
  const code = codeOf(source);
  const found = opening.exec(code);
  if (found === null) {
    return undefined;
  }
  const start = found.index + found[0].length;
  const close = closingOf(code, start - 1);
  if (close === undefined) {
    return undefined;
  }
  const items = code.slice(start, close).trimEnd();
  const end = start + items.length;
  const before = source.slice(0, end);
  if (!source.slice(end, close).includes('\n')) {
    return `${before}${separator(items)}${item}${source.slice(end)}`;
  }
  const lineBreak = source.lastIndexOf('\n', close);
  const indent = /^[ \t]*/.exec(source.slice(lineBreak + 1))?.[0] ?? '';
  const comma = items === '' || items.endsWith(',') ? '' : ',';
  return `${before}${comma}${source.slice(end, lineBreak)}\n${indent}  ${item},${source.slice(lineBreak)}`;
}

function separator(items: string): string {
  if (items.trim() === '') {
    return '';
  }
  return items.endsWith(',') ? ' ' : ', ';
}

export function addImport(
  source: string,
  module: string,
  names: readonly string[],
): string {
  const existing = [
    ...source.matchAll(/^import \{([^}]*)\} from ['"]([^'"]*)['"]/gm),
  ].find(([, , from]) => from === module);
  if (existing !== undefined) {
    const [statement, list = ''] = existing;
    const imported = list
      .split(',')
      .map((name) => name.trim())
      .filter((name) => name !== '');
    return source.replace(statement, () =>
      importOf(module, [...new Set([...imported, ...names])]),
    );
  }
  const line = `${importOf(module, names)};\n`;
  if (!module.startsWith('.')) {
    return `${line}${source}`;
  }
  const last = [
    ...source.matchAll(/^import [^;]*?from ['"]([^'"]+)['"];?\n/gm),
  ].at(-1);
  if (last === undefined) {
    return `${line}\n${source}`;
  }
  const at = last.index + last[0].length;
  const gap = last[1].startsWith('.') ? '' : '\n';
  return `${source.slice(0, at)}${gap}${line}${source.slice(at)}`;
}

export function importOf(module: string, names: readonly string[]): string {
  const sorted = names.toSorted((a, b) =>
    importedName(a).localeCompare(importedName(b)),
  );
  const line = `import { ${sorted.join(', ')} } from '${module}'`;
  return line.length < 80
    ? line
    : `import {\n${sorted.map((name) => `  ${name},\n`).join('')}} from '${module}'`;
}

function importedName(specifier: string): string {
  return specifier.replace(/^type /, '');
}
