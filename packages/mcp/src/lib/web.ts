import {
  type HttpRequest,
  reply,
  type Reply,
  StreamBody,
} from '@tessellation/http';

export async function toRequest(
  request: HttpRequest,
  signal: AbortSignal,
): Promise<Request> {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (value !== undefined) {
      headers.set(name, value);
    }
  }
  const body = Buffer.from(await request.body());
  return new Request(new URL(request.path, 'http://mcp.invalid'), {
    method: request.method,
    headers,
    signal,
    ...(body.byteLength === 0 ? {} : { body }),
  });
}

export async function toReply(
  response: Response,
): Promise<Reply<StreamBody | string>> {
  const headers = Object.fromEntries(response.headers);
  const { body, status } = response;
  if (body === null || !isEventStream(response)) {
    return reply(status, await response.text(), headers);
  }
  return reply(
    status,
    new StreamBody(
      () => body.values(),
      true,
      () => body.cancel(),
    ),
    headers,
  );
}

function isEventStream({ headers }: Response): boolean {
  return headers.get('content-type')?.startsWith('text/event-stream') === true;
}
