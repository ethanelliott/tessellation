import type { MarkdownOptions } from 'vitepress';

type CodeTransformer = NonNullable<MarkdownOptions['codeTransformers']>[number];

interface Trace {
  readonly start: number;
  readonly end: number;
  readonly properties: { readonly class: string };
}

export function tracesOf(code: string, attributes: string): Trace[] {
  const names = /\btrace=([\w,]+)/.exec(attributes)?.[1]?.split(',') ?? [];
  return names.flatMap((name, index) =>
    [...code.matchAll(new RegExp(`(?<![\\w'./])${name}(?![\\w'./])`, 'g'))].map(
      (match) => ({
        start: match.index,
        end: match.index + name.length,
        properties: { class: `trace trace-${index + 1}` },
      }),
    ),
  );
}

export const traceNames: CodeTransformer = {
  name: 'tessellation:trace',
  preprocess(code, options) {
    const traces = tracesOf(code, this.options.meta?.__raw ?? '');
    options.decorations = [...(options.decorations ?? []), ...traces];
  },
};
