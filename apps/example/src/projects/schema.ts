import { randomUUID } from 'node:crypto';

import {
  boolean,
  createdAt,
  index,
  json,
  relations,
  type Row,
  table,
  text,
  uuid,
} from '@tessellation/orm';

export const { projects, tasks } = relations(
  {
    projects: table('projects', {
      id: uuid().primaryKey().defaultFn(randomUUID),
      name: text(),
      owner: text(),
      createdAt: createdAt(),
      auditTrail: json<string[]>().default([]),
    }),
    tasks: table(
      'tasks',
      {
        id: uuid().primaryKey().defaultFn(randomUUID),
        projectId: uuid(),
        title: text(),
        done: boolean().default(false),
        createdBy: text(),
        createdAt: createdAt(),
      },
      { indexes: (t) => [index(t.projectId, t.createdAt)] },
    ),
  },
  {
    projects: (r) => ({ tasks: r.many('tasks', 'projectId') }),
    tasks: (r) => ({
      project: r.one('projects', 'projectId', { onDelete: 'cascade' }),
    }),
  },
);

export type ProjectRow = Row<typeof projects>;
export type TaskRow = Row<typeof tasks>;
