/** A response with a status outside 2xx, thrown by a client from `createClient()`. */
export class HttpClientError extends Error {
  override readonly name = 'HttpClientError';
  readonly status: number;

  constructor(
    request: Request,
    readonly response: Response,
    /** The decoded body: problem details for errors the server answers. */
    readonly body: unknown,
  ) {
    super(
      `${request.method} ${request.url} answered ${response.status}: ${describe(body, response)}`,
    );
    this.status = response.status;
  }
}

function describe(body: unknown, response: Response): string {
  if (typeof body === 'object' && body !== null && 'detail' in body) {
    return String(body.detail);
  }
  return response.statusText;
}
