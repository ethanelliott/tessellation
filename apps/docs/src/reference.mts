import { join } from 'node:path';

import {
  Application,
  Comment,
  type ProjectReflection,
  type TypeDocOptions,
} from 'typedoc';
import type { PluginOptions } from 'typedoc-plugin-markdown';

import { PAGES } from './contents.mts';
import { type EntryPoint, entryPoints } from './entry-points.mts';
import { REPOSITORY } from './links.mts';

const LAYOUT: Partial<PluginOptions> = {
  entryFileName: 'index',
  hideBreadcrumbs: true,
  hidePageHeader: true,
  useCodeBlocks: true,
  indexFormat: 'table',
  parametersFormat: 'table',
  interfacePropertiesFormat: 'table',
  classPropertiesFormat: 'table',
  typeAliasPropertiesFormat: 'table',
  typeDeclarationFormat: 'table',
  tableColumnSettings: { hideSources: true },
  pageTitleTemplates: {
    index: 'API reference',
    member: '{kind}: {name}',
    module: '@tessellation/{name}',
  },
};

export async function writeReference(
  root: string,
  output: string,
): Promise<void> {
  const entries = entryPoints(root);
  const options: TypeDocOptions & Partial<PluginOptions> = {
    ...LAYOUT,
    entryPoints: entries.map(({ file }) => file),
    plugin: ['typedoc-plugin-markdown'],
    tsconfig: join(root, 'apps/docs/tsconfig.reference.json'),
    basePath: root,
    readme: 'none',
    out: output,
    excludePrivate: true,
    excludeExternals: true,
    skipErrorChecking: true,
    logLevel: 'Warn',
    validation: { notExported: false },
    gitRevision: 'main',
    sourceLinkTemplate: `${REPOSITORY}/blob/main/{path}#L{line}`,
  };
  const typedoc = await Application.bootstrapWithPlugins(options);
  const project = await typedoc.convert();
  if (project === undefined) {
    throw new Error('TypeDoc could not read the packages.');
  }
  introduceModules(project, entries);
  await typedoc.generateOutputs(project);
  if (typedoc.logger.hasWarnings() || typedoc.logger.hasErrors()) {
    throw new Error('TypeDoc has problems with the packages, listed above.');
  }
}

function introduceModules(
  project: ProjectReflection,
  entries: readonly EntryPoint[],
): void {
  for (const module of project.children ?? []) {
    const file = module.sources?.[0]?.fullFileName;
    const entry = entries.find((candidate) => candidate.file === file);
    if (entry !== undefined) {
      module.name = entry.path;
      module.comment = new Comment([
        { kind: 'text', text: introductionOf(entry) },
      ]);
    }
  }
}

function introductionOf({ name, path }: EntryPoint): string {
  const [directory] = path.split('/');
  const guide = PAGES.find(
    ({ file }) => file === `packages/${directory}/README.md`,
  );
  const exported = `Everything exported from \`${name}\`.`;
  return guide === undefined
    ? exported
    : `${exported} The [guide](/${guide.path}) shows how to use it.`;
}
