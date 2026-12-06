import { serve } from '@hono/node-server';
import { Hono } from 'hono';

import { filler, PORT, user } from './common.mjs';

const app = new Hono();
for (const path of filler) {
  app.get(path, (context) => context.json(null));
}
app.get('/users/:id', (context) => context.json(user(context.req.param('id'))));
serve({ fetch: app.fetch, port: PORT });
