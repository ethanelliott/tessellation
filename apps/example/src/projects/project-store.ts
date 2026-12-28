import { inject, Logger } from '@tessellation/core';
import { conflict } from '@tessellation/http';
import { optional, type Update } from '@tessellation/orm';
import { Database } from '@tessellation/postgres';

import { ProjectsConfig } from '../config.ts';
import { ProjectEvents } from './project-events.ts';
import { type ProjectRow, projects, type TaskRow, tasks } from './schema.ts';

export interface Project extends ProjectRow {
  taskCount: number;
}

export type Task = Pick<TaskRow, 'createdBy' | 'done' | 'id' | 'title'>;

export class ProjectStore {
  private readonly db = inject(Database);
  private readonly log = inject(Logger).child('projects');
  private readonly limits = inject(ProjectsConfig);
  private readonly events = inject(ProjectEvents);

  async list(): Promise<Project[]> {
    const rows = await this.db.from(projects).find({
      orderBy: { createdAt: 'asc', id: 'asc' },
      with: { tasks: true },
    });
    return rows.map((row) => ({ ...row, taskCount: row.tasks.length }));
  }

  async get(id: string): Promise<Project> {
    const row = await this.db
      .from(projects)
      .get({ id }, { with: { tasks: true }, missing: noProject(id) });
    return { ...row, taskCount: row.tasks.length };
  }

  async create(name: string, owner: string): Promise<Project> {
    const row = await this.db
      .from(projects)
      .insert({ name, owner, auditTrail: [`created by ${owner}`] });
    this.log.debug('Project created', { id: row.id, owner });
    return { ...row, taskCount: 0 };
  }

  remove(id: string): Promise<void> {
    return this.db.from(projects).deleteOne({ id }, { missing: noProject(id) });
  }

  async listTasks(projectId: string, done?: boolean): Promise<Task[]> {
    await this.requireProject(projectId);
    return this.db.from(tasks).find({
      where: { projectId, done: optional(done) },
      orderBy: { createdAt: 'asc', id: 'asc' },
    });
  }

  async addTask(projectId: string, title: string, user: string): Promise<Task> {
    const task = await this.db.transaction(async () => {
      const project = await this.requireProject(projectId, { lock: true });
      const count = await this.db.from(tasks).count({ projectId });
      if (count >= this.limits.maxTasksPerProject) {
        throw conflict(
          `A project can have at most ${this.limits.maxTasksPerProject} tasks.`,
        );
      }
      const row = await this.db
        .from(tasks)
        .insert({ projectId, title, createdBy: user });
      await this.db
        .from(projects)
        .update(
          { id: projectId },
          { auditTrail: [...project.auditTrail, `task added by ${user}`] },
        );
      return toTask(row);
    });
    this.events.publish({ projectId, type: 'task.created', task });
    return task;
  }

  async updateTask(
    projectId: string,
    taskId: string,
    changes: Pick<Update<typeof tasks>, 'title' | 'done'>,
  ): Promise<Task> {
    await this.requireProject(projectId);
    const row = await this.db
      .from(tasks)
      .updateOne({ id: taskId, projectId }, changes, {
        missing: `Task ${taskId} does not exist.`,
      });
    const task = toTask(row);
    this.events.publish({ projectId, type: 'task.updated', task });
    return task;
  }

  async totals(): Promise<{ projects: number; tasks: number }> {
    return {
      projects: await this.db.from(projects).count(),
      tasks: await this.db.from(tasks).count(),
    };
  }

  private requireProject(
    id: string,
    { lock = false } = {},
  ): Promise<ProjectRow> {
    return this.db
      .from(projects)
      .get(
        { id },
        { missing: noProject(id), ...(lock && { forUpdate: true }) },
      );
  }
}

function noProject(id: string): string {
  return `Project ${id} does not exist.`;
}

function toTask({ id, title, done, createdBy }: TaskRow): Task {
  return { id, title, done, createdBy };
}
