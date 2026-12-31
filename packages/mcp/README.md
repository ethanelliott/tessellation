# @tessellation/mcp

Offers the routes of a [Tessellation](../../README.md) application to language
models as tools, over the
[Model Context Protocol](https://modelcontextprotocol.io). It uses the official
SDK, and serves clients of the 2026-07-28 revision and of the 2025 ones. Needs
Node.js 26 or later.

```sh
pnpm add @tessellation/core @tessellation/http @tessellation/mcp
```

```ts
import { provideMcp } from '@tessellation/mcp';

const noteRoutes = routes('/notes', { tags: ['notes'] }, (r) => [
  r.get('/', {
    name: 'list_notes',
    tool: true,
    summary: 'List notes',
    description: 'The newest first. Use "search" to find one by its text.',
    query: z.object({ search: z.string().optional() }),
    response: z.array(Note),
    handler: ({ query }) => inject(Notes).list(query.search),
  }),
]);

providers: [
  provideRoutes(noteRoutes),
  provideMcp({ middleware: [authenticated()] }),
  provideHttp({ prefix: '/api' }),
];
```

The endpoint is `/api/mcp` here: `path` under the server's prefix. Connect a
client to it, with the credentials the API takes:

```sh
claude mcp add --transport http notes https://notes.example/api/mcp --header "x-api-key: ..."
```

## Choosing the tools

No route is a tool until it says so. `tool: true` on a group offers every route
inside, except those with `tool: false`. A tool is described by the route's
`name`, `summary` and `description`; give an object where a model needs other
words:

```ts
r.delete('/:id', {
  tool: {
    name: 'delete_note',
    description: 'Deletes a note for good. Ask before using it.',
  },
  handler,
});
```

- **Names** default to the route's `operationId` or `name`, else its method and
  path, such as `get_api_notes_id`.
- **Arguments** are the path and query parameters by name, and the request body
  as `body`, with the schemas of the route.
- **Hints:** `readOnly`, `destructive` and `idempotent` follow from the method.
  Set them where that is wrong, such as a `POST` that only searches. Clients use
  them to decide what to ask a person about; they protect nothing.
- **API versions:** a client that sends the `api-version` header has the tools of
  that version, and any other client those of the default.
- **Refused on start:** two tools with one name, WebSockets, and routes that take
  uploads or forms but no JSON.

## What a call does

A call sends a request through the whole pipeline in memory: middleware, auth,
validation, rate limits, logging and error handling. It has the address and
the headers of the client's request, credentials included. So a tool can do what
that client could do over HTTP, and no more.

- A response that is an object is returned as structured content, with its schema
  listed. Other JSON and text are returned as text, and images and sound as such.
- An error is returned as its problem details, for the model to read and correct.
- A client that disconnects or cancels aborts the route's `signal`.
- The call counts towards rate limits as well as the message that carried it.

## Security

- `middleware` guards the endpoint itself. Without `authenticated()` there, anyone
  can list the tools. Calling one still needs whatever its route needs.
- A request with an `Origin` header is refused unless `http.cors.origins` lists
  it, so that a web page can't reach a server on a developer's machine.
- What tools return may hold text other people wrote, which a model may take for
  instructions. Offer only the routes it needs.

## Resources, prompts and other tools

`configure` adds what isn't a route, with the SDK. It runs for each message, in
the request's injection context:

```ts
provideMcp({
  instructions: 'Notes belong to the signed-in person.',
  configure: (server) => {
    const notes = inject(Notes);
    server.registerResource(
      'latest',
      'notes://latest',
      { description: 'The latest note', mimeType: 'text/plain' },
      async (uri) => ({
        contents: [{ uri: uri.href, text: await notes.latest() }],
      }),
    );
  },
});
```
