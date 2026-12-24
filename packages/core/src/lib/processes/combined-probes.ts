import type { HealthServerResponse } from '../health/health-server.js';
import type { Answered } from './supervisor.js';

interface Probed {
  readonly stopping: boolean;
  ask: (path: string) => Promise<Answered[]>;
}

export interface ProbePaths {
  readonly livenessPath: string;
  readonly readinessPath: string;
}

export async function combinedAnswer(
  path: string,
  { livenessPath, readinessPath }: ProbePaths,
  processes: Probed,
): Promise<HealthServerResponse | undefined> {
  const answers = await processes.ask(path);
  if (path === livenessPath) {
    return report(answers, answers.every(isUp));
  }
  if (path === readinessPath) {
    return report(answers, !processes.stopping && answers.some(isUp));
  }
  const responses = answers
    .map(({ response }) => response)
    .filter((response) => response !== undefined);
  const metrics = responses.filter(isMetrics);
  return metrics.length === 0
    ? responses.at(0)
    : { ...metrics[0], body: mergeMetrics(metrics.map(({ body }) => body)) };
}

export function mergeMetrics(texts: readonly string[]): string {
  const families = new Map<string, string[]>();
  for (const block of texts.flatMap((text) => text.split(/^(?=# HELP )/m))) {
    const lines = block.split('\n').filter((line) => line !== '');
    const name = lines.at(0)?.split(' ')[2] ?? '';
    const family = families.get(name);
    if (family === undefined) {
      families.set(name, lines);
    } else {
      family.push(...lines.filter((line) => !line.startsWith('#')));
    }
  }
  return `${[...families.values()].flat().join('\n')}\n`;
}

function report(
  answers: readonly Answered[],
  up: boolean,
): HealthServerResponse {
  const processes = Object.fromEntries(
    answers.map(({ number, response }) => [number, reportOf(response)]),
  );
  return {
    status: up ? 200 : 503,
    contentType: 'application/json',
    body: JSON.stringify({ status: up ? 'up' : 'down', processes }),
  };
}

function reportOf(response: HealthServerResponse | undefined): unknown {
  return response?.contentType === 'application/json'
    ? JSON.parse(response.body)
    : { status: 'down', error: response?.body ?? 'No health server.' };
}

function isUp({ response }: Answered): boolean {
  return response?.status === 200;
}

function isMetrics({ status, contentType }: HealthServerResponse): boolean {
  return status === 200 && contentType.includes('version=0.0.4');
}
