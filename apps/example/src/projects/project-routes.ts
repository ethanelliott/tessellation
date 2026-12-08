import { inject } from '@tessellation/core';
import {
  authenticated,
  created,
  forMethods,
  noContent,
  principal,
  rateLimit,
  routes,
  urlFor,
  WRITE_METHODS,
} from '@tessellation/http';
import { z } from 'zod';

import { ProjectEvents } from './project-events.ts';
import { ProjectStore } from './project-store.ts';
import { taskRoutes } from './task-routes.ts';

const Project = z
  .object({
    id: z.uuid(),
    name: z.string(),
    owner: z.string(),
    createdAt: z.iso.datetime(),
    taskCount: z.number().int(),
  })
  .meta({ id: 'Project' });

const projectByIdRoutes = routes(
  '/:projectId',
  { params: z.object({ projectId: z.uuid() }) },
  (r) => [
    r.get('/', {
      summary: 'Get a project',
      name: 'getProject',
      response: Project,
      handler: ({ params }) => inject(ProjectStore).get(params.projectId),
    }),
    r.delete('/', {
      summary: 'Delete a project',
      operationId: 'deleteProject',
      handler: async ({ params }) => {
        await inject(ProjectStore).remove(params.projectId);
        return noContent();
      },
    }),
    r.include(taskRoutes),

    r.websocket('/live', {
      upgrade: async ({ params }) => {
        await inject(ProjectStore).get(params.projectId);
        return { projectId: params.projectId };
      },
      open: (socket) =>
        socket.subscribe(inject(ProjectEvents), { key: socket.data.projectId }),
    }),
  ],
);

export const projectRoutes = routes(
  '/projects',
  {
    tags: ['projects'],
    middleware: [forMethods(WRITE_METHODS, authenticated())],
  },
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
      middleware: [
        rateLimit({ limit: 10, window: '1m', name: 'create-project' }),
      ],
      body: z.object({ name: z.string().trim().min(1).max(100) }),
      response: { 201: Project },
      handler: async ({ body }) => {
        const project = await inject(ProjectStore).create(
          body.name,
          principal().id,
        );
        return created(
          project,
          urlFor('getProject', { projectId: project.id }),
        );
      },
    }),

    r.include(projectByIdRoutes),
  ],
);

export const meRoutes = routes(
  '/me',
  { tags: ['auth'], middleware: [authenticated()] },
  (r) => [
    r.get('/', {
      summary: 'The current user',
      operationId: 'getCurrentUser',
      response: z.object({ name: z.string() }),
      handler: () => ({ name: principal().id }),
    }),
  ],
);
