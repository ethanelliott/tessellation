/**
 * Shows what the next release would contain, without changing anything:
 * the version that conventional commits since the last tag lead to, and the
 * workspace changelog entry. CI writes it to the job summary of each push to
 * main; locally, `pnpm nx release-preview`.
 *
 * Usage: node tools/release/preview.mts [output.md]
 * Without a file, the Markdown is printed last, after Nx's dry-run output.
 */
import { appendFileSync } from 'node:fs';

import { ReleaseClient } from 'nx/release';

// The nx.json release config, without the build before versioning: a
// preview writes nothing, so it does not need the packages built.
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
    // Demote the entry's own "## x.y.z" heading under ours.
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
