import comments from '@eslint-community/eslint-plugin-eslint-comments/configs';
import nx from '@nx/eslint-plugin';
import vitest from '@vitest/eslint-plugin';
import { createTypeScriptImportResolver } from 'eslint-import-resolver-typescript';
import { importX } from 'eslint-plugin-import-x';
import perfectionist from 'eslint-plugin-perfectionist';
import sonarjs from 'eslint-plugin-sonarjs';
import unicorn from 'eslint-plugin-unicorn';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

import { tessellation } from './tools/eslint-plugin/index.mts';

const TS_FILES = ['**/*.ts', '**/*.mts', '**/*.cts'];
const JS_FILES = ['**/*.js', '**/*.mjs', '**/*.cjs'];
const TEST_FILES = ['**/*.spec.ts', '**/*.spec.mts'];
const CONFIG_FILES = [
  '**/eslint.config.mjs',
  '**/vitest.config.mts',
  '**/vitest.global-setup.ts',
  '**/.vitepress/**',
];

const CORE_LAYERS = [
  ['util', 'context'],
  ['di'],
  ['config'],
  ['logging'],
  ['application', 'tracing'],
  ['health'],
  ['metrics'],
  ['jobs'],
];

const DEEP_PACKAGE_IMPORT = {
  regex:
    '^@tessellation/[^/]+/(?!(?:client|dashboard|dialect|integration|testing|zod)$).+',
  message: 'Import a package from its entry points, not its internals.',
};

function coreLayerZones() {
  const order = CORE_LAYERS.map((layer) => layer.join('/')).join(' → ');
  return CORE_LAYERS.flatMap((layer, index) => {
    const above = CORE_LAYERS.slice(index + 1).flat();
    return layer.map((area) => ({
      target: `./packages/core/src/lib/${area}`,
      from: [...layer.filter((peer) => peer !== area), ...above].map(
        (other) => `./packages/core/src/lib/${other}`,
      ),
      except: ['**/*.spec.ts'],
      message: `Core is layered ${order}; ${area} may import only from the layers before it.`,
    }));
  }).filter((zone) => zone.from.length > 0);
}

