import { inject, Logger } from '@tessellation/core';
import { conflict, notFound } from '@tessellation/http';
import type { Update } from '@tessellation/orm';
import { Database, sql } from '@tessellation/postgres';

import { ProjectsConfig } from '../config.ts';
import { ProjectEvents } from './project-events.ts';
import { type ProjectRow, projects, type TaskRow, tasks } from './schema.ts';

export interface Project {
  id: string;
  name: string;
  owner: string;
  createdAt: string;
  taskCount: number;
  auditTrail: string[];
}

export interface Task {
  id: string;
  title: string;
  done: boolean;
  createdBy: string;
}

export class ProjectStore {
  static readonly providedIn = 'root';

  private readonly db = inject(Database);
  private readonly log = inject(Logger).child('projects');
  private readonly limits = inject(ProjectsConfig);
  private readonly events = inject(ProjectEvents);

  async list(): Promise<Project[]> {
    const rows = await this.db.from(projects).find({
      orderBy: { createdAt: 'asc', id: 'asc' },
      with: { tasks: true },
    });
    return rows.map((row) => toProject(row, row.tasks.length));
  }

  async get(id: string): Promise<Project> {
    const row = await this.db
      .from(projects)
      .findOne({ where: { id }, with: { tasks: true } });
    if (row === undefined) {
      throw projectNotFound(id);
    }
    return toProject(row, row.tasks.length);
  }

  async create(name: string, owner: string): Promise<Project> {
    const row = await this.db
      .from(projects)
      .insert({ name, owner, auditTrail: [`created by ${owner}`] });
    this.log.debug('Project created', { id: row.id, owner });
    return toProject(row, 0);
  }

  async remove(id: string): Promise<void> {
    if ((await this.db.from(projects).delete({ id })) === 0) {
      throw projectNotFound(id);
    }
  }

  async listTasks(projectId: string, done?: boolean): Promise<Task[]> {
    await this.requireProject(projectId);
    const rows = await this.db.from(tasks).find({
      where: done === undefined ? { projectId } : { projectId, done },
      orderBy: { createdAt: 'asc', id: 'asc' },
    });
    return rows.map(toTask);
  }

  async addTask(projectId: string, title: string, user: string): Promise<Task> {
    const task = await this.db.transaction(async () => {
      const project = await this.lockProject(projectId);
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
    const where = { id: taskId, projectId };
    const rows =
      changes.title === undefined && changes.done === undefined
        ? await this.db.from(tasks).find({ where })
        : await this.db.from(tasks).update(where, changes);
    const row = rows.at(0);
    if (row === undefined) {
      throw notFound(`Task ${taskId} does not exist.`);
    }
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

  private async requireProject(id: string): Promise<void> {
    if (!(await this.db.from(projects).exists({ id }))) {
      throw projectNotFound(id);
    }
  }

  private async lockProject(id: string): Promise<ProjectRow> {
    const rows = await this.db
      .from(projects)
      .rows(sql`select * from projects where id = ${id} for update`);
    const row = rows.at(0);
    if (row === undefined) {
      throw projectNotFound(id);
    }
    return row;
  }
}

function projectNotFound(id: string): Error {
  return notFound(`Project ${id} does not exist.`);
}

function toProject(row: ProjectRow, taskCount: number): Project {
  return {
    id: row.id,
    name: row.name,
    owner: row.owner,
    createdAt: row.createdAt.toISOString(),
    taskCount,
    auditTrail: row.auditTrail,
  };
}

function toTask(row: TaskRow): Task {
  return {
    id: row.id,
    title: row.title,
    done: row.done,
    createdBy: row.createdBy,
  };
}
