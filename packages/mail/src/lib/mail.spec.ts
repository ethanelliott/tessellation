import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import tls from 'node:tls';
import { inspect } from 'node:util';

import {
  type Application,
  createApplication,
  type FinishedSpan,
  LOG_SINK,
  type LogRecord,
  MetricsRegistry,
  provide,
  provideConfigValues,
  type Provider,
  provideTracing,
  runCommand,
} from '@tessellation/core';
import { SMTPServer, type SMTPServerOptions } from 'smtp-server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  Mailer,
  MailError,
  type MailMessage,
  provideMail,
  provideTestMail,
  TestMailbox,
} from '../index.js';

interface Received {
  readonly from: string | undefined;
  readonly to: string[];
  readonly secure: boolean;
  readonly user: string | undefined;
  readonly source: string;
}

const apps: Application[] = [];
const servers: SMTPServer[] = [];

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(resolve);
        }),
    ),
  );
});

async function smtp(
  options: SMTPServerOptions = {},
): Promise<{ port: number; received: Received[] }> {
  const received: Received[] = [];
  const server = new SMTPServer({
    authOptional: true,
    disabledCommands: ['STARTTLS'],
    onAuth: ({ username, password }, _session, done) => {
      if (password === 'p@ss') {
        done(null, { user: username });
      } else {
        done(new Error('Wrong password.'));
      }
    },
    onData: (stream, session, done) => {
      void text(stream).then((source) => {
        const { mailFrom, rcptTo } = session.envelope;
        received.push({
          from: mailFrom === false ? undefined : mailFrom.address,
          to: rcptTo.map(({ address }) => address),
          secure: session.secure,
          user: session.user === undefined ? undefined : String(session.user),
          source,
        });
        done();
      });
    },
    ...options,
  });
  server.on('error', () => undefined);
  servers.push(server);
  const listening = server.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => {
    listening.once('listening', resolve);
  });
  return { port: (listening.address() as AddressInfo).port, received };
}

async function start(
  mail: Record<string, unknown>,
  ...providers: Provider[]
): Promise<{
  app: Application;
  mailer: Mailer;
  logs: LogRecord[];
  spans: FinishedSpan[];
}> {
  const logs: LogRecord[] = [];
  const spans: FinishedSpan[] = [];
  const app = createApplication({
    providers: [
      provideConfigValues({ mail, logging: { level: 'debug' } }),
      provide(LOG_SINK, { useValue: { write: (record) => logs.push(record) } }),
      provideTracing({ exporters: [{ export: (span) => spans.push(span) }] }),
      provideMail({ from: 'Shop <hello@shop.example>' }),
      ...providers,
    ],
  });
  apps.push(app);
  await app.start();
  return { app, mailer: app.injector.get(Mailer), logs, spans };
}

const WELCOME = {
  to: 'ada@example.com',
  subject: 'Welcome',
  text: 'Hello Ada.',
} satisfies MailMessage;

async function failure(sending: Promise<unknown>): Promise<unknown> {
  return sending.then(
    () => undefined,
    (error: unknown) => error,
  );
}

