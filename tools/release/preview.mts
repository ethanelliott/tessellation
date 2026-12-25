import { appendFileSync } from 'node:fs';

import { ReleaseClient } from 'nx/release';

import { planRelease } from './plan-release.mts';
import { releaseTags } from './release-tags.mts';

const client = new ReleaseClient({ version: { preVersionCommand: '' } });

const { workspaceVersion, projectsVersionData, releaseGraph } =
  await client.releaseVersion({
    dryRun: true,
    ...planRelease('auto', releaseTags()),
  });

function isPresent(value: string | null | undefined): value is string {
  return value !== undefined && value !== null && value !== '';
}

let markdown: string;
if (!isPresent(workspaceVersion)) {
  markdown = [
    '## Nothing to release',
    '',
    'No `feat`, `fix` or `perf` commits (or breaking changes) have touched the packages since the last release.',
  ].join('\n');
} else {
  const { workspaceChangelog } = await client.releaseChangelog({
    version: workspaceVersion,
    versionData: projectsVersionData,
    releaseGraph,
    dryRun: true,
    gitCommit: false,
    gitTag: false,
    gitPush: false,
    createRelease: false,
  });
  markdown = [
    `## Next release: ${workspaceVersion}`,
    '',
    `To publish it, run the [Release workflow](${workflowUrl()}) with \`dry-run\` unchecked. The \`bump\` input can override the version.`,
    '',
    '<details open><summary>Changelog</summary>',
    '',
    (workspaceChangelog?.contents ?? '').replace(/^#/gm, '##'),
    '',
    '</details>',
  ].join('\n');
}

function workflowUrl(): string {
  const { GITHUB_SERVER_URL: server, GITHUB_REPOSITORY: repository } =
    process.env;
  return isPresent(server) && isPresent(repository)
    ? `${server}/${repository}/actions/workflows/release.yml`
    : '.github/workflows/release.yml';
}

const output = process.argv.at(2);
if (isPresent(output)) {
  appendFileSync(output, `${markdown}\n`);
} else {
  console.log(`\n${markdown}`);
}
