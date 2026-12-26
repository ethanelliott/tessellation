import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

import { z } from 'zod';

import {
  type Commit,
  testedCommit,
  type Verdict,
  verdictOf,
  WorkflowRuns,
} from './ci-verdict.mts';

const POLL_MS = 10_000;
const APPEARS_WITHIN_MS = 120_000;
const RECENT_COMMITS = 20;

const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_TOKEN } = z
  .object({
    GITHUB_API_URL: z.string().default('https://api.github.com'),
    GITHUB_REPOSITORY: z.string(),
    GITHUB_TOKEN: z.string(),
  })
  .parse(process.env);

function git(...args: string[]): string[] {
  return execFileSync('git', args, { encoding: 'utf8' })
    .split('\n')
    .filter((line) => line !== '');
}

function recentCommits(): Commit[] {
  return git(
    'rev-list',
    '--first-parent',
    `--max-count=${RECENT_COMMITS}`,
    'HEAD',
  ).map((sha) => ({
    sha,
    isRelease: git('tag', '--points-at', sha, '--list', 'v*').length > 0,
  }));
}

async function ciVerdict(sha: string): Promise<Verdict> {
  const query = new URLSearchParams({
    head_sha: sha,
    event: 'push',
    branch: 'main',
  });
  const response = await fetch(
    `${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/actions/workflows/ci.yml/runs?${query.toString()}`,
    { headers: { authorization: `Bearer ${GITHUB_TOKEN}` } },
  );
  if (!response.ok) {
    throw new Error(
      `GitHub answered ${response.status} when asked for the CI runs of ${sha}.`,
    );
  }
  return verdictOf(WorkflowRuns.parse(await response.json()).workflow_runs);
}

async function finalVerdict(sha: string): Promise<Verdict> {
  const started = Date.now();
  let verdict = await ciVerdict(sha);
  while (
    verdict.state === 'running' ||
    (verdict.state === 'missing' && Date.now() - started < APPEARS_WITHIN_MS)
  ) {
    console.log(`CI is ${verdict.state} for ${sha}; waiting.`);
    await sleep(POLL_MS);
    verdict = await ciVerdict(sha);
  }
  return verdict;
}

const sha = testedCommit(recentCommits());
const verdict = await finalVerdict(sha);
if (verdict.state === 'passed') {
  console.log(`✓ CI passed for ${sha}: ${verdict.url}`);
} else {
  console.error(
    verdict.state === 'missing'
      ? `::error::CI has not run for ${sha}, so it can't be released.`
      : `::error::CI did not pass for ${sha}: ${verdict.url}. Fix it, or re-run it if it was a fluke, and release again.`,
  );
  process.exitCode = 1;
}
