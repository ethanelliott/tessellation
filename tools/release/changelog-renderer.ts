/**
 * The default Nx changelog, limited to changes to the published packages.
 *
 * The workspace changelog lists every feat, fix and perf commit since the last
 * release, including ones that only touched the example app or the
 * benchmarks. Those are not part of what users install, so they are left out:
 * a change is kept when it touched a released project, or files outside any
 * project (such as the root package.json), unless its scope names one of the
 * unpublished projects.
 */
import type { ChangelogChange } from 'nx/release/changelog-renderer';
import nxRenderer from 'nx/release/changelog-renderer';

// Nx loads this file as ESM (Node's type stripping) or as CommonJS (swc).
// Imported from ESM, the CommonJS module's default export is its `exports`
// object; from CommonJS, the class itself.
const DefaultChangelogRenderer: typeof nxRenderer =
  'default' in nxRenderer
    ? (nxRenderer as unknown as { default: typeof nxRenderer }).default
    : nxRenderer;

/** Keep in sync with `release.projects` in nx.json. */
const RELEASED_PROJECTS = new Set(['core', 'http', 'postgres', 'bullmq']);
const UNPUBLISHED_SCOPES = new Set([
  'example',
  'benchmarks',
  'http-benchmarks',
]);

export default class PackagesChangelogRenderer extends DefaultChangelogRenderer {
  protected override filterChanges(
    changes: ChangelogChange[],
    project: string | null,
  ): ChangelogChange[] {
    return super
      .filterChanges(changes, project)
      .filter(
        (change) =>
          !(change.scope && UNPUBLISHED_SCOPES.has(change.scope)) &&
          (change.affectedProjects === '*' ||
            change.affectedProjects.some((name) =>
              RELEASED_PROJECTS.has(name),
            )),
      );
  }
}
