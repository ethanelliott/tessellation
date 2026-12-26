import type { ConfigIssue } from '../config/config-error.js';
import { CONFIG_SECTIONS } from '../config/config-section.js';
import { ConfigService } from '../config/config-service.js';
import type { WrittenSecret } from '../config/config-state.js';
import { inject } from '../di/inject.js';
import { LoggingConfig } from '../logging/logging-config.js';
import type { DoctorCheck, DoctorFinding } from './doctor-check.js';

export const configCheck: DoctorCheck = {
  name: 'configuration',
  run: () => {
    const { problems, missing, secrets } = inject(ConfigService).review(
      inject(CONFIG_SECTIONS, { optional: true }) ?? [],
    );
    return [
      ...problems.map((issue): DoctorFinding => ({
        level: 'problem',
        message: described(issue),
      })),
      ...missing.map((issue): DoctorFinding => ({
        level: 'advice',
        message: described(issue),
        fix: 'Production has to set it, or the application will not start.',
      })),
      ...secrets.map((secret) => writtenSecret(secret)),
    ];
  },
};

export const loggingCheck: DoctorCheck = {
  name: 'logging',
  run: () => {
    const { level, format } = inject(LoggingConfig);
    const findings: DoctorFinding[] = [];
    if (level === 'debug' || level === 'trace') {
      findings.push({
        level: 'advice',
        message: `Everything is logged from the level ${level} (logging.level).`,
        fix: 'Use info in production, and logging.levels for a single logger.',
      });
    }
    if (format === 'pretty') {
      findings.push({
        level: 'advice',
        message: 'Logs are written for people to read (logging.format).',
        fix: 'Use json in production, which log services can search.',
      });
    }
    return findings;
  },
};

function writtenSecret({
  path,
  source,
  fallback,
}: WrittenSecret): DoctorFinding {
  return fallback
    ? {
        level: 'advice',
        message: `${path} is a secret, and here it is the default written in ${source}.`,
        fix: 'Production has to set its placeholder. Without a default, the application would not start until it does.',
      }
    : {
        level: 'problem',
        message: `${path} is a secret, and is written in ${source}.`,
        fix: 'Read it with ${file:...} or ${env:...} instead. If the file was ever shared, replace the secret too.',
      };
}

function described({ path, message, source }: ConfigIssue): string {
  const where = path === '' ? '' : `${path}: `;
  const from = source === undefined ? '' : ` It is set in ${source}.`;
  return `${where}${message}${from}`;
}
