import nxRenderer, {
  type ChangelogChange,
} from 'nx/release/changelog-renderer';

const DefaultChangelogRenderer: typeof nxRenderer =
  'default' in nxRenderer
    ? // eslint-disable-next-line no-restricted-syntax, @typescript-eslint/no-unsafe-type-assertion -- nx ships CommonJS, so the class can arrive wrapped in a namespace.
      (nxRenderer as unknown as { default: typeof nxRenderer }).default
    : nxRenderer;

const RELEASED_PROJECTS = new Set([
  'core',
  'http',
  'orm',
  'postgres',
  'sqlite',
  'oracle',
  'bullmq',
]);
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
          !UNPUBLISHED_SCOPES.has(change.scope) &&
          (change.affectedProjects === '*' ||
            change.affectedProjects.some((name) =>
              RELEASED_PROJECTS.has(name),
            )),
      );
  }
}
