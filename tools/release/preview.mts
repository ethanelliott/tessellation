import { appendFileSync } from 'node:fs';

import { ReleaseClient } from 'nx/release';

const client = new ReleaseClient({ version: { preVersionCommand: '' } });

const { workspaceVersion, projectsVersionData, releaseGraph } =
  await client.releaseVersion({ dryRun: true });

let markdown: string;
if (!workspaceVersion) {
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
  return server && repository
    ? `${server}/${repository}/actions/workflows/release.yml`
    : '.github/workflows/release.yml';
}

const output = process.argv[2];
if (output) {
  appendFileSync(output, `${markdown}\n`);
} else {
  console.log(`\n${markdown}`);
}
