import { inject } from '@tessellation/core';
import { routes } from '@tessellation/http';
import { boolean, id, table, text } from '@tessellation/orm';
import { rowSchema } from '@tessellation/orm/zod';
import { Database } from '@tessellation/sqlite';
import { z } from 'zod';

export const notes = table('notes', {
  id: id(),
  text: text(),
  pinned: boolean().default(false),
});

const Note = rowSchema(notes, ['id', 'text', 'pinned']);

export const noteRoutes = routes('/notes', (r) => [
  r.get('/', {
    query: z.object({ pinned: z.stringbool().default(false) }),
    response: z.array(Note),
    handler: ({ query }) => inject(Database).from(notes).find({ where: query }),
  }),
  r.post('/', {
    body: z.object({ text: z.string().min(1) }),
    response: { 201: Note },
    handler: ({ body }) => inject(Database).from(notes).insert(body),
  }),
]);
