import { describe, expect, it } from 'vitest';

import { provideRecorder } from '../../integration.js';
import { createTestApplication } from '../../testing.js';
import { Logger } from '../logging/logger.js';
import { provideTracing } from '../tracing/provide-tracing.js';
import {
  currentSpan,
  type FinishedSpan,
  type SpanExporter,
  Tracer,
} from '../tracing/tracing.js';

describe('provideRecorder()', () => {
  it('receives redacted logs and spans, without tracing', async () => {
    const seen: unknown[] = [];
    await using app = await createTestApplication({
      providers: [
        provideRecorder(() => ({
          log: ({ message, fields }) => seen.push([message, fields['token']]),
          span: ({ name, sampled }) => seen.push([name, sampled]),
        })),
      ],
    });
    seen.length = 0;

    app.injector.get(Tracer).span('work', () => {
      app.injector.get(Logger).info('Working', { token: 'abc' });
    });

    expect(seen).toEqual([
      ['Working', '[Redacted]'],
      ['work', false],
    ]);
    expect(app.logs.map(({ message }) => message)).toContain('Working');
  });

  it('sees traces that are not sampled, which exporters do not', async () => {
    const recorded: FinishedSpan[] = [];
    const exported: FinishedSpan[] = [];
    const exporter: SpanExporter = { export: (span) => exported.push(span) };
    await using app = await createTestApplication({
      providers: [
        provideTracing({ sampleRate: 0, exporters: [exporter] }),
        provideRecorder(() => ({
          log: () => undefined,
          span: (span) => recorded.push(span),
        })),
      ],
    });

    app.injector.get(Tracer).span('work', () => undefined);

    expect(recorded.map(({ name }) => name)).toEqual(['work']);
    expect(exported).toEqual([]);
  });

  it('changes nothing when there is no recorder to add', async () => {
    await using app = await createTestApplication({
      providers: [provideRecorder(() => undefined)],
    });
    const tracer = app.injector.get(Tracer);

    expect(tracer.enabled).toBe(false);
    expect(tracer.span('work', () => currentSpan())).toBeUndefined();
  });
});
