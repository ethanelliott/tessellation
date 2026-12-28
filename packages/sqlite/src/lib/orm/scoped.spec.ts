import {
  acrossTenants,
  createApplication,
  provideConfigValues,
  tenantScope,
  withTenant,
} from '@tessellation/core';
import {
  type Column,
  createdAt,
  deletedAt,
  id,
  integer,
  max,
  relations,
  table,
  text,
  unique,
} from '@tessellation/orm';
import { describe, expect, it, onTestFinished } from 'vitest';

import { Database, provideDatabase, sql } from '../../index.js';

const tenantId = (): Column<string, false, true, false> =>
  text().scopedTo(tenantScope);

const projectTable = table(
  'projects',
  {
    id: id(),
    tenantId: tenantId(),
    slug: text(),
    budget: integer().default(0),
    createdAt: createdAt(),
    deletedAt: deletedAt(),
  },
  { indexes: (c) => [unique(c.tenantId, c.slug)] },
);
const tagTable = table('tags', {
  id: id(),
  tenantId: tenantId(),
  name: text(),
});
const projectTags = table('project_tags', {
  tenantId: tenantId(),
  projectId: integer(),
  tagId: integer(),
});

const { projects, tasks, projectsWithTasks } = relations(
  {
    projects: projectTable,
    tasks: table('tasks', {
      id: id(),
      tenantId: tenantId(),
      projectId: integer(),
      title: text(),
    }),
    projectsWithTasks: projectTable,
    tagTable,
    projectTags,
  },
  {
    projects: (r) => ({
      tags: r.manyToMany('tagTable', 'projectTags', {
        from: 'projectId',
        to: 'tagId',
      }),
    }),
    tasks: (r) => ({ project: r.one('projects', 'projectId') }),
    projectsWithTasks: (r) => ({
      tasks: r.many('tasks', 'projectId'),
    }),
  },
);

async function start(): Promise<Database> {
  const app = createApplication({
    providers: [
      provideConfigValues({ sqlite: { path: ':memory:' } }),
      provideDatabase(),
    ],
  });
  onTestFinished(() => app.stop());
  await app.start();
  const db = app.injector.get(Database);
  await db.query(sql`create table projects (
    id integer primary key, tenant_id text not null, slug text not null,
    budget integer not null default 0,
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    deleted_at text)`);
  await db.query(
    sql`create unique index projects_slug on projects (tenant_id, slug)`,
  );
  await db.query(
    sql`create table tags (id integer primary key, tenant_id text not null, name text not null)`,
  );
  await db.query(
    sql`create table project_tags (tenant_id text not null, project_id integer not null, tag_id integer not null)`,
  );
  await db.query(
    sql`create table tasks (id integer primary key, tenant_id text not null, project_id integer not null, title text not null)`,
  );
  return db;
}

async function seeded(): Promise<Database> {
  const db = await start();
  await withTenant('acme', async () => {
    await db.from(projectTable).insertMany([
      { slug: 'launch', budget: 10 },
      { slug: 'site', budget: 20 },
    ]);
    await db.from(tasks).insert({ projectId: 1, title: 'plan' });
  });
  await withTenant('globex', async () => {
    await db.from(projectTable).insert({ slug: 'launch', budget: 500 });
    await db.from(tasks).insertMany([
      { projectId: 1, title: 'spy on acme' },
      { projectId: 3, title: 'build' },
    ]);
  });
  return db;
}

