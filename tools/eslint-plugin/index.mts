import type { TSESLint } from '@typescript-eslint/utils';

import { requireErrorCause } from './require-error-cause.mts';

export const tessellation = {
  meta: { name: 'tessellation' },
  rules: { 'require-error-cause': requireErrorCause },
} satisfies TSESLint.FlatConfig.Plugin;
