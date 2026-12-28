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
          .findOne({ id: data.id });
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

export const ADD_NOTE = `({ body }) => inject(Database).from(notes).insert(body)`;

export const ADD_OWNED_NOTE = `({ body }) =>
        inject(Database)
          .from(notes)
          .insert({ ...body, ownerId: principal().id })`;

export const ADD_NOTE_WITH_JOB = `({ body }) => {
      const db = inject(Database);
      return db.transaction(async () => {
        const note = await db.from(notes).insert(body);
        await inject(AddedNotes).add({ id: note.id });
        return note;
      });
    }`;

export const ADD_OWNED_NOTE_WITH_JOB = `({ body }) => {
        const db = inject(Database);
        return db.transaction(async () => {
          const note = await db
            .from(notes)
            .insert({ ...body, ownerId: principal().id });
          await inject(AddedNotes).add({ id: note.id });
          return note;
        });
      }`;
