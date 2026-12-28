import { styleText } from 'node:util';

import type { RegisteredCommand } from '../commands/commands.js';
import { ConfigError } from '../config/config-error.js';
import { ConfigService } from '../config/config-service.js';
import { inject, runInInjectionContext } from '../di/inject.js';
import { Injector } from '../di/injector.js';
import { providerCheck } from '../provider-check/provider-check.js';
import { errorMessage } from '../util/errors.js';
import { configCheck, loggingCheck } from './config-check.js';
import {
  DOCTOR_CHECKS,
  type DoctorCheck,
  type DoctorFinding,
} from './doctor-check.js';

export const doctorCommand: RegisteredCommand = {
  name: 'doctor',
  description: 'Looks for mistakes to fix before going to production',
  options: {
    connect: {
      type: 'boolean',
      description: 'Also look in the databases, without changing them',
    },
  },
  start: false,
  run: async ({ values }) => {
    const findings = await examine(values['connect'] === true);
    process.stdout.write(report(findings, inject(ConfigService).profiles));
    return findings.every(({ level }) => level !== 'problem');
  },
};

async function examine(connect: boolean): Promise<DoctorFinding[]> {
  const checks = [
    configCheck,
    loggingCheck,
    providerCheck,
    ...(inject(DOCTOR_CHECKS, { optional: true }) ?? []),
  ].filter(({ connects }) => connect || connects !== true);
  const context = inject(Injector);
  const findings: DoctorFinding[] = [];
  for (const check of checks) {
    findings.push(
      ...(await runInInjectionContext(context, async () => outcome(check))),
    );
  }
  return findings;
}

async function outcome({
  name,
  run,
}: DoctorCheck): Promise<readonly DoctorFinding[]> {
  try {
    return await run();
  } catch (error) {
    return error instanceof ConfigError
      ? [
          {
            level: 'advice',
            message: `Did not check ${name}, because the configuration is not complete here.`,
          },
        ]
      : [
          {
            level: 'problem',
            message: `Could not check ${name}: ${errorMessage(error)}`,
          },
        ];
  }
}

function report(
  findings: readonly DoctorFinding[],
  profiles: readonly string[],
): string {
  const using =
    profiles.length === 0
      ? 'without a profile'
      : `with the profile ${profiles.join(', ')}`;
  const problems = findings.filter(({ level }) => level === 'problem');
  const advice = findings.filter(({ level }) => level === 'advice');
  return [
    `\nThe application, ${using}:\n\n`,
    ...[...problems, ...advice].map((finding) => shown(finding)),
    findings.length === 0
      ? `  ${colored('green', '✓')} Nothing to fix.\n`
      : `\n  ${counted(problems.length, 'problem', 'problems')}, ${counted(advice.length, 'suggestion', 'suggestions')}.\n`,
  ].join('');
}

function shown({ level, message, fix }: DoctorFinding): string {
  const mark =
    level === 'problem' ? colored('red', '✗') : colored('yellow', '!');
  return `  ${mark} ${message}\n${fix === undefined ? '' : `    ${colored('dim', fix)}\n`}`;
}

function colored(
  style: 'dim' | 'green' | 'red' | 'yellow',
  text: string,
): string {
  return styleText(style, text, { stream: process.stdout });
}

function counted(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}
