import type { MarkdownOptions } from 'vitepress';

type CodeTransformer = NonNullable<MarkdownOptions['codeTransformers']>[number];

export function pickFrom(code: string, attributes: string): string {
  const wanted = /\bpick=(\S+)/.exec(attributes)?.[1];
  if (wanted === undefined) {
    return code;
  }
  const lines = code.split('\n');
  const first = lines.findIndex((line) => line.includes(wanted));
  const indent = /^\s*/.exec(lines[first] ?? '')?.[0] ?? '';
  const end = lines.findIndex(
    (line, index) => index > first && line.startsWith(`${indent}}`),
  );
  if (first === -1 || end === -1) {
    throw new Error(`No block of the sample starts with "${wanted}".`);
  }
  return lines
    .slice(first, end + 1)
    .map((line) => line.slice(indent.length))
    .join('\n');
}

export const pickBlock: CodeTransformer = {
  name: 'tessellation:pick',
  preprocess(code) {
    return pickFrom(code, this.options.meta?.__raw ?? '');
  },
};
