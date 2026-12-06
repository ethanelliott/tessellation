import { inject } from '@tessellation/core';
import {
  authenticated,
  created,
  noContent,
  rateLimit,
  requirePrincipal,
  routes,
} from '@tessellation/http';
import { z } from 'zod';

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
  { tags: ['projects'] },
  (r) => [
    r.get('/', {
      summary: 'List projects',
      operationId: 'listProjects',
      response: z.array(Project),
      handler: () => inject(ProjectStore).list(),
    }),
    r.post('/', {
      summary: 'Create a project',
      operationId: 'createProject',
      // Stricter than the global limit: at most 10 new projects a minute.
      middleware: [
        authenticated(),
        rateLimit({ limit: 10, window: 60_000, name: 'create-project' }),
      ],
      body: z.object({ name: z.string().trim().min(1).max(100) }),
      response: { 201: Project },
      handler: async ({ body }) => {
        const project = await inject(ProjectStore).create(
          body.name,
          requirePrincipal().id,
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
          operationId: 'getProject',
          response: Project,
          handler: ({ params }) => inject(ProjectStore).get(params.projectId),
        }),
        r.delete('/', {
          summary: 'Delete a project',
          operationId: 'deleteProject',
          middleware: [authenticated()],
          handler: async ({ params }) => {
            await inject(ProjectStore).remove(params.projectId);
            return noContent();
          },
        }),
        r.include(taskRoutes),

        // Live updates: task events for this project, over a WebSocket.
        r.websocket('/live', {
          upgrade: async ({ params }) => {
            await inject(ProjectStore).get(params.projectId); // 404 before upgrading
            return { projectId: params.projectId };
          },
          open: (socket) =>
            socket.subscribe(`project:${socket.data.projectId}`),
        }),
      ],
    ),
  ],
);

/** Who am I? Requires an API key. */
export const meRoutes = routes(
  '/me',
  { tags: ['auth'], middleware: [authenticated()] },
  (r) => [
    r.get('/', {
      summary: 'The current user',
      operationId: 'getCurrentUser',
      response: z.object({ name: z.string() }),
      handler: () => ({ name: requirePrincipal().id }),
    }),
  ],
);
