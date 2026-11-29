import { inject } from '@tessellation/core';
import { created, noContent, rateLimit, routes } from '@tessellation/http';
import { z } from 'zod';

import { CurrentUser, requireUser } from '../auth.ts';
import { ProjectStore } from './project-store.ts';
import { taskRoutes } from './task-routes.ts';

export const Project = z
  .object({
    id: z.uuid(),
    name: z.string(),
    owner: z.string(),
    createdAt: z.iso.datetime(),
    taskCount: z.number().int(),
  })
  .meta({ id: 'Project' });

export const projectRoutes = routes(
  '/projects',
  // CurrentUser is created once per request for every route in here.
  { tags: ['projects'], providers: [CurrentUser] },
  (r) => [
    r.get('/', {
      summary: 'List projects',
      response: z.array(Project),
      handler: () => inject(ProjectStore).list(),
    }),
    r.post('/', {
      summary: 'Create a project',
      // Stricter than the global limit: at most 10 new projects a minute.
      middleware: [
        requireUser,
        rateLimit({ limit: 10, window: 60_000, name: 'create-project' }),
      ],
      body: z.object({ name: z.string().trim().min(1).max(100) }),
      response: { 201: Project },
      handler: ({ body }) => {
        const project = inject(ProjectStore).create(
          body.name,
          inject(CurrentUser).require(),
        );
        return created(project, `/api/projects/${project.id}`);
      },
    }),

    r.group(
      '/:projectId',
      { params: z.object({ projectId: z.uuid() }) },
      (r) => [
        r.get('/', {
          summary: 'Get a project',
          response: Project,
          handler: ({ params }) => inject(ProjectStore).get(params.projectId),
        }),
        r.delete('/', {
          summary: 'Delete a project',
          middleware: [requireUser],
          handler: ({ params }) => {
            inject(ProjectStore).remove(params.projectId);
            return noContent();
          },
        }),
        r.include(taskRoutes),
      ],
    ),
  ],
);

/** Who am I? Requires an API key. */
export const meRoutes = routes(
  '/me',
  { tags: ['auth'], providers: [CurrentUser], middleware: [requireUser] },
  (r) => [
    r.get('/', {
      summary: 'The current user',
      response: z.object({ name: z.string() }),
      handler: () => ({ name: inject(CurrentUser).require() }),
    }),
  ],
);
