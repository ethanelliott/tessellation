import type { AttributeValue, FinishedSpan } from '@tessellation/core';

const REPEATED = 3;

export interface NestedSpan {
  readonly span: FinishedSpan;
  readonly depth: number;
}

export function attribute(
  { attributes }: FinishedSpan,
  name: string,
): AttributeValue | undefined {
  return attributes[name];
}

export function nestSpans(spans: readonly FinishedSpan[]): NestedSpan[] {
  const ids = new Set(spans.map(({ spanId }) => spanId));
  const byParent = Map.groupBy(
    spans.toSorted((a, b) => a.startTime - b.startTime),
    ({ parentSpanId }) =>
      parentSpanId !== undefined && ids.has(parentSpanId)
        ? parentSpanId
        : undefined,
  );
  const under = (parent: string | undefined, depth: number): NestedSpan[] =>
    (byParent.get(parent) ?? []).flatMap((span) => [
      { span, depth },
      ...under(span.spanId, depth + 1),
    ]);
  return under(undefined, 0);
}

export function countRepeats(
  spans: readonly FinishedSpan[],
): { text: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const span of spans) {
    const text = attribute(span, 'db.query.text');
    if (typeof text === 'string') {
      counts.set(text, (counts.get(text) ?? 0) + 1);
    }
  }
  return [...counts]
    .filter(([, count]) => count >= REPEATED)
    .map(([text, count]) => ({ text, count }))
    .toSorted((a, b) => b.count - a.count);
}
