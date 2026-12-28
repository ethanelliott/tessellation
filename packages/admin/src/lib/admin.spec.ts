import { randomUUID } from 'node:crypto';

import {
  type Application,
  AUDIT_STORE,
  type AuditEvent,
  provide,
  provideEncryption,
  tenantScope,
  withTenant,
} from '@tessellation/core';
import { createTestApplication } from '@tessellation/core/testing';
import {
  apiKeyAuth,
  provideAuth,
  provideHttp,
  provideRoutes,
  requireRoles,
  unprocessable,
} from '@tessellation/http';
import { type TestClient, testClient } from '@tessellation/http/testing';
import {
  array,
  bigint,
  boolean,
  bytes,
  check,
  createdAt,
  date,
  decimal,
  deletedAt,
  encrypted,
  id,
  integer,
  json,
  oneOf,
  real,
  relations,
  table,
  text,
  timestamp,
  updatedAt,
  uuid,
  version,
  view,
} from '@tessellation/orm';
import { Database, provideDatabase, sql } from '@tessellation/sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { type AdminOptions, adminRoutes, adminTable } from '../index.js';

const customerTable = table('customers', {
  id: id(),
  name: text(),
  email: text().unique(),
  passwordHash: text().nullable(),
  deletedAt: deletedAt(),
});

const orderTable = table(
  'orders',
  {
    id: uuid().primaryKey().defaultFn(randomUUID),
    customerId: integer(),
    status: oneOf(['new', 'sent']).default('new'),
    amount: integer(),
    paid: boolean().default(false),
    note: text().nullable(),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  { checks: (c) => [check('positive', `${c.amount.sql} > 0`)] },
);

const { customers, orders } = relations(
  { customers: customerTable, orders: orderTable },
  {
    customers: (r) => ({
      orders: r.many('orders', 'customerId'),
    }),
    orders: (r) => ({
      customer: r.one('customers', 'customerId'),
    }),
  },
);

const samples = table(
  'sample_values',
  {
    kind: text(),
    day: date(),
    big: bigint(),
    ratio: real(),
    price: decimal(8, 2),
    at: timestamp(),
    tags: array(text()),
    data: json<unknown>(),
    owner: uuid().nullable(),
    file: bytes().nullable(),
    ssn: encrypted().nullable(),
  },
  { primaryKey: (c) => [c.kind, c.day] },
);

const SCHEMA = [
  sql`create table customers (id integer primary key, name text not null, email text not null unique, password_hash text, deleted_at text)`,
  sql`create table orders (id text primary key, customer_id integer not null references customers (id), status text not null default 'new', amount integer not null constraint positive check (amount > 0), paid integer not null default 0, note text, version integer not null default 1, created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ')), updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ')))`,
  sql`create table sample_values (kind text not null, day text not null, big integer not null, ratio real not null, price integer not null, at text not null, tags text not null, data text not null, owner text, file blob, ssn text, primary key (kind, day))`,
];

let app: Application & AsyncDisposable;
let client: TestClient;
let db: Database;
let audited: AuditEvent[];

const TABLES = [
  adminTable(orders, {
    beforeSave: (values) => {
      if (values.note === 'rude') {
        throw unprocessable('Be kind.');
      }
      return values;
    },
    actions: {
      'Mark as sent': ({ id: order }) =>
        db.from(orders).update({ id: order }, { status: 'sent' }),
      Refuse: () => {
        throw unprocessable('Not today.');
      },
    },
  }),
  customers,
  samples,
];

async function start(options: Partial<AdminOptions> = {}): Promise<void> {
  audited = [];
  app = await createTestApplication({
    config: { sqlite: { path: ':memory:' } },
    providers: [
      provideDatabase(),
      provideEncryption(),
      provideHttp({ prefix: '/app' }),
      provide(AUDIT_STORE, {
        useValue: {
          write: (event) => {
            audited.push(event);
            return Promise.resolve();
          },
        },
      }),
      provideAuth(
        apiKeyAuth({
          keys: (key) => ({
            strategy: 'apiKey',
            claims: {},
            id: key,
            roles: key === 'root' ? ['admin'] : [],
          }),
        }),
      ),
      provideRoutes(
        adminRoutes('/admin', {
          name: 'Shop',
          tables: TABLES,
          database: () => app.get(Database),
          middleware: [requireRoles('admin')],
          ...options,
        }),
      ),
    ],
  });
  db = app.get(Database);
  for (const statement of SCHEMA) {
    await db.query(statement);
  }
  client = testClient(app);
}

beforeEach(() => start());
afterEach(() => app.stop());

const ROOT = { 'x-api-key': 'root' };

function get(path: string): Promise<Response> {
  return client.fetch(`/app/admin${path}`, { headers: ROOT });
}

async function page(path: string): Promise<string> {
  return (await get(path)).text();
}

function post(
  path: string,
  form: Record<string, string> = {},
  headers: Record<string, string> = {},
): Promise<Response> {
  return client.fetch(`/app/admin${path}`, {
    method: 'POST',
    headers: {
      ...ROOT,
      'content-type': 'application/x-www-form-urlencoded',
      ...headers,
    },
    body: new URLSearchParams(form).toString(),
  });
}

function location(response: Response): string {
  expect(response.status).toBe(303);
  return (response.headers.get('location') ?? '').replace('/app/admin', '');
}

function unescaped(text: string): string {
  return text
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&amp;', '&');
}

function formOf(html: string): Record<string, string> {
  const form: Record<string, string> = {};
  for (const [, name = '', rest = ''] of html.matchAll(
    /<select\s+id="[^"]*"\s+name="([^"]+)"[^>]*>(.*?)<\/select>/gs,
  )) {
    form[name] = /value="([^"]*)"\s+selected/.exec(rest)?.[1] ?? '';
  }
  for (const [, name = '', value = ''] of html.matchAll(
    /<textarea[^>]*name="([^"]+)"[^>]*>\n(.*?)<\/textarea>/gs,
  )) {
    form[name] = unescaped(value);
  }
  for (const [tag] of html.matchAll(/<input[^>]*>/g)) {
    const name = /name="([^"]+)"/.exec(tag)?.[1] ?? '';
    form[name] = unescaped(/value="([^"]*)"/.exec(tag)?.[1] ?? '');
  }
  return form;
}

