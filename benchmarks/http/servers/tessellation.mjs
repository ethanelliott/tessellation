// TRANSPORT=uws|node, VALIDATE=1 adds a params schema and a response schema.
import { createApplication, provideConfigValues } from '@tessellation/core';
import { provideHttp, routes } from '@tessellation/http';
import { z } from 'zod';

import { filler, PORT, user } from './common.mjs';

const validate = process.env.VALIDATE === '1';
const User = z.object({
  id: z.string(),
  name: z.string(),
  roles: z.array(z.string()),
  active: z.boolean(),
});

const tree = routes('/', (r) => [
  ...filler.map((path) => r.get(path, { handler: () => null })),
  validate
    ? r.get('/users/:id', {
        params: z.object({ id: z.string() }),
        response: User,
        handler: ({ params }) => user(params.id),
      })
    : r.get('/users/:id', { handler: ({ params }) => user(params.id) }),
]);

await createApplication({
  providers: [
    provideConfigValues({
      http: {
        port: PORT,
        transport: process.env.TRANSPORT ?? 'uws',
        docs: { enabled: false },
        // REQUEST_ID=0 / SECURITY_HEADERS=0 measure what those defaults cost.
        requestId: { enabled: process.env.REQUEST_ID !== '0' },
        securityHeaders: { enabled: process.env.SECURITY_HEADERS !== '0' },
      },
      logging: { level: 'warn' },
    }),
    provideHttp({ routes: [tree] }),
  ],
}).start();
