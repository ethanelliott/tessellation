// The ceiling for uWebSockets.js: its own router, no framework.
import { createRequire } from 'node:module';

import { filler, PORT, user } from './common.mjs';

const uws = createRequire(import.meta.resolve('@tessellation/http'))(
  'uWebSockets.js',
);
const app = uws.App();
for (const path of filler) app.get(path, (response) => response.end('null'));
app.get('/users/:id', (response, request) => {
  const body = JSON.stringify(user(request.getParameter(0)));
  response.cork(() =>
    response.writeHeader('content-type', 'application/json').end(body),
  );
});
app.listen(PORT, () => undefined);
