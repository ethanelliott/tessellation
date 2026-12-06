import type { ChangelogChange } from 'nx/release/changelog-renderer';
import nxRenderer from 'nx/release/changelog-renderer';

const DefaultChangelogRenderer: typeof nxRenderer =
  'default' in nxRenderer
    ? (nxRenderer as unknown as { default: typeof nxRenderer }).default
    : nxRenderer;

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