async function ada(): Promise<number> {
  const { id: customer } = await db
    .from(customers)
    .insert({ name: 'Ada', email: 'ada@b.co', passwordHash: 'scrypt:x' });
  return customer;
}

async function order(values: { note?: string } = {}): Promise<string> {
  const customerId = await ada();
  const added = await db
    .from(orders)
    .insert({ customerId, amount: 5, ...values });
  return added.id;
}

describe('who may use the admin site', () => {
  it('is up to the middleware', async () => {
    expect((await client.get('/app/admin/orders')).status).toBe(401);
    const other = await client.fetch('/app/admin/orders', {
      headers: { 'x-api-key': 'someone' },
    });
    expect(other.status).toBe(403);
    expect(location(await get(''))).toBe('/orders');
    const response = await get('/orders');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-security-policy')).toContain(
      "default-src 'none'",
    );
  });

  it('sends browsers to sign in', async () => {
    await app.stop();
    await start({ signInPage: '/sign-in' });
    const response = await client.fetch('/app/admin/orders?q=1');
    expect(response.headers.get('location')).toBe(
      '/sign-in?next=%2Fapp%2Fadmin%2Forders%3Fq%3D1',
    );
  });

  it('refuses forms from other sites', async () => {
    const response = await post(
      '/customers/new',
      {},
      { 'sec-fetch-site': 'cross-site' },
    );
    expect(response.status).toBe(403);
  });
});

