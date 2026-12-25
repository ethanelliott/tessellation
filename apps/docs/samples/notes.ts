import { inject } from '@tessellation/core';
import { created, routes } from '@tessellation/http';
import { boolean, id, table, text } from '@tessellation/orm';
import { Database } from '@tessellation/sqlite';
import { z } from 'zod';

export const notes = table('notes', {
  id: id(),
  text: text(),
  pinned: boolean().default(false),
});

const Note = z.object({ id: z.int(), text: z.string(), pinned: z.boolean() });

export const noteRoutes = routes('/notes', (r) => [
  r.get('/', {
    query: z.object({ pinned: z.stringbool().default(false) }),
    response: z.array(Note),
    handler: ({ query }) => inject(Database).from(notes).find({ where: query }),
  }),
  r.post('/', {
    body: z.object({ text: z.string().min(1) }),
    response: { 201: Note },
    handler: async ({ body }) =>
      created(await inject(Database).from(notes).insert(body)),
  }),
]);
