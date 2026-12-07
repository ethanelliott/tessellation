import { defineTopic } from '@tessellation/core';

import type { Task } from './project-store.ts';

export interface ProjectEvent {
  readonly projectId: string;
  readonly type: 'task.created' | 'task.updated';
  readonly task: Task;
}

export const ProjectEvents = defineTopic<ProjectEvent, string>(
  'project-events',
  { key: (event) => event.projectId },
);
