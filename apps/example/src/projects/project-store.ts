import { inject, Logger } from '@tessellation/core';
import { conflict, notFound } from '@tessellation/http';
import { Database, sql } from '@tessellation/postgres';

import { ProjectsConfig } from '../config.ts';

export interface ProjectRecord {
  id: string;
  name: string;
  owner: string;
  createdAt: string;
  taskCount: number;
  auditTrail: string[];
}

export interface TaskRecord {
  id: string;
  title: string;
  done: boolean;
  createdBy: string;
}

interface ProjectRow {
  id: string;
  name: string;
  owner: string;
  created_at: Date;
  task_count: number;
  audit_trail: string[];
}

interface TaskRow {
  id: string;
  title: string;
  done: boolean;
  created_by: string;
}

const PROJECT = sql`
  select p.id, p.name, p.owner, p.created_at, p.audit_trail,
    (select count(*)::int from tasks t where t.project_id = p.id) as task_count
  from projects p`;

const TASK = sql`select id, title, done, created_by from tasks`;

export class ProjectStore {
  private readonly db = inject(Database);
  private readonly log = inject(Logger).child('projects');
  private readonly limits = inject(ProjectsConfig);

  async list(): Promise<ProjectRecord[]> {
    const rows = await this.db.many<ProjectRow>(
      sql`${PROJECT} order by p.created_at, p.id`,
    );
    return rows.map(toProject);
  }

  async get(id: string): Promise<ProjectRecord> {
    const row = await this.db.one<ProjectRow>(
      sql`${PROJECT} where p.id = ${id}`,
    );
    if (row === undefined) {
      throw notFound(`Project ${id} does not exist.`);
    }
    return toProject(row);
  }

  async create(name: string, owner: string): Promise<ProjectRecord> {
    const row = await this.db.one<ProjectRow>(sql`
      insert into projects (name, owner, audit_trail)
      values (${name}, ${owner}, array[${`created by ${owner}`}::text])
      returning id, name, owner, created_at, audit_trail, 0 as task_count`);
    if (row === undefined) {
      throw new Error('Inserting the project returned no row.');
    }
    const project = toProject(row);
    this.log.debug('Project created', { id: project.id, owner });
    return project;
  }

  async remove(id: string): Promise<void> {
    const { rowCount } = await this.db.query(
      sql`delete from projects where id = ${id}`,
    );
    if (rowCount === 0) {
      throw notFound(`Project ${id} does not exist.`);
    }
  }

  async listTasks(projectId: string, done?: boolean): Promise<TaskRecord[]> {
    await this.get(projectId);
    const filter = done === undefined ? sql`` : sql`and done = ${done}`;
    const rows = await this.db.many<TaskRow>(
      sql`${TASK} where project_id = ${projectId} ${filter} order by created_at, id`,
    );
    return rows.map(toTask);
  }

  addTask(projectId: string, title: string, user: string): Promise<TaskRecord> {
    return this.db.transaction(async () => {
      const locked = await this.db.value<number>(sql`
        select (select count(*)::int from tasks where project_id = p.id)
        from projects p where p.id = ${projectId} for update`);
      if (locked === undefined) {
        throw notFound(`Project ${projectId} does not exist.`);
      }
      if (locked >= this.limits.maxTasksPerProject) {
        throw conflict(
          `A project can have at most ${this.limits.maxTasksPerProject} tasks.`,
        );
      }
      const row = await this.db.one<TaskRow>(sql`
        insert into tasks (project_id, title, created_by)
        values (${projectId}, ${title}, ${user})
        returning id, title, done, created_by`);
      await this.db.query(sql`
        update projects
        set audit_trail = array_append(audit_trail, ${`task added by ${user}`}::text)
        where id = ${projectId}`);
      if (row === undefined) {
        throw new Error('Inserting the task returned no row.');
      }
      return toTask(row);
    });
  }

  async updateTask(
    projectId: string,
    taskId: string,
    changes: { title?: string | undefined; done?: boolean | undefined },
  ): Promise<TaskRecord> {
    await this.get(projectId);
    const row = await this.db.one<TaskRow>(sql`
      update tasks
      set title = coalesce(${changes.title ?? null}, title),
          done = coalesce(${changes.done ?? null}, done)
      where id = ${taskId} and project_id = ${projectId}
      returning id, title, done, created_by`);
    if (row === undefined) {
      throw notFound(`Task ${taskId} does not exist.`);
    }
    return toTask(row);
  }

  async totals(): Promise<{ projects: number; tasks: number }> {
    const row = await this.db.one<{ projects: number; tasks: number }>(sql`
      select (select count(*)::int from projects) as projects,
             (select count(*)::int from tasks) as tasks`);
    return row ?? { projects: 0, tasks: 0 };
  }
}

function toProject(row: ProjectRow): ProjectRecord {
  return {
    id: row.id,
    name: row.name,
    owner: row.owner,
    createdAt: row.created_at.toISOString(),
    taskCount: row.task_count,
    auditTrail: row.audit_trail,
  };
}

function toTask(row: TaskRow): TaskRecord {
  return {
    id: row.id,
    title: row.title,
    done: row.done,
    createdBy: row.created_by,
  };
}
