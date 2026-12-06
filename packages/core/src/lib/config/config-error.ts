export type ConfigPath = readonly (string | number)[];

/** One problem with the configuration. */
export interface ConfigIssue {
  /** Dotted path such as `database.pool.max`, or empty for file-level issues. */
  readonly path: string;
  readonly message: string;
  /** Where the value came from, such as `config/application.yaml, env PORT`. */
  readonly source?: string;
}

/** The configuration is invalid. Lists every problem found. */
export class ConfigError extends Error {
  override readonly name = 'ConfigError';

  declare readonly issues: readonly ConfigIssue[];
  declare readonly profiles: readonly string[];

  constructor(issues: readonly ConfigIssue[], profiles: readonly string[]) {
    super(formatIssues(issues, profiles));
    Object.defineProperties(this, {
      issues: { value: issues, enumerable: false },
      profiles: { value: profiles, enumerable: false },
    });
  }
}

export function formatPath(path: ConfigPath): string {
  let result = '';
  for (const segment of path) {
    if (typeof segment === 'number') {
      result += `[${segment}]`;
    } else {
      result += result === '' ? segment : `.${segment}`;
    }
  }
  return result;
}

export function pathKey(path: ConfigPath): string {
  return JSON.stringify(path);
}

export function isWithin(path: ConfigPath, ancestor: ConfigPath): boolean {
  return (
    ancestor.length <= path.length &&
    ancestor.every((segment, index) => path[index] === segment)
  );
}

function formatIssues(
  issues: readonly ConfigIssue[],
  profiles: readonly string[],
): string {
  const header = `Invalid configuration (profiles: ${
    profiles.length > 0 ? profiles.join(', ') : 'none'
  }):`;
  const width = Math.max(0, ...issues.map((issue) => issue.path.length));
  const lines = issues.map((issue) => {
    const source = issue.source === undefined ? '' : ` (${issue.source})`;
    const path = issue.path === '' ? '' : `${issue.path.padEnd(width)}  `;
    return `  ${path}${issue.message}${source}`;
  });

  return [header, ...lines].join('\n');
}