describe('lists', () => {
  it('show rows with links to them and to those they point at', async () => {
    const key = await order({ note: '<b>first</b>' });
    const html = await page('/orders');
    expect(html).toContain(`href="/app/admin/orders/rows/${key}"`);
    expect(html).toContain('href="/app/admin/customers/rows/1"');
    expect(html).toMatch(/>\s*Ada\s*</);
    expect(html).toContain('&lt;b&gt;first&lt;/b&gt;');
    expect(await page('/customers')).not.toMatch(/password|scrypt/i);
    expect((await get('/nothing')).status).toBe(404);
  });

  it('are searched, filtered, sorted and paged', async () => {
    await db.from(customers).insertMany(
      Array.from({ length: 120 }, (_, index) => ({
        name: `Person ${String(index + 1).padStart(3, '0')}`,
        email: `${index + 1}@b.co`,
      })),
    );
    const names = async (query: string): Promise<string[]> =>
      (await page(`/customers?${query}`)).match(/Person \d+/g) ?? [];

    expect(await names('')).toHaveLength(50);
    expect(await names('page=3')).toHaveLength(20);
    expect((await names('sort=-name'))[0]).toBe('Person 120');
    expect(await names('q=person+01')).toHaveLength(10);
    expect(await names('q=7&sort=name')).toContain('Person 007');
    expect(await names('is:email=9%40b.co')).toEqual(['Person 009']);
    expect((await get('/customers?is:passwordHash=x')).status).toBe(400);
    expect((await get('/orders?is:amount=x')).status).toBe(400);
    expect((await get('/customers?sort=passwordHash&page=x')).status).toBe(200);
    expect(await page('/customers?q=person&page=2')).toContain(
      'href="?q=person&amp;page=3"',
    );
    await order();
    expect(await page('/orders?is:status=sent')).toContain('No rows.');
    expect(await page('/orders?is:paid=false')).not.toContain('No rows.');
  });
});

