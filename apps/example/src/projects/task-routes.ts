import { inject } from '@tessellation/core';
import {
  authenticated,
  created,
  HttpServer,
  requirePrincipal,
  routes,
} from '@tessellation/http';
import { z } from 'zod';

import { ProjectStore } from './project-store.ts';

export const Task = z
  .object({
    id: z.uuid(),
    title: z.string(),
    done: z.boolean(),
    createdBy: z.string(),
  })
  .meta({ id: 'Task' });

export const taskRoutes = routes.withParams<{ projectId: string }>()(
  '/tasks',
  { tags: ['tasks'] },
  (r) => [
    r.get('/', {
      summary: "List a project's tasks",
      operationId: 'listTasks',
      query: z.object({ done: z.stringbool().optional() }),
      response: z.array(Task),
      handler: ({ params, query }) =>
        inject(ProjectStore).listTasks(params.projectId, query.done),
    }),
    r.post('/', {
      summary: 'Add a task',
      operationId: 'addTask',
      middleware: [authenticated()],
      body: z.object({ title: z.string().trim().min(1).max(200) }),
      response: { 201: Task },
      handler: async ({ params, body }) => {
        const live = announcer(params.projectId);
        const task = await inject(ProjectStore).addTask(
          params.projectId,
          body.title,
          requirePrincipal().id,
        );
        live('task.created', task);
        return created(task);
      },
    }),
    r.patch('/:taskId', {
      summary: 'Update a task',
      operationId: 'updateTask',
      middleware: [authenticated()],
      params: z.object({ taskId: z.uuid() }),
      body: z
        .object({ title: z.string().trim().min(1).max(200), done: z.boolean() })
        .partial(),
      response: Task,
      handler: async ({ params, body }) => {
        const live = announcer(params.projectId);
        const task = await inject(ProjectStore).updateTask(
          params.projectId,
          params.taskId,
          body,
        );
        live('task.updated', task);
        return task;
      },
    }),
  ],
);

function announcer(projectId: string): (type: string, task: unknown) => void {
  const server = inject(HttpServer);
  return (type, task) =>
    server.publish(`project:${projectId}`, JSON.stringify({ type, task }));
}
