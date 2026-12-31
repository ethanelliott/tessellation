import { type AddressInfo, createServer, type Server } from 'node:net';
import type { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { setTimeout as sleep } from 'node:timers/promises';

import {
  createApplication,
  interruptible,
  MetricsRegistry,
  provideConfigValues,
  type Provider,
} from '@tessellation/core';
import { SMTPServer } from 'smtp-server';
import { expect, it, onTestFinished } from 'vitest';

import {
  Mailer,
  type MailMessage,
  provideMail,
  provideTestMail,
  TestMailbox,
} from '../index.js';

const left = new Error('The client left.');

function message(subject: string, size = 10): MailMessage {
  return {
    to: 'ada@example.com',
    subject,
    text: 'Hello Ada.',
    attachments: [{ filename: 'a.bin', content: Buffer.alloc(size, 'a') }],
  };
}

async function listening(server: Server): Promise<number> {
  await new Promise<void>((resolve) => {
    server.once('listening', resolve);
  });
  return (server.address() as AddressInfo).port;
}

interface Mails {
  readonly port: number;
  readonly received: string[];
  readonly dropped: string[];
}

async function smtp(
  onData: (deliver: () => void) => void,
  whenDataStarts: () => Promise<unknown> = () => Promise.resolve(),
): Promise<Mails> {
  const received: string[] = [];
  const dropped: string[] = [];
  const read = async (stream: Readable, done: () => void): Promise<void> => {
    try {
      await whenDataStarts();
      const source = await text(stream);
      onData(() => {
        received.push(/^Subject: (.*)$/m.exec(source)?.[1]?.trim() ?? '');
        done();
      });
    } catch (error) {
      dropped.push(String(error));
    }
  };
  const server = new SMTPServer({
    authOptional: true,
    disabledCommands: ['STARTTLS'],
    onData: (stream, _session, done) => void read(stream, done),
  });
  server.on('error', () => undefined);
  onTestFinished(
    () =>
      new Promise<void>((resolve) => {
        server.close(resolve);
      }),
  );
  const port = await listening(server.listen(0, '127.0.0.1'));
  return { port, received, dropped };
}

async function start(
  port: number,
  ...providers: Provider[]
): Promise<{ mailer: Mailer; metrics: () => Promise<string> }> {
  const app = createApplication({
    providers: [
      provideConfigValues({
        mail: { host: '127.0.0.1', port, tls: 'off', maxConnections: 1 },
        logging: { level: 'silent' },
      }),
      provideMail({ from: 'Shop <hello@shop.example>' }),
      ...providers,
    ],
  });
  onTestFinished(() => app.stop());
  await app.start();
  return {
    mailer: app.injector.get(Mailer),
    metrics: async () => app.injector.get(MetricsRegistry).render(),
  };
}

async function interrupted(
  work: () => Promise<unknown>,
  after = 50,
): Promise<{ outcome: unknown; tookMs: number }> {
  const client = new AbortController();
  const running = interruptible(client.signal, work).catch(
    (error: unknown) => error,
  );
  await sleep(after);
  const startedAt = performance.now();
  client.abort(left);
  const outcome = await running;
  return { outcome, tookMs: performance.now() - startedAt };
}

it('stops waiting for a connection, without sending the message', async () => {
  const free = Promise.withResolvers<undefined>();
  const { port, received } = await smtp((deliver) => {
    void free.promise.then(deliver);
  });
  const { mailer, metrics } = await start(port);
  const first = mailer.send(message('first'));
  const { outcome, tookMs } = await interrupted(() =>
    mailer.send(message('second')),
  );
  expect(outcome).toBe(left);
  expect(tookMs).toBeLessThan(500);
  free.resolve(undefined);
  await first;
  await mailer.send(message('third'));
  expect(received).toEqual(['first', 'third']);
  expect(await metrics()).toContain(
    'mail_send_duration_seconds_count{outcome="interrupted"} 1',
  );
});

it('stops waiting for a server that does not answer', async () => {
  const server = createServer().listen(0, '127.0.0.1');
  onTestFinished(() => void server.close());
  const { mailer } = await start(await listening(server));
  const { outcome, tookMs } = await interrupted(() =>
    mailer.send(message('first')),
  );
  expect(outcome).toBe(left);
  expect(tookMs).toBeLessThan(500);
});

it('stops handing over a message part way, and the server drops it', async () => {
  const reading = Promise.withResolvers<undefined>();
  const { port, received, dropped } = await smtp(
    (deliver) => {
      deliver();
    },
    () => reading.promise,
  );
  const { mailer } = await start(port);
  const { outcome, tookMs } = await interrupted(
    () => mailer.send(message('large', 20 * 1024 * 1024)),
    300,
  );
  expect(outcome).toBe(left);
  expect(tookMs).toBeLessThan(500);
  reading.resolve(undefined);
  await mailer.send(message('next'));
  expect(received).toEqual(['next']);
  expect(dropped).toEqual([
    'Error: Connection closed before the message was received in full',
  ]);
});

it('waits for the answer once the server has all of the message', async () => {
  const client = new AbortController();
  const { port, received } = await smtp((deliver) => {
    client.abort(left);
    setTimeout(deliver, 100);
  });
  const { mailer } = await start(port);
  await interruptible(client.signal, () => mailer.send(message('first')));
  expect(client.signal.aborted).toBe(true);
  expect(received).toEqual(['first']);
});

it('sends nothing once the signal has aborted, whatever sends it', async () => {
  const mailbox = new TestMailbox();
  const { mailer } = await start(1, provideTestMail(mailbox));
  const { outcome } = await interrupted(async () => {
    await sleep(100);
    await mailer.send(message('first'));
  });
  expect(outcome).toBe(left);
  expect(mailbox.messages).toEqual([]);
});
