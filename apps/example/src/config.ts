import { defineConfig } from '@tessellation/core';
import { z } from 'zod';

/** The `auth` section: user names and their API keys. */
export const AuthConfig = defineConfig(
  'auth',
  z.object({ apiKeys: z.record(z.string(), z.string().min(8)).default({}) }),
);

/** The `projects` section. */
export const ProjectsConfig = defineConfig(
  'projects',
  z
    .object({
      maxTasksPerProject: z.coerce.number().int().positive().default(100),
    })
    .default({ maxTasksPerProject: 100 }),
);
