import { inject } from '@tessellation/core';
import { principal, routes } from '@tessellation/http';
import { rowSchema } from '@tessellation/orm/zod';
import { z } from 'zod';

import { ProjectStore } from './project-store.ts';
import { tasks } from './schema.ts';

const Task = rowSchema(tasks, ['id', 'title', 'done', 'createdBy']).meta({
  id: 'Task',
});

export const taskRoutes = routes(
  '/tasks',
  { tags: ['tasks'], parentParams: ['projectId'] },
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
      body: z.object({ title: z.string().trim().min(1).max(200) }),
      response: { 201: Task },
      handler: ({ params, body }) =>
        inject(ProjectStore).addTask(
          params.projectId,
          body.title,
          principal().id,
        ),
    }),
    r.patch('/:taskId', {
      summary: 'Update a task',
      operationId: 'updateTask',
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
