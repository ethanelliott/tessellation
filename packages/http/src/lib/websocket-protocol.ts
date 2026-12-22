import type { CompiledRoute } from './compile.js';
import { websocketRequired } from './error-responder.js';
import { badRequest } from './errors.js';
import type { HttpRequest } from './request.js';
import type { WebSocketOrigins } from './websocket-origins.js';

const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

export function checkProtocols(
  path: string,
  protocols: readonly string[],
): void {
  const invalid = protocols.find((protocol) => !TOKEN.test(protocol));
  if (invalid !== undefined || protocols.length === 0) {
    throw new Error(
      invalid === undefined
        ? `The WebSocket route ${path} needs at least one protocol in protocols, or none set to accept any.`
        : `The WebSocket route ${path} has an invalid protocol ${JSON.stringify(invalid)}: use letters, digits and punctuation without spaces or commas.`,
    );
  }
}

export function checkUpgrade(
  request: HttpRequest,
  { protocols }: Pick<CompiledRoute, 'protocols'>,
  origins: WebSocketOrigins | undefined,
): string {
  if (request.headers['upgrade']?.toLowerCase() !== 'websocket') {
    throw websocketRequired();
  }
  origins?.check(request);
  return chooseProtocol(request, protocols);
}

function chooseProtocol(
  { headers }: HttpRequest,
  supported: readonly string[] | undefined,
): string {
  const offered = (headers['sec-websocket-protocol'] ?? '')
    .split(',')
    .map((protocol) => protocol.trim())
    .filter((protocol) => protocol !== '');
  if (offered.length === 0) {
    return '';
  }
  const chosen =
    supported === undefined
      ? offered[0]
      : offered.find((protocol) => supported.includes(protocol));
  if (chosen === undefined) {
    throw badRequest(
      `This WebSocket speaks ${(supported ?? []).join(', ')}, not ${offered.join(', ')}.`,
      { code: 'unsupported_websocket_protocol' },
    );
  }
  return chosen;
}
