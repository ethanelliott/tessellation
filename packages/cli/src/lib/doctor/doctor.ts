import { resolve } from 'node:path';

import { runWith } from '../dev.js';
import { report } from './finding.js';
import { examineProject } from './project-checks.js';

/** What `tessellation doctor` looks at. */
export interface DoctorOptions {
  /** The file that starts the application. Defaults to `src/main.ts`. */
  entry?: string;
  /** Config profiles to check. Defaults to `TESSELLATION_PROFILES`, or else `prod`. */
  profile?: string;
  /** Also look in the databases, for migrations that are not applied. */
  connect?: boolean;
  /** The application's directory. Defaults to the working directory. */
  cwd?: string;
}

const PROFILE = 'prod';

/**
 * Looks for mistakes to fix before an application goes to production: in the
 * project, its configuration, its routes and, with `connect`, its databases.
 * It loads the application without starting it, and changes nothing.
 * Resolves to 1 when it found a problem, else 0.
 */
export async function doctor(options: DoctorOptions = {}): Promise<number> {
  const cwd = resolve(options.cwd ?? process.cwd());
  const findings = examineProject(cwd);
  process.stdout.write(report(findings));
  const code = await runWith(
    {
      args: ['doctor', ...(options.connect === true ? ['--connect'] : [])],
      cwd,
      ...(options.entry === undefined ? {} : { entry: options.entry }),
    },
    {
      ...process.env,
      TESSELLATION_PROFILES:
        options.profile ?? process.env['TESSELLATION_PROFILES'] ?? PROFILE,
    },
    'doctor',
  );
  return findings.some(({ level }) => level === 'problem') ? 1 : code;
}