describe('rows', () => {
  it('are added with the defaults of the table', async () => {
    const customer = await ada();
    const form = formOf(await page('/orders/new'));
    expect(form).toEqual({
      'to:id': '',
      'to:customerId': '',
      'to:status': 'new',
      'to:amount': '',
      'to:paid': 'false',
      'to:note': '',
    });
    const refused = await post('/orders/new', { ...form, 'to:note': 'Hi' });
    expect(refused.status).toBe(422);
    const again = await refused.text();
    expect(again).toContain('Amount is required.');
    expect(formOf(again)['to:note']).toBe('Hi');

    const path = location(
      await post('/orders/new', {
        ...form,
        'to:customerId': String(customer),
        'to:amount': '12',
      }),
    );
    const [stored] = await db.from(orders).find();
    expect(stored).toMatchObject({ amount: 12, note: null, status: 'new' });
    expect(path).toBe(`/orders/rows/${stored.id}?done=created`);
    expect(await page(path)).toContain('Added.');
    expect(audited).toMatchObject([
      {
        action: 'admin.created',
        actor: { id: 'root' },
        target: { type: 'orders', id: stored.id },
      },
    ]);
  });

  it('are changed where the form was', async () => {
    const key = await order({ note: 'line\nline' });
    const path = `/orders/rows/${key}`;
    const form = formOf(await page(path));
    expect(form).toMatchObject({ 'to:note': 'line\nline', 'to:amount': '5' });

    await db.from(orders).update({ id: key }, { status: 'sent' });
    const changed = { ...form, 'to:note': 'line\r\ntwo' };
    expect(location(await post(path, changed))).toBe(`${path}?done=saved`);
    expect(await db.from(orders).findOne({ id: key })).toMatchObject({
      note: 'line\ntwo',
      status: 'sent',
      version: 3,
    });
    expect(audited.at(-1)).toMatchObject({
      action: 'admin.updated',
      details: { columns: ['note'] },
    });

    const late = await post(path, { ...form, 'to:note': '' });
    expect(late.status).toBe(422);
    expect(await late.text()).toContain('Someone else changed this row');
    expect(
      location(await post(path, { 'to:note': '', 'was:note': 'line\ntwo' })),
    ).toBe(`${path}?done=saved`);
    expect(await db.from(orders).findOne()).toMatchObject({ note: null });
    expect(audited).toHaveLength(2);
    await post(path, formOf(await page(path)));
    expect(audited).toHaveLength(2);
  });

  it('say what is wrong with a change', async () => {
    const key = await order();
    await db.from(customers).insert({ name: 'Bo', email: 'bo@b.co' });
    const path = `/orders/rows/${key}`;
    const problem = async (
      at: string,
      form: Record<string, string>,
    ): Promise<string> => {
      const response = await post(at, form);
      expect(response.status).toBe(422);
      const html = await response.text();
      return /role="alert">([^<]+)</.exec(html)?.[1] ?? '';
    };
    const amount = { 'was:amount': '5' };
    expect(await problem(path, { ...amount, 'to:amount': '-1' })).toBe(
      'This breaks the rule positive.',
    );
    expect(await problem(path, { ...amount, 'to:amount': 'x' })).toBe(
      'Some values are not right.',
    );
    expect(await problem(path, { 'to:note': 'rude' })).toBe('Be kind.');
    expect(
      await problem('/customers/rows/2', {
        'was:email': 'bo@b.co',
        'to:email': 'ada@b.co',
      }),
    ).toBe('Another row has this email already.');
    expect(await problem(`${path}/action`, { action: 'Refuse' })).toBe(
      'Not today.',
    );
    expect(audited).toEqual([]);
  });

  it('are deleted and restored', async () => {
    const key = await order();
    expect(await page('/customers/rows/1')).toContain(
      'href="/app/admin/orders?is%3AcustomerId=1"',
    );
    expect(location(await post('/customers/rows/1/delete'))).toBe(
      '/customers?done=deleted',
    );
    expect(await page('/customers')).toContain('No rows.');
    expect(await page('/customers?deleted=1')).toMatch(/>\s*Ada\s*</);
    expect(await page('/customers/rows/1')).toContain('Restore');
    await post('/customers/rows/1/restore');
    expect(await page('/customers')).toMatch(/>\s*Ada\s*</);
    await post(`/orders/rows/${key}/delete`);
    expect(await db.from(orders).count()).toBe(0);
    expect((await get(`/orders/rows/${key}`)).status).toBe(404);
    expect(audited.map(({ action }) => action)).toEqual([
      'admin.deleted',
      'admin.restored',
      'admin.deleted',
    ]);
  });

  it('take actions', async () => {
    const key = await order();
    const path = `/orders/rows/${key}`;
    expect(await page(path)).toContain('value="Mark as sent"');
    const sent = await post(`${path}/action`, { action: 'Mark as sent' });
    expect(location(sent)).toBe(`${path}?done=action`);
    expect(await db.from(orders).findOne()).toMatchObject({ status: 'sent' });
    expect((await post(`${path}/action`, { action: 'toString' })).status).toBe(
      404,
    );
  });
});

