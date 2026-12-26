import { z } from 'zod';

export const WorkflowRuns = z.object({
  workflow_runs: z.array(
    z.object({
      status: z.string(),
      conclusion: z.string().nullable(),
      html_url: z.string(),
    }),
  ),
});

type Run = z.infer<typeof WorkflowRuns>['workflow_runs'][number];

export type Verdict =
  | { readonly state: 'missing' }
  | { readonly state: 'running' | 'passed' | 'failed'; readonly url: string };

export function verdictOf(newestFirst: readonly Run[]): Verdict {
  const run = newestFirst.at(0);
  if (run === undefined) {
    return { state: 'missing' };
  }
  const url = run.html_url;
  if (run.status !== 'completed') {
    return { state: 'running', url };
  }
  return { state: run.conclusion === 'success' ? 'passed' : 'failed', url };
}

export interface Commit {
  readonly sha: string;
  readonly isRelease: boolean;
}

export function testedCommit(newestFirst: readonly Commit[]): string {
  const commit = newestFirst.find(({ isRelease }) => !isRelease);
  if (commit === undefined) {
    throw new Error('Every commit is a release, so CI has run on none.');
  }
  return commit.sha;
}