describe('Mailer', () => {
  it('sends a message over SMTP, with logs, metrics and a span', async () => {
    const { port, received } = await smtp();
    const { app, mailer, logs, spans } = await start({
      url: `smtp://me%40shop:p%40ss@127.0.0.1:${port}`,
      tls: 'off',
    });
    const { id, rejected } = await mailer.send({
      to: ['ada@example.com', { name: 'Bo, "B"', address: 'bo@example.com' }],
      cc: 'Cy <cy@example.com>',
      bcc: 'di@example.com',
      replyTo: 'help@shop.example',
      subject: 'Grüße\r\nBcc: eve@example.com',
      text: 'Plain words',
      html: { value: '<p>Marked words</p>' },
      attachments: [
        { filename: 'a.txt', content: new TextEncoder().encode('attached') },
      ],
      headers: { 'X-Kind': 'welcome\r\nX-Evil: 1' },
    });
    expect(rejected).toEqual([]);
    expect(received).toHaveLength(1);
    const [message] = received;
    expect(message).toMatchObject({
      from: 'hello@shop.example',
      to: [
        'ada@example.com',
        'bo@example.com',
        'cy@example.com',
        'di@example.com',
      ],
      user: 'me@shop',
      secure: false,
    });
    const { source } = message;
    expect(source).toContain('From: Shop <hello@shop.example>');
    expect(source).toContain('Reply-To: help@shop.example');
    expect(source).toContain(`Message-ID: ${id}`);
    expect(source).toContain('Plain words');
    expect(source).toContain('<p>Marked words</p>');
    expect(source).toContain(Buffer.from('attached').toString('base64'));
    expect(source).not.toMatch(/^(Bcc|X-Evil):/im);
    expect(source).not.toContain('di@example.com');

    expect(spans.map(({ name }) => name)).toContain('mail send');
    expect(await app.injector.get(MetricsRegistry).render()).toContain(
      'mail_send_duration_seconds_count{outcome="success"} 1',
    );
    expect(JSON.stringify(logs)).not.toContain('example.com');
  });

  it('refuses to send in the clear unless told to', async () => {
    const { port, received } = await smtp();
    const { mailer } = await start({ host: '127.0.0.1', port });
    expect(await failure(mailer.send(WELCOME))).toBeInstanceOf(MailError);
    expect(received).toEqual([]);
  });

  it('encrypts, and checks the certificate', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'mail-'));
    const [key, cert] = [join(directory, 'key'), join(directory, 'cert')];
    execFileSync(
      'openssl',
      `req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=localhost -addext subjectAltName=DNS:localhost -keyout ${key} -out ${cert}`.split(
        ' ',
      ),
      { stdio: 'ignore' },
    );
    const own = { key: readFileSync(key), cert: readFileSync(cert, 'utf8') };
    rmSync(directory, { recursive: true });
    const later = await smtp({ ...own, disabledCommands: [] });
    const always = await smtp({ ...own, secure: true });
    const settings = [
      { url: `smtp://localhost:${later.port}` },
      { url: `smtps://localhost:${always.port}` },
    ];
    const trusted = tls.getCACertificates('default');
    for (const mail of settings) {
      const { mailer } = await start(mail);
      expect(await failure(mailer.send(WELCOME))).toBeInstanceOf(MailError);
    }
    try {
      tls.setDefaultCACertificates([...trusted, own.cert]);
      for (const mail of settings) {
        const { mailer } = await start(mail);
        await mailer.send(WELCOME);
      }
    } finally {
      tls.setDefaultCACertificates(trusted);
    }
    expect([...later.received, ...always.received]).toMatchObject([
      { secure: true },
      { secure: true },
    ]);
  });

  it('refuses a URL it cannot read, without its password', async () => {
    const failed = await start({ url: 'smtp://me:hun/ter2@mail:587' }).catch(
      (error: unknown) => error,
    );
    expect(inspect(failed)).toContain('mail.url is not a valid URL');
    expect(inspect(failed)).not.toContain('ter2');
  });

  it('says whether trying again may help', async () => {
    const refusing = (code: number): SMTPServerOptions => ({
      onRcptTo: (_address, _session, done) => {
        done(Object.assign(new Error('No.'), { responseCode: code }));
      },
    });
    const cases = [
      [refusing(550), false],
      [refusing(451), true],
    ] as const;
    for (const [options, temporary] of cases) {
      const { port } = await smtp(options);
      const { mailer } = await start({ host: '127.0.0.1', port, tls: 'off' });
      expect(await failure(mailer.send(WELCOME))).toMatchObject({
        name: 'MailError',
        temporary,
      });
    }
    const { mailer, app } = await start({
      host: '127.0.0.1',
      port: 1,
      tls: 'off',
    });
    expect(await failure(mailer.send(WELCOME))).toMatchObject({
      temporary: true,
    });
    expect(await app.injector.get(MetricsRegistry).render()).toContain(
      'mail_send_duration_seconds_count{outcome="failure"} 1',
    );
    const { port } = await smtp();
    const wrong = await start({
      url: `smtp://me:wrong@127.0.0.1:${port}`,
      tls: 'off',
    });
    expect(await failure(wrong.mailer.send(WELCOME))).toMatchObject({
      temporary: false,
    });
  });

  it('reports the recipients the server refused', async () => {
    const { port, received } = await smtp({
      onRcptTo: ({ address }, _session, done) => {
        done(address.startsWith('gone') ? new Error('No such user.') : null);
      },
    });
    const { mailer, logs } = await start({
      host: '127.0.0.1',
      port,
      tls: 'off',
    });
    const { rejected } = await mailer.send({
      ...WELCOME,
      to: ['gone@example.com', 'ada@example.com'],
    });
    expect(rejected).toEqual(['gone@example.com']);
    expect(received).toMatchObject([{ to: ['ada@example.com'] }]);
    expect(logs.filter(({ level }) => level === 'warn')).toHaveLength(1);
  });

  it('finishes sending before it stops', async () => {
    const { port, received } = await smtp();
    const { app, mailer } = await start({
      host: '127.0.0.1',
      port,
      tls: 'off',
      maxConnections: 1,
    });
    const sending = [1, 2, 3].map(() => mailer.send(WELCOME));
    await app.stop();
    await Promise.all(sending);
    expect(received).toHaveLength(3);
  });

  it('writes to the log in development', async () => {
    const { mailer, logs } = await start({ transport: 'log' });
    await mailer.send(WELCOME);
    expect(
      logs.find(({ message }) => message.startsWith('Message not sent')),
    ).toMatchObject({
      fields: { to: ['ada@example.com'], text: 'Hello Ada.' },
    });
  });

  it('has doctor refuse to go to production with the log', async () => {
    const { app } = await start({ transport: 'log' });
    const write = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true);
    try {
      expect(await runCommand(app, ['doctor'])).toBe(1);
      expect(write.mock.calls.join('')).toContain(
        'Mails are written to the log, not sent',
      );
    } finally {
      write.mockRestore();
    }
  });

  it('keeps messages for tests', async () => {
    const mailbox = new TestMailbox();
    const { mailer } = await start({}, provideTestMail(mailbox));
    await mailer.send(WELCOME);
    await mailer.send({ ...WELCOME, to: 'Bo <bo@example.com>', from: 'x@y.z' });
    expect(mailbox.messages).toHaveLength(2);
    expect(mailbox.to('bo@example.com')).toMatchObject([
      {
        from: { address: 'x@y.z' },
        to: [{ name: 'Bo', address: 'bo@example.com' }],
      },
    ]);
  });

  it('takes one address where one is meant', async () => {
    const mailbox = new TestMailbox();
    const { mailer } = await start({}, provideTestMail(mailbox));
    const wrong = [
      'ada@example.com, eve@example.com',
      'ada@example.com\r\nBcc: eve@example.com',
      'Ada <ada@example.com>, <eve@example.com>',
      'ada',
      '',
      { name: 'Ada', address: 'ada@example.com>,<eve@example.com' },
    ];
    for (const to of wrong) {
      await expect(mailer.send({ ...WELCOME, to })).rejects.toThrow(
        'is not one email address',
      );
    }
    await expect(mailer.send({ ...WELCOME, to: [] })).rejects.toThrow(
      'no recipients',
    );
    expect(mailbox.messages).toEqual([]);
  });

  it('does not start without a server', async () => {
    await expect(start({})).rejects.toThrow('There is no mail server');
  });
});
