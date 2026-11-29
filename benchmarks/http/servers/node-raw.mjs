// The ceiling for pure-JavaScript servers: node:http with no framework.
import { createServer } from 'node:http';

import { PORT, user } from './common.mjs';

createServer((request, response) => {
  if (request.method === 'GET' && request.url.startsWith('/users/')) {
    const body = JSON.stringify(user(request.url.slice(7)));
    response.writeHead(200, {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(body),
    });
    response.end(body);
  } else {
    response.writeHead(404).end();
  }
}).listen(PORT);
