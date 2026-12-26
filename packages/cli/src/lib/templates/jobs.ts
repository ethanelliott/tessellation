export const JOBS = `import {
  defineQueue,
  inject,
  Logger,
  provideJob,
  type Provider,
  provideWorker,
} from '@tessellation/core';
__MAIL_IMPORTS__import { Database, __JOB_PROVIDERS__ } from '@tessellation/__DIALECT__';

import { notes } from './schema.ts';

export const AddedNotes = defineQueue<{ id: number }>('added-notes');
__MAILS_QUEUE__
export function jobProviders(): Provider[] {
  return [
    provideQueues(),__JOB_LOCK__
    provideWorker({
      queue: AddedNotes,
      run: async ({ data }) => {
        const note = await inject(Database)
          .from(notes)
          .findOne({ where: { id: data.id } });
        inject(Logger)
          .child('notes')
          .info('A note was added', { id: note?.id, length: note?.text.length });
      },
    }),__MAILS_WORKER__
    provideJob({
      name: 'count-notes',
      schedule: { cron: '0 6 * * *' },__EXCLUSIVE__
      run: async () => {
        const count = await inject(Database).from(notes).count();
        inject(Logger).child('notes').info('Notes', { count });
      },
    }),
  ];
}
`;

export const MAILS_QUEUE = `export const Mails = defineQueue<MailMessage>('mails');
`;

export const MAILS_WORKER = `
    provideWorker({
      queue: Mails,
      run: async ({ data }) => {
        await inject(Mailer).send(data);
      },
      concurrency: 5,
    }),`;

export const ADD_NOTE = `async ({ body }) =>
      created(await inject(Database).from(notes).insert({ text: body.text }))`;

export const ADD_OWNED_NOTE = `async ({ body }) =>
        created(
          await inject(Database)
            .from(notes)
            .insert({ ownerId: principal().id, text: body.text }),
        )`;

export const ADD_NOTE_WITH_JOB = `async ({ body }) => {
      const db = inject(Database);
      const note = await db.transaction(async () => {
        const added = await db.from(notes).insert({ text: body.text });
        await inject(AddedNotes).add({ id: added.id });
        return added;
      });
      return created(note);
    }`;

export const ADD_OWNED_NOTE_WITH_JOB = `async ({ body }) => {
        const db = inject(Database);
        const note = await db.transaction(async () => {
          const added = await db
            .from(notes)
            .insert({ ownerId: principal().id, text: body.text });
          await inject(AddedNotes).add({ id: added.id });
          return added;
        });
        return created(note);
      }`;
