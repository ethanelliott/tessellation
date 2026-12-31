# @tessellation/mail

Email for Tessellation: typed messages over SMTP or any other service, with
logs, metrics and tracing, and a mailbox for tests. Needs Node.js 26 or later.

```sh
pnpm add @tessellation/core @tessellation/mail
```

```ts
await bootstrapApplication({
  providers: [provideMail({ from: 'Shop <hello@shop.example>' })],
});

await inject(Mailer).send({
  to: { name: user.name, address: user.email },
  subject: 'Welcome',
  text: `Hello ${user.name}, good to have you.`,
  html: html`<p>Hello <b>${user.name}</b>, good to have you.</p>`,
});
```

```yaml
mail:
  url: ${env:SMTP_URL} # smtp://user:pass@smtp.example.com:587
```

## Messages

- An address is `ada@example.com`, `Ada <ada@example.com>` or
  `{ name, address }`. `to`, `cc` and `bcc` also take a list. One string is
  always one address, so a form field with a comma in it cannot add recipients.
- `text` is required, for readers and clients that show no HTML. `html` takes
  what `html` from `@tessellation/http` builds, which escapes what users wrote,
  or a string that you have escaped yourself.
- `attachments` hold their `content`. With a `contentId`, `html` can show one
  with `<img src="cid:...">`.
- `headers` adds others, such as `List-Unsubscribe`.

`send()` resolves with `{ id, rejected }` once the server took the message.
`rejected` lists recipients it refused while taking others. When it took none,
`send()` throws a `MailError`, whose `temporary` says whether trying again later
may work.

Inside [`interruptible()`](../core/README.md#interrupting-work), `send()` ends
when the signal aborts, and the message isn't sent. Once the server has all of
it, `send()` waits for the answer instead, since the message may arrive.

## Send from a job

A mail server can be slow or away, so send from a
[job queue](../core#job-queues) rather than while a request waits:

```ts
provideWorker({
  queue: Welcomes,
  run: async ({ data }) => {
    try {
      await inject(Mailer).send(welcome(data));
    } catch (error) {
      if (error instanceof MailError && !error.temporary) {
        throw new UnrecoverableError(error.message);
      }
      throw error;
    }
  },
});
```

To queue a whole message, use `storedMail()`. Jobs are kept as JSON, which can't hold
the bytes of an attachment, so it makes them text and `send()` turns them back:

```ts
export const Mails = defineQueue<StoredMail>('mails');

await inject(Mails).add(storedMail(message));

provideWorker({
  queue: Mails,
  run: async ({ data }) => {
    await inject(Mailer).send(data);
  },
});
```

Large attachments don't belong in a queue. Put them in a
[storage](../storage), and attach them in the worker.

## Configuration

| Setting          | Default    | Meaning                                                                                                                                      |
| ---------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `transport`      | `smtp`     | `log` writes messages to the log instead of sending them, in development                                                                     |
| `from`           |            | Sender of messages that name none                                                                                                            |
| `url`            |            | `smtp://` or `smtps://` URL; or `host`, `port`, `username`, `password`                                                                       |
| `tls`            | `starttls` | `starttls` encrypts before anything is sent, or fails; `implicit`, which `smtps://` means, encrypts from the start; `off` sends in the clear |
| `maxConnections` | `5`        | Connections to keep open to the server                                                                                                       |
| `timeout`        | `30s`      | Give up connecting, or waiting for the server, after this long                                                                               |

A local catch-all such as Mailpit has no TLS: use
`url: smtp://localhost:1025` with `tls: off`.

## Other services

Provide `MAIL_TRANSPORT` to send through an HTTP API:

```ts
class PostmarkTransport implements MailTransport {
  async send(message: OutgoingMessage) {
    // Call the API with message.from.address, message.to, message.subject...
    return { id, rejected: [] };
  }
}

provide(MAIL_TRANSPORT, { useFactory: () => new PostmarkTransport() });
```

## Testing

```ts
const mailbox = new TestMailbox();
const running = await createTestApplication({
  ...app,
  providers: [...app.providers, provideTestMail(mailbox)],
});

await signUp('ada@example.com');
expect(mailbox.to('ada@example.com')[0]?.subject).toBe('Welcome');
```

List `provideTestMail()` after `provideMail()`.

## Observability

With `provideMetrics()`: `mail_send_duration_seconds`, by `outcome`: `success`,
`failure` or `interrupted`. With `provideTracing()`: a span per message. Logs name
a message by its id, never by its recipients, except with `transport: log`.
