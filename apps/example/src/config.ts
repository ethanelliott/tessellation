import { defineConfig } from '@tessellation/core';
import { z } from 'zod';

export const AuthConfig = defineConfig(
  'auth',
  z.object({ apiKeys: z.record(z.string(), z.string().min(8)).default({}) }),
);

export const ProjectsConfig = defineConfig(
  'projects',
  z
    .object({
      maxTasksPerProject: z.coerce.number().int().positive().default(100),
    })
    .default({ maxTasksPerProject: 100 }),
);