describe('values', () => {
  it('refuses a long number in no time', async () => {
    const started = performance.now();
    const response = await get(
      `/sample_values?is:ratio=${'0'.repeat(200_000)}x`,
    );

    expect(response.status).toBe(400);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('of every kind are read and written', async () => {
    const form = {
      'to:kind': 'a/b, c%',
      'to:day': '2026-02-03',
      'to:big': '90071992547',
      'to:ratio': '-1.5e3',
      'to:price': '12.50',
      'to:at': '2026-02-03T04:05',
      'to:tags': '["x","y"]',
      'to:data': '{"a": [1]}',
      'to:owner': '',
    };
    const path = location(await post('/sample_values/new', form));
    const stored = await db.from(samples).findOne();
    expect(stored).toMatchObject({
      kind: 'a/b, c%',
      day: '2026-02-03',
      big: 90_071_992_547n,
      ratio: -1500,
      price: '12.50',
      at: new Date('2026-02-03T04:05:00.000Z'),
      tags: ['x', 'y'],
      data: { a: [1] },
      owner: null,
    });
    await db
      .from(samples)
      .update(
        { day: '2026-02-03' },
        { file: new Uint8Array(12), ssn: '078-05' },
      );
    const html = await page(path);
    expect(html).toContain('12 bytes');
    expect(html).toContain('Encrypted');
    expect(html).not.toContain('078-05');
    const shown = formOf(html);
    expect(shown).toMatchObject({
      'to:at': '2026-02-03T04:05:00.000',
      'to:big': '90071992547',
    });
    expect(shown).not.toHaveProperty('to:kind');
    await post(path, shown);
    expect(audited).toHaveLength(1);

    const wrong = await post(path, {
      ...shown,
      'to:big': '1.5',
      'to:ratio': 'NaN',
      'to:at': 'now',
      'to:price': '1.505',
      'to:tags': '[1]',
      'to:data': '{',
      'to:owner': 'me',
    });
    const problems = (await wrong.text()).match(/has to [^<]+/g);
    expect(problems).toEqual([
      'has to be a whole number.',
      'has to be a number.',
      'has to fit 8 digits, 2 of them after the point.',
      'has to be a date and time.',
      'has to be a list, as JSON, of strings.',
      'has to be JSON.',
      'has to be a UUID.',
    ]);
    expect((await get('/sample_values/rows/a')).status).toBe(404);
    expect((await get('/sample_values/rows/a,x')).status).toBe(404);
  });
});

describe('options', () => {
  it('leave what the database computes, and the tenant, to be filled in', async () => {
    const lines = table('lines', {
      id: id(),
      tenantId: text().scopedTo(tenantScope),
      price: integer(),
      double: integer().generatedAs('price * 2'),
    });
    const totals = view(
      'line_totals',
      { tenantId: text().primaryKey(), total: integer() },
      {
        as: 'select tenant_id, sum(double) as total from lines group by tenant_id',
      },
    );
    await app.stop();
    await start({
      tables: [lines, totals],
      middleware: [
        requireRoles('admin'),
        (_context, next) => withTenant('acme', next),
      ],
    });
    await db.query(
      sql`create table lines (id integer primary key, tenant_id text not null, price integer not null, double integer generated always as (price * 2) stored)`,
    );
    await db.query(
      sql`create view line_totals as select tenant_id, sum(double) as total from lines group by tenant_id`,
    );

    expect(await page('/lines/new')).not.toContain('to:double');
    const added = await post('/lines/new', { 'to:price': '21' });
    expect(added.status).toBe(303);
    expect(await page('/lines/rows/1')).toContain('42');

    const list = await page('/line_totals');
    expect(list).toContain('42');
    expect(list).not.toContain('line_totals/new');
    expect((await get('/line_totals/new')).status).toBe(404);
    const shown = await page('/line_totals/rows/acme');
    expect(shown).toContain('42');
    expect(shown).not.toContain('to:total');
    expect(shown).not.toContain('/delete');
  });

  it('limit what can be done', async () => {
    await app.stop();
    await start({
      tables: [
        adminTable(customers, {
          title: ({ name, email }) => `${name} at ${email}`,
          list: ['id'],
          readOnly: true,
        }),
        adminTable(orders, {
          create: false,
          delete: false,
          hide: ['note'],
          readOnly: ['amount'],
        }),
      ],
    });
    const key = await order({ note: 'private' });
    expect(await page('/customers')).toContain('Ada at ada@b.co');
    expect(await page('/customers/rows/1')).not.toContain('Save');
    expect(await page('/orders')).not.toContain('/new"');
    const path = `/orders/rows/${key}`;
    expect(await page(path)).not.toMatch(/private|Delete/);
    for (const at of [
      '/orders/new',
      '/customers/new',
      '/customers/rows/1/delete',
      `${path}/delete`,
    ]) {
      expect((await post(at, { a: '' })).status).toBe(404);
    }
    await post(path, { 'to:amount': '7', 'to:note': 'x', 'to:id': 'y' });
    expect(await db.from(orders).findOne()).toMatchObject({
      amount: 5,
      note: 'private',
    });
  });

  it('are checked', () => {
    const routes = (tables: AdminOptions['tables']) => () =>
      adminRoutes('/admin', {
        tables,
        database: () => db,
        middleware: [requireRoles('admin')],
      });
    expect(routes([])).toThrow('one or more tables');
    expect(routes([orders, orderTable])).toThrow('each once');
    expect(routes([adminTable(customers, { list: ['passwordHash'] })])).toThrow(
      'Add it to show',
    );
  });
});
