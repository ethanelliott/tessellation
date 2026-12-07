import type { MigrationContext } from '@tessellation/postgres';

export async function up(db: MigrationContext): Promise<void> {
  await db.query(`alter table "projects" alter column "id" drop default`);
  await db.query(
    `alter table "projects" alter column "created_at" set default now()`,
  );
  await db.query(
    `alter table "projects" alter column "audit_trail" drop default`,
  );
  await db.query(
    `alter table "projects" alter column "audit_trail" type jsonb using to_jsonb("audit_trail")`,
  );
  await db.query(
    `alter table "projects" alter column "audit_trail" set default '[]'`,
  );
  await db.query(`alter table "tasks" alter column "id" drop default`);
  await db.query(
    `alter table "tasks" alter column "created_at" set default now()`,
  );
}

export async function down(db: MigrationContext): Promise<void> {
  await db.query(
    `alter table "projects" alter column "id" set default gen_random_uuid()`,
  );
  await db.query(
    `alter table "projects" alter column "created_at" set default clock_timestamp()`,
  );
  await db.query(
    `alter table "projects" add column "audit_trail_text" text[] not null default '{}'`,
  );
  await db.query(
    `update "projects" set "audit_trail_text" = array(select jsonb_array_elements_text("audit_trail"))`,
  );
  await db.query(`alter table "projects" drop column "audit_trail"`);
  await db.query(
    `alter table "projects" rename column "audit_trail_text" to "audit_trail"`,
  );
  await db.query(
    `alter table "tasks" alter column "id" set default gen_random_uuid()`,
  );
  await db.query(
    `alter table "tasks" alter column "created_at" set default clock_timestamp()`,
  );
}
