import { codemod } from '../codemod/codemod.js';

const HTTP = '@tessellation/http';

export const websocketConnection = codemod(HTTP, (source) => {
  for (const specifier of source.imported(HTTP, 'WebSocket')) {
    source.rename(specifier, 'WebSocketConnection');
  }
});