export default defineConfig(
  {
    ignores: [
      '**/dist',
      '**/out-tsc',
      '**/node_modules',
      '**/vitest.config.*.timestamp*',
      '**/.vitepress/cache',
    ],
  },
  {
    linterOptions: { reportUnusedDisableDirectives: 'error' },
  },
  ...nx.configs['flat/base'],
  ...nx.configs['flat/typescript'],
  ...nx.configs['flat/javascript'],
  {
    files: [...TS_FILES, ...JS_FILES],
    rules: {
      '@nx/enforce-module-boundaries': [
        'error',
        {
          enforceBuildableLibDependency: true,
          allow: ['^.*/eslint(\\.base)?\\.config\\.[cm]?[jt]s$'],
          depConstraints: [
            { sourceTag: 'type:app', onlyDependOnLibsWithTags: ['type:lib'] },
            {
              sourceTag: 'type:tooling',
              onlyDependOnLibsWithTags: ['type:lib'],
            },
            { sourceTag: 'type:lib', onlyDependOnLibsWithTags: ['type:lib'] },
            {
              sourceTag: 'scope:core',
              onlyDependOnLibsWithTags: ['scope:core'],
            },
            {
              sourceTag: 'scope:extension',
              onlyDependOnLibsWithTags: ['scope:core', 'scope:orm'],
            },
            { sourceTag: 'scope:orm', onlyDependOnLibsWithTags: [] },
            {
              sourceTag: 'scope:http',
              onlyDependOnLibsWithTags: ['scope:core'],
            },
            {
              sourceTag: 'scope:http-extension',
              onlyDependOnLibsWithTags: ['scope:core', 'scope:http'],
            },
          ],
        },
      ],
    },
  },

  {
    files: TS_FILES,
    extends: [
      tseslint.configs.strictTypeChecked,
      tseslint.configs.stylisticTypeChecked,
    ],
    languageOptions: {
      parserOptions: {
        projectService: { allowDefaultProject: ['vitest.config.mts'] },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/consistent-type-definitions': ['error', 'interface'],
      '@typescript-eslint/consistent-type-exports': [
        'error',
        { fixMixedExportsWithInlineTypeSpecifier: true },
      ],
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { fixStyle: 'inline-type-imports' },
      ],
      '@typescript-eslint/explicit-function-return-type': [
        'error',
        {
          allowExpressions: true,
          allowHigherOrderFunctions: true,
          allowIIFEs: true,
          allowTypedFunctionExpressions: true,
        },
      ],
      '@typescript-eslint/explicit-member-accessibility': [
        'error',
        { accessibility: 'no-public' },
      ],
      '@typescript-eslint/explicit-module-boundary-types': 'error',
      '@typescript-eslint/max-params': ['error', { max: 3 }],
      '@typescript-eslint/method-signature-style': 'error',
      '@typescript-eslint/naming-convention': [
        'error',
        {
          selector: 'default',
          format: ['camelCase'],
          leadingUnderscore: 'forbid',
          trailingUnderscore: 'forbid',
        },
        {
          selector: 'variable',
          modifiers: ['const'],
          format: ['camelCase', 'UPPER_CASE', 'PascalCase'],
        },
        { selector: 'typeLike', format: ['PascalCase'] },
        { selector: 'enumMember', format: ['PascalCase'] },
        {
          selector: [
            'objectLiteralProperty',
            'objectLiteralMethod',
            'typeProperty',
            'typeMethod',
          ],
          format: null,
        },
        { selector: 'import', format: null },
        {
          selector: 'parameter',
          modifiers: ['unused'],
          format: ['camelCase'],
          leadingUnderscore: 'allow',
        },
      ],
      '@typescript-eslint/no-confusing-void-expression': [
        'error',
        { ignoreArrowShorthand: true },
      ],
      '@typescript-eslint/no-import-type-side-effects': 'error',
      '@typescript-eslint/non-nullable-type-assertion-style': 'off',
      '@typescript-eslint/no-unsafe-class-instance-assignment': 'off',
      '@typescript-eslint/no-unsafe-type-assertion': 'error',
      '@typescript-eslint/prefer-promise-reject-errors': [
        'error',
        { allowThrowingUnknown: true },
      ],
      '@typescript-eslint/prefer-readonly': 'error',
      '@typescript-eslint/restrict-template-expressions': [
        'error',
        { allowNumber: true },
      ],
      '@typescript-eslint/strict-boolean-expressions': [
        'error',
        { allowNullableObject: true, allowNumber: false, allowString: false },
      ],
      '@typescript-eslint/switch-exhaustiveness-check': [
        'error',
        {
          considerDefaultExhaustiveForUnions: true,
          requireDefaultForNonUnion: true,
        },
      ],
    },
  },
  {
    files: JS_FILES,
    extends: [tseslint.configs.disableTypeChecked],
    rules: { 'max-params': ['error', 3] },
  },

  {
    files: [...TS_FILES, ...JS_FILES],
    extends: [comments.recommended],
    plugins: {
      'import-x': importX,
      perfectionist,
      sonarjs,
      tessellation,
      unicorn,
    },
    settings: {
      'import-x/resolver-next': [createTypeScriptImportResolver()],
    },
    rules: {
      'no-console': 'error',
      'no-empty': 'error',
      'preserve-caught-error': ['error', { requireCatchParameter: true }],
      'tessellation/require-error-cause': 'error',
      'unicorn/catch-error-name': ['error', { name: 'error' }],
      'unicorn/error-message': 'error',
      'unicorn/prefer-type-error': 'error',
      'unicorn/throw-new-error': 'error',

      '@eslint-community/eslint-comments/disable-enable-pair': [
        'error',
        { allowWholeFile: true },
      ],
      '@eslint-community/eslint-comments/no-unlimited-disable': 'error',
      '@eslint-community/eslint-comments/require-description': 'error',

      'max-depth': ['error', 3],
      'max-lines': [
        'error',
        { max: 400, skipBlankLines: true, skipComments: true },
      ],
      'max-lines-per-function': [
        'error',
        { max: 50, skipBlankLines: true, skipComments: true, IIFEs: true },
      ],
      'sonarjs/cognitive-complexity': ['error', 15],

      curly: ['error', 'all'],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'func-style': ['error', 'declaration', { allowArrowFunctions: true }],
      'no-nested-ternary': 'error',
      'no-param-reassign': 'error',
      'object-shorthand': 'error',
      'prefer-template': 'error',
      'sonarjs/no-all-duplicated-branches': 'error',
      'sonarjs/no-collapsible-if': 'error',
      'sonarjs/no-identical-conditions': 'error',
      'sonarjs/no-identical-functions': 'error',
      'sonarjs/no-inverted-boolean-check': 'error',
      'unicorn/filename-case': ['error', { case: 'kebabCase' }],
      'unicorn/prefer-node-protocol': 'error',

      'import-x/first': 'error',
      'import-x/newline-after-import': 'error',
      'import-x/no-cycle': ['error', { ignoreExternal: true }],
      'import-x/no-default-export': 'error',
      'import-x/no-duplicates': ['error', { 'prefer-inline': true }],
      'import-x/no-mutable-exports': 'error',
      'import-x/no-namespace': 'error',
      'import-x/no-relative-packages': 'error',
      'import-x/no-restricted-paths': [
        'error',
        { basePath: import.meta.dirname, zones: coreLayerZones() },
      ],
      'import-x/no-self-import': 'error',
      'import-x/no-useless-path-segments': 'error',
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex:
                '^@tessellation/[^/]+/(?!(?:client|dashboard|dialect|integration|testing|zod)$).+',
              message:
                'Import a package from its entry points, not its internals.',
            },
            {
              regex: '^(\\.\\./){2,}',
              message:
                'Do not reach up more than one directory; import from a closer module or the package entry point.',
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ExportAllDeclaration[exported=null]',
          message:
            'Re-export names explicitly so the public API is visible here.',
        },
        {
          selector: 'TSAsExpression > TSAsExpression.expression',
          message:
            'Do not double-cast; narrow the value with a type guard instead.',
        },
      ],
      'perfectionist/sort-exports': [
        'error',
        { type: 'natural', ignoreCase: true },
      ],
      'perfectionist/sort-imports': [
        'error',
        {
          type: 'natural',
          ignoreCase: true,
          newlinesBetween: 1,
          groups: [
            'builtin',
            'external',
            ['parent', 'sibling', 'index'],
            'unknown',
          ],
        },
      ],
      'perfectionist/sort-named-exports': [
        'error',
        { type: 'natural', ignoreCase: true },
      ],
      'perfectionist/sort-named-imports': [
        'error',
        { type: 'natural', ignoreCase: true },
      ],
    },
  },

  {
    files: ['**/src/lib/**'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ExportAllDeclaration',
          message: 'Only src/index.ts re-exports.',
        },
        {
          selector: 'ExportNamedDeclaration[source!=null]',
          message: 'Only src/index.ts re-exports.',
        },
        {
          selector: 'TSAsExpression > TSAsExpression.expression',
          message:
            'Do not double-cast; narrow the value with a type guard instead.',
        },
      ],
    },
  },

  {
    files: ['**/tools/**', '**/benchmarks/**', '**/scripts/**'],
    rules: { 'no-console': 'off' },
  },

  {
    files: ['**/migrations/**'],
    rules: { 'unicorn/filename-case': 'off' },
  },

  {
    files: TEST_FILES,
    extends: [vitest.configs.recommended],
    rules: {
      'max-lines': 'off',
      'max-lines-per-function': 'off',
      'vitest/no-focused-tests': 'error',
      'vitest/no-standalone-expect': [
        'error',
        { additionalTestBlockFunctions: ['afterEach'] },
      ],
      'no-restricted-imports': ['error', { patterns: [DEEP_PACKAGE_IMPORT] }],
      '@typescript-eslint/no-unsafe-type-assertion': 'off',
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'ExportAllDeclaration, ExportNamedDeclaration[source!=null]',
          message: 'Tests do not re-export.',
        },
      ],
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-extraneous-class': 'off',
      '@typescript-eslint/require-await': 'off',
    },
  },

  {
    files: [...CONFIG_FILES, '**/tools/release/changelog-renderer.ts'],
    rules: { 'import-x/no-default-export': 'off' },
  },

  {
    files: ['**/eslint.config.mjs'],
    rules: {
      'import-x/no-relative-packages': 'off',
      'no-restricted-imports': 'off',
    },
  },
);
