import { type FinishedSpan, inject, type LogRecord } from '@tessellation/core';
import type { Recorder } from '@tessellation/core/integration';

import { DashboardConfig } from './config.js';

const MAX_PER_TRACE = 500;
const MAX_LOGS = 1000;

export interface Activity {
  readonly traceId: string;
  readonly root: FinishedSpan;
  readonly spans: readonly FinishedSpan[];
  readonly logs: readonly LogRecord[];
}

interface Trace {
  readonly spans: FinishedSpan[];
  readonly logs: LogRecord[];
  readonly roots: FinishedSpan[];
  dropped: number;
}

export class DashboardHistory implements Recorder {
  private readonly settings = inject(DashboardConfig);
  private readonly traces = new Map<string, Trace>();
  private readonly listeners = new Set<() => void>();
  private records: LogRecord[] = [];

  readonly log = (record: LogRecord): void => {
    this.records.push(record);
    if (this.records.length > MAX_LOGS) {
      this.records.shift();
    }
    const { traceId } = record.fields;
    if (typeof traceId !== 'string') {
      this.changed();
      return;
    }
    const trace = this.trace(traceId);
    keep(trace, trace.logs, record);
    if (trace.roots.length > 0) {
      this.changed();
    }
  };

  readonly span = (span: FinishedSpan): void => {
    if (this.isOwn(span)) {
      this.forget(span.traceId);
      return;
    }
    const trace = this.trace(span.traceId);
    if (!isRoot(span)) {
      keep(trace, trace.spans, span);
      return;
    }
    trace.spans.push(span);
    trace.roots.push(span);
    if (trace.roots.length > MAX_PER_TRACE) {
      dropOldestRoot(trace);
    }
    this.changed();
  };

  activities(): Activity[] {
    return [...this.traces]
      .flatMap(([traceId, { roots, spans, logs }]) =>
        roots.map((root) => ({ traceId, root, spans, logs })),
      )
      .toReversed()
      .toSorted((a, b) => b.root.startTime - a.root.startTime)
      .slice(0, this.settings.history);
  }

  find(traceId: string): (Activity & { readonly dropped: number }) | undefined {
    const trace = this.traces.get(traceId);
    const root = trace?.roots.toSorted((a, b) => a.startTime - b.startTime)[0];
    return trace === undefined || root === undefined
      ? undefined
      : { ...trace, traceId, root };
  }

  logs(): LogRecord[] {
    return this.records.toReversed();
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private trace(id: string): Trace {
    let trace = this.traces.get(id);
    if (trace === undefined) {
      trace = { spans: [], logs: [], roots: [], dropped: 0 };
      this.traces.set(id, trace);
      if (this.traces.size > this.settings.history) {
        const [oldest = id] = this.traces.keys();
        this.traces.delete(oldest);
      }
    }
    return trace;
  }

  private isOwn({ attributes }: FinishedSpan): boolean {
    const route = attributes['http.route'];
    const { path } = this.settings;
    return (
      typeof route === 'string' &&
      (route === path || route.startsWith(`${path}/`))
    );
  }

  private forget(traceId: string): void {
    if ((this.traces.get(traceId)?.roots.length ?? 0) === 0) {
      this.traces.delete(traceId);
      this.records = this.records.filter(
        ({ fields }) => fields['traceId'] !== traceId,
      );
    }
  }

  private changed(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}

function isRoot({ kind, parentSpanId }: FinishedSpan): boolean {
  return parentSpanId === undefined || kind === 'server' || kind === 'consumer';
}

function dropOldestRoot(trace: Trace): void {
  const oldest = trace.roots.shift();
  trace.spans.splice(
    trace.spans.findIndex((span) => span === oldest),
    1,
  );
  trace.dropped += 1;
}

function keep<T>(trace: Trace, items: T[], item: T): void {
  if (items.length < MAX_PER_TRACE) {
    items.push(item);
  } else {
    trace.dropped += 1;
  }
}