describe('scopedTo()', () => {
  it('reads only the rows in scope', async () => {
    const db = await seeded();
    await withTenant('globex', async () => {
      const repository = db.from(projectTable);
      expect(await repository.find({ select: ['slug', 'tenantId'] })).toEqual([
        { slug: 'launch', tenantId: 'globex' },
      ]);
      expect(
        await repository.find({
          where: { or: [{ tenantId: 'acme' }, { slug: 'site' }] },
        }),
      ).toEqual([]);
      expect(await repository.findOne({ id: 1 })).toBeUndefined();
      expect(await repository.withDeleted().count()).toBe(1);
      expect(await repository.exists({ slug: 'site' })).toBe(false);
      expect(
        await repository.aggregate({ select: { most: max('budget') } }),
      ).toEqual([{ most: 500 }]);
    });
    expect(
      await acrossTenants(() =>
        db.from(projectTable).count({ slug: 'launch' }),
      ),
    ).toBe(2);
    await expect(db.from(projectTable).find()).rejects.toThrow('withTenant()');
  });

  it('changes only the rows in scope', async () => {
    const db = await seeded();
    await withTenant('globex', async () => {
      const repository = db.from(projectTable);
      expect(await repository.update({ id: 1 }, { budget: 0 })).toEqual([]);
      expect(await repository.increment({ id: 1 }, { budget: 1 })).toEqual([]);
      expect(await repository.delete({ slug: 'site' })).toBe(0);
      expect(await repository.purge({ slug: 'site' })).toBe(0);
      expect(await repository.delete({ slug: 'launch' })).toBe(1);
    });
    await withTenant('acme', async () => {
      expect(await db.from(projectTable).find({ select: ['budget'] })).toEqual([
        { budget: 10 },
        { budget: 20 },
      ]);
    });
  });

  it('refuses to write another scope', async () => {
    const db = await seeded();
    await withTenant('globex', async () => {
      const repository = db.from(projectTable);
      await expect(
        repository.insert({ slug: 'mole', tenantId: 'acme' }),
      ).rejects.toThrow('only be written with the current tenantId');
      await expect(
        repository.update({ slug: 'launch' }, { tenantId: 'acme' }),
      ).rejects.toThrow('only be written with the current tenantId');
      await expect(
        repository.upsertMany([{ slug: 'new' }, { id: 1, slug: 'taken' }], {
          conflict: ['id'],
        }),
      ).rejects.toThrow('conflicts with a row outside its scopedTo() column');
      expect(await repository.count()).toBe(1);
      const own = await repository.upsert(
        { slug: 'launch', budget: 7 },
        { conflict: ['tenantId', 'slug'] },
      );
      expect(own).toMatchObject({ id: 3, budget: 7, tenantId: 'globex' });
    });
    const added = await acrossTenants(() =>
      db.from(projectTable).insert({ slug: 'x', tenantId: 'initech' }),
    );
    expect(added.tenantId).toBe('initech');
  });

  it('keeps relations and filters over them in scope', async () => {
    const db = await seeded();
    await withTenant('acme', async () => {
      const tag = await db.from(tagTable).insert({ name: 'urgent' });
      await db.from(projectTags).insert({ projectId: 1, tagId: tag.id });
      expect(
        await db.from(projectsWithTasks).find({
          select: ['slug'],
          with: { tasks: { select: ['title'] } },
        }),
      ).toEqual([
        { slug: 'launch', tasks: [{ title: 'plan' }] },
        { slug: 'site', tasks: [] },
      ]);
      expect(
        await db
          .from(projectsWithTasks)
          .count({ tasks: { some: { title: 'spy on acme' } } }),
      ).toBe(0);
      expect(
        await db.from(projects).count({ tags: { some: { name: 'urgent' } } }),
      ).toBe(1);
    });
    await withTenant('globex', async () => {
      expect(
        await db.from(tasks).find({
          select: ['title'],
          with: { project: { select: ['slug'] } },
        }),
      ).toEqual([
        { title: 'spy on acme', project: null },
        { title: 'build', project: { slug: 'launch' } },
      ]);
      expect(await db.from(tasks).count({ project: { slug: 'launch' } })).toBe(
        1,
      );
      await db.from(projectTags).insert({ projectId: 3, tagId: 1 });
      expect(
        await db
          .from(projects)
          .find({ select: ['slug'], with: { tags: true } }),
      ).toEqual([{ slug: 'launch', tags: [] }]);
    });
  });
});
