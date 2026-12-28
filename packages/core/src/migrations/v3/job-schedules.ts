import type ts from 'typescript';

import { codemod } from '../codemod/codemod.js';
import type { TypeScript } from '../codemod/load-typescript.js';

const CRON_FIELDS = 5;

function writtenSchedule(
  compiler: TypeScript,
  job: ts.Expression | undefined,
): ts.StringLiteralLike | undefined {
  if (job === undefined || !compiler.isObjectLiteralExpression(job)) {
    return undefined;
  }
  return job.properties
    .filter(compiler.isPropertyAssignment)
    .filter(({ name }) => name.getText() === 'schedule')
    .map(({ initializer }) => initializer)
    .find(compiler.isStringLiteralLike);
}

function kindOf(schedule: string): 'cron' | 'every' {
  return schedule.trim().split(/\s+/).length === CRON_FIELDS ? 'cron' : 'every';
}

export const jobSchedules = codemod('@tessellation/core', (source) => {
  const calls = source
    .imported('@tessellation/core', 'provideJob')
    .flatMap((specifier) => source.callsOf(specifier));
  for (const call of calls) {
    const schedule = writtenSchedule(source.compiler, call.arguments.at(0));
    if (schedule !== undefined) {
      source.replace(
        schedule,
        `{ ${kindOf(schedule.text)}: ${schedule.getText()} }`,
      );
    }
  }
});
