import Fastify from 'fastify';

import { filler, PORT, user } from './common.mjs';

const app = Fastify({ logger: false });
for (const path of filler) {
  app.get(path, async () => null);
}
app.get('/users/:id', async (request) => user(request.params.id));
await app.listen({ port: PORT });
