# @tessellation/storage

File storage for Tessellation: one API over Amazon S3 and compatible services
such as Cloudflare R2 and MinIO, a local directory, or memory. It has no
dependencies besides core. Needs Node.js 26 or later.

```sh
pnpm add @tessellation/core @tessellation/storage
```

```ts
await bootstrapApplication({ providers: [provideStorage()] });

const storage = inject(Storage);
await storage.put(`avatars/${user.id}`, body.image);

const avatar = await storage.get(`avatars/${user.id}`);
const bytes = await avatar?.bytes();
```

```yaml
storage:
  backend: ${env:STORAGE:-local}
  directory: data/files # local
  bucket: acme-files # s3
  region: eu-west-1
  accessKeyId: ${env:AWS_ACCESS_KEY_ID}
  secretAccessKey: ${env:AWS_SECRET_ACCESS_KEY}
```

## Files

- `put(key, content, { contentType })` takes a string, bytes, a `Blob` or
  `File`, or a stream. Large content is uploaded in parts of 8 MB, without
  holding it all in memory. A file is replaced only once all of the new one has
  arrived.
- `get(key, { range })` returns the file, or undefined. Read its content once,
  from `body`, `bytes()` or `text()`.
- `stat(key)` returns its size, type, `etag` and time, or undefined.
- `delete(key)` deletes it, if it exists.
- `list(prefix)` iterates over files in key order.

A key is a path such as `avatars/7.png`. Keys with `..`, empty parts,
backslashes or control characters are refused, so that they cannot reach other
files. The content type is whatever the upload said: before showing users'
files on your own site, allow only types you expect.

Inside [`interruptible()`](../core/README.md#interrupting-work), these end when
the signal aborts, and so does reading a file's content. `put()` also stops
waiting for its content, and deletes the parts that it had uploaded. The old file
stays, or the new one has replaced it: `put()` never leaves part of one.

## Send files to browsers

`storedFile()` of [`@tessellation/http`](../http#files-and-static-assets) answers
a request with a stored file. Browsers can then seek in audio and video, and
don't download what they have:

```ts
r.get('/avatars/:id', {
  handler: ({ params }) =>
    storedFile(inject(Storage), `avatars/${params.id}`, { maxAge: '1h' }),
});
```

## Let browsers upload and download directly

With the `s3` backend, a signed URL works for a while without credentials, so
large files need not pass through the application:

```ts
r.post('/avatar-uploads', {
  middleware: [authenticated()],
  handler: async () => ({
    url: await inject(Storage).uploadUrl(`avatars/${principal().id}`, {
      contentType: 'image/png',
      expiresIn: '5m',
    }),
  }),
});
```

The browser sends the file with `PUT` and the same `Content-Type`. Pass `size`
to accept only that many bytes. `downloadUrl(key, { filename })` is the same for
`GET`. The bucket's CORS rules have to allow your site. The other backends have
no signed URLs.

## Backends

| Backend  | Files go to                                                                                                                              |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `local`  | `directory`, for development or a single server with a disk. A key cannot be both a file and a folder, as with `a` and `a/b`             |
| `s3`     | `bucket`, in `region`. For a compatible service set `endpoint`, such as `https://<account>.r2.cloudflarestorage.com` with `region: auto` |
| `memory` | the process, for tests                                                                                                                   |

`prefix` starts the name of every S3 object, so that several environments can
share a bucket. Requests that fail because the service is busy or away are tried
up to four times. A refusal is a `StorageError` with the service's `code`.

For the role of a server or container instead of fixed keys, pass a credentials
provider from the AWS SDK:

```ts
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';

provideStorage({ backend: 's3', credentials: fromNodeProviderChain() });
```

## Several storages

```ts
export const Backups = defineStorage('backups');

providers: [provideStorage(), provideStorage(Backups)];
await inject(Backups).put('2026-01-01.sql', dump);
```

Each is configured under its own name.

## Observability

With `provideMetrics()`: `storage_operation_duration_seconds`, by storage,
operation and `outcome`: `success`, `failure` or `interrupted`. With
`provideTracing()`: a span per operation.
