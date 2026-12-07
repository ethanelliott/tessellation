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

const projectTable = table('projects', {
  id: uuid().primaryKey().defaultFn(randomUUID),
  name: text(),
  owner: text(),
  createdAt: createdAt(),
  auditTrail: json<string[]>().default([]),
});

const taskTable = table(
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
);

export const projects = relations(projectTable, (r) => ({
  tasks: r.many(taskTable, 'projectId'),
}));

export const tasks = relations(taskTable, (r) => ({
  project: r.one(projectTable, 'projectId', { onDelete: 'cascade' }),
}));

export type ProjectRow = Row<typeof projects>;
export type TaskRow = Row<typeof tasks>;
