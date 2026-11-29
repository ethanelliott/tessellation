import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import { inject, Logger } from '@tessellation/core';
import { conflict, notFound } from '@tessellation/http';

import { ProjectsConfig } from '../config.ts';

export interface ProjectRecord {
  id: string;
  name: string;
  owner: string;
  createdAt: string;
  taskCount: number;
  /** Internal: never declared in a response schema, so never sent. */
  auditTrail: string[];
}

export interface TaskRecord {
  id: string;
  title: string;
  done: boolean;
  createdBy: string;
}

/**
 * Stores projects in memory. It stands in for a database: it "connects" in a
 * start hook, reports readiness, and "disconnects" when the app shuts down.
 * Like any class, it is provided in root without being listed anywhere.
 */
export class ProjectStore implements AsyncDisposable {
  private readonly log = inject(Logger).child('projects');
  private readonly limits = inject(ProjectsConfig);
  private readonly projects = new Map<string, ProjectRecord>();
  private readonly tasks = new Map<string, TaskRecord[]>();
  private connected = false;

  async connect(): Promise<void> {
    await sleep(25); // pretend to open a connection pool
    this.connected = true;
    this.log.info('Store connected');
  }

  /** For the readiness check. */
  ping(): boolean {
    return this.connected;
  }

  list(): ProjectRecord[] {
    return [...this.projects.values()];
  }

  get(id: string): ProjectRecord {
    const project = this.projects.get(id);
    if (project === undefined) {
      throw notFound(`Project ${id} does not exist.`);
    }
    return project;
  }

  create(name: string, owner: string): ProjectRecord {
    const project: ProjectRecord = {
      id: randomUUID(),
      name,
      owner,
      createdAt: new Date().toISOString(),
      taskCount: 0,
      auditTrail: [`created by ${owner}`],
    };
    this.projects.set(project.id, project);
    this.tasks.set(project.id, []);
    this.log.debug('Project created', { id: project.id, owner });
    return project;
  }

  remove(id: string): void {
    this.get(id);
    this.projects.delete(id);
    this.tasks.delete(id);
  }

  listTasks(projectId: string, done?: boolean): TaskRecord[] {
    this.get(projectId);
    const tasks = this.tasks.get(projectId) ?? [];
    return done === undefined
      ? tasks
      : tasks.filter((task) => task.done === done);
  }

  addTask(projectId: string, title: string, user: string): TaskRecord {
    const project = this.get(projectId);
    const tasks = this.tasks.get(projectId) ?? [];
    if (tasks.length >= this.limits.maxTasksPerProject) {
      throw conflict(
        `A project can have at most ${this.limits.maxTasksPerProject} tasks.`,
      );
    }
    const task: TaskRecord = {
      id: randomUUID(),
      title,
      done: false,
      createdBy: user,
    };
    tasks.push(task);
    project.taskCount = tasks.length;
    project.auditTrail.push(`task added by ${user}`);
    return task;
  }

  updateTask(
    projectId: string,
    taskId: string,
    changes: { title?: string | undefined; done?: boolean | undefined },
  ): TaskRecord {
    const task = this.listTasks(projectId).find(
      (candidate) => candidate.id === taskId,
    );
    if (task === undefined) {
      throw notFound(`Task ${taskId} does not exist.`);
    }
    if (changes.title !== undefined) task.title = changes.title;
    if (changes.done !== undefined) task.done = changes.done;
    return task;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    this.connected = false;
    this.log.info('Store disconnected', { projects: this.projects.size });
  }
}
