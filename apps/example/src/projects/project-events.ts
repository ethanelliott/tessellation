import { defineTopic } from '@tessellation/core';

export interface ProjectEvent {
  readonly projectId: string;
  readonly type: 'task.created' | 'task.updated';
  readonly task: unknown;
}

export const ProjectEvents = defineTopic<ProjectEvent, string>(
  'project-events',
  { key: (event) => event.projectId },
);
