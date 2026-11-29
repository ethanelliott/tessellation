import { inject } from '@tessellation/core';
import { created, routes } from '@tessellation/http';
import { z } from 'zod';

import { CurrentUser, requireUser } from '../auth.ts';
import { ProjectStore } from './project-store.ts';

export const Task = z
  .object({
    id: z.uuid(),
    title: z.string(),
    done: z.boolean(),
    createdBy: z.string(),
  })
  .meta({ id: 'Task' });

/**
 * Tasks of a project. Defined in its own file and included under
 * `/projects/:projectId`; `withParams` declares the params it needs, and
 * `include()` checks the enclosing group provides them.
 */
export const taskRoutes = routes.withParams<{ projectId: string }>()(
  '/tasks',
  { tags: ['tasks'] },
  (r) => [
    r.get('/', {
      summary: "List a project's tasks",
      query: z.object({ done: z.stringbool().optional() }),
      response: z.array(Task),
      handler: ({ params, query }) =>
        inject(ProjectStore).listTasks(params.projectId, query.done),
    }),
    r.post('/', {
      summary: 'Add a task',
      middleware: [requireUser],
      body: z.object({ title: z.string().trim().min(1).max(200) }),
      response: { 201: Task },
      handler: ({ params, body }) =>
        created(
          inject(ProjectStore).addTask(
            params.projectId,
            body.title,
            inject(CurrentUser).require(),
          ),
        ),
    }),
    r.patch('/:taskId', {
      summary: 'Update a task',
      middleware: [requireUser],
      params: z.object({ taskId: z.uuid() }),
      body: z
        .object({ title: z.string().trim().min(1).max(200), done: z.boolean() })
        .partial(),
      response: Task,
      handler: ({ params, body }) =>
        inject(ProjectStore).updateTask(params.projectId, params.taskId, body),
    }),
  ],
);
