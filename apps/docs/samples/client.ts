import { createClient } from '@tessellation/http/client';

import type { noteRoutes } from './notes.ts';

const api = createClient<typeof noteRoutes>('https://example.com/api');

const note = await api.post('/notes', { body: { text: 'Buy milk' } });
const pinned = await api.get('/notes', { query: { pinned: 'true' } });

export const texts = [note, ...pinned].map(({ text }) => text);
