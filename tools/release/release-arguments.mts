import { parseArgs } from 'node:util';

import { z } from 'zod';

import { BUMPS, planRelease } from './plan-release.mts';
import { releaseTags } from './release-tags.mts';

const { values } = parseArgs({
  options: { bump: { type: 'string' }, preid: { type: 'string' } },
});

const { bump, preid } = z
  .object({
    bump: z.enum(BUMPS),
    preid: z
      .string()
      .regex(
        /^([a-z][a-z0-9]*)?$/,
        'must be lowercase letters and digits, such as beta or rc',
      )
      .transform((value) => (value === '' ? undefined : value))
      .optional(),
  })
  .parse(values);

const plan = planRelease(bump, releaseTags(), preid);
console.log(
  [
    ...(plan.version === undefined ? [] : [plan.version]),
    ...(plan.preid === undefined ? [] : ['--preid', plan.preid]),
  ].join(' '),
);
