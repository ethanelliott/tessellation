import { describe, expect, it, vi } from 'vitest';

import {
  createApplication,
  defineHttpClient,
  FETCH,
  HttpClient,
  type HttpClientOptions,
  Injector,
  MetricsRegistry,
  provide,
  provideConfigValues,
  provideHttpClient,
  provideMetrics,
  runInInjectionContext,
} from '../../index.js';

interface Service {
  readonly client: HttpClient;
  readonly sent: string[];
  readonly answer: (path: string, response?: Response) => Promise<void>;
  readonly waiting: () => Promise<number>;
}

function service(options: HttpClientOptions): Service {
  const sent: string[] = [];
  const open = new Map<string, (response: Response) => void>();
  const injector = Injector.create({
    providers: [
      provideConfigValues({
        metrics: { processMetrics: false },
        logging: { level: 'silent' },
      }),
      provideMetrics(),
      provide(FETCH, {
        useValue: (input) => {
          const { pathname } = new URL(new Request(input).url);
          sent.push(pathname);
          return new Promise<Response>((resolve) =>
            open.set(pathname, resolve),
          );
        },
      }),
    ],
  });
  return {
    sent,
    client: runInInjectionContext(
      injector,
      () =>
        new HttpClient({
          name: 'test',
          baseUrl: 'http://service.test',
          ...options,
        }),
    ),
    answer: async (path, response = Response.json(path)) => {
      await vi.waitFor(() => expect(open.has(path)).toBe(true));
      open.get(path)?.(response);
      open.delete(path);
    },
    waiting: async () => {
      const text = await injector.get(MetricsRegistry).render();
      return Number(
        /http_client_waiting_requests\{client="test"\} (\d+)/.exec(text)?.[1],
      );
    },
  };
}

function settled(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 10));
}

describe('concurrency limit', () => {
  it('sends no more than max at once, and the rest in turn', async () => {
    const { client, sent, answer, waiting } = service({
      concurrency: { max: 2 },
    });
    const all = Promise.all(['/a', '/b', '/c', '/d'].map((p) => client.get(p)));
    await settled();
    expect(sent).toEqual(['/a', '/b']);
    expect(await waiting()).toBe(2);
    await answer('/b');
    await settled();
    expect(sent).toEqual(['/a', '/b', '/c']);
    await answer('/a');
    await answer('/c');
    await answer('/d');
    expect(await all).toEqual(['/a', '/b', '/c', '/d']);
    expect(await waiting()).toBe(0);
    const next = [client.get('/e'), client.get('/f'), client.get('/g')];
    await settled();
    expect(sent.slice(4)).toEqual(['/e', '/f']);
    await answer('/e');
    await answer('/f');
    await answer('/g');
    await Promise.all(next);
  });

  it('counts JSON until its body is read, and request() until its headers arrive', async () => {
    const { client, sent, answer } = service({ concurrency: { max: 1 } });
    let finish = (): void => undefined;
    const slow = (): Response =>
      new Response(
        new ReadableStream({
          start: (controller) => {
            finish = () => controller.close();
          },
        }),
      );
    const first = client.get('/json');
    const second = client.request('/stream');
    await answer('/json', slow());
    await settled();
    expect(sent).toEqual(['/json']);
    finish();
    await first;
    await answer('/stream', slow());
    await second;
    const third = client.get('/after');
    await answer('/after');
    expect(await third).toBe('/after');
    finish();
  });

  it('refuses requests past the queue, and those that wait too long', async () => {
    const { client, sent, answer, waiting } = service({
      concurrency: { max: 1, queue: 1, queueTimeout: 30 },
    });
    const first = client.get('/first');
    const second = client.get('/second');
    await expect(client.get('/third')).rejects.toMatchObject({
      kind: 'overloaded',
      retryable: false,
      message:
        'test: GET http://service.test/third was not sent: 1 requests are out and 1 are waiting.',
    });
    await expect(second).rejects.toThrow(
      'was not sent: it waited 30ms for one of 1 requests to finish.',
    );
    expect(await waiting()).toBe(0);
    await answer('/first');
    await first;
    const last = client.get('/last');
    await answer('/last');
    await last;
    expect(sent).toEqual(['/first', '/last']);
  });

  it('leaves the queue when the caller aborts', async () => {
    const { client, sent, answer } = service({ concurrency: { max: 1 } });
    const first = client.get('/first');
    const controller = new AbortController();
    const { signal } = controller;
    const second = client.get('/second', { signal });
    const third = client.get('/third');
    controller.abort(new Error('changed my mind'));
    await expect(second).rejects.toThrow('changed my mind');
    await expect(client.get('/late', { signal })).rejects.toThrow(
      'changed my mind',
    );
    await answer('/first');
    await answer('/third');
    await Promise.all([first, third]);
    expect(sent).toEqual(['/first', '/third']);
  });

  it('lets others go while a request waits to be retried', async () => {
    const { client, sent, answer } = service({
      concurrency: { max: 1 },
      retries: 1,
      retryDelay: 50,
    });
    const failing = client.get('/failing');
    const other = client.get('/other');
    await answer('/failing', new Response(null, { status: 503 }));
    await answer('/other');
    await other;
    await answer('/failing');
    await failing;
    expect(sent).toEqual(['/failing', '/other', '/failing']);
  });

  it('fails at once while the circuit is open, without waiting', async () => {
    const { client, sent, answer } = service({
      concurrency: { max: 2 },
      circuitBreaker: { failures: 1 },
      retries: 0,
    });
    const slow = client.get('/slow');
    const failing = client.get('/failing');
    const queued = client.get('/queued');
    await answer('/failing', new Response(null, { status: 503 }));
    await expect(failing).rejects.toMatchObject({ kind: 'status' });
    await expect(queued).rejects.toMatchObject({ kind: 'circuit_open' });
    await expect(client.get('/new')).rejects.toMatchObject({
      kind: 'circuit_open',
    });
    await answer('/slow');
    await slow;
    expect(sent).toEqual(['/slow', '/failing']);
  });

  it('refuses limits that make no sense', () => {
    for (const concurrency of [
      { max: 0 },
      { max: 1.5 },
      { max: 1, queue: -1 },
    ]) {
      expect(() => service({ concurrency })).toThrow('concurrency.max of 1');
    }
  });

  it('takes its limits from the configuration', async () => {
    const Service = defineHttpClient('service');
    const start = async (
      code: HttpClientOptions,
      concurrency: Record<string, unknown>,
    ): Promise<HttpClient> => {
      const app = createApplication({
        providers: [
          provide(FETCH, {
            useValue: () => new Promise<Response>(() => undefined),
          }),
          provideHttpClient(Service, {
            baseUrl: 'http://service.test',
            ...code,
          }),
          provideConfigValues({ httpClients: { service: { concurrency } } }),
        ],
      });
      await app.start();
      return app.injector.get(Service);
    };
    const client = await start({ concurrency: { max: 1 } }, { queue: 0 });
    void client.get('/');
    await expect(client.get('/')).rejects.toMatchObject({ kind: 'overloaded' });
    await expect(start({}, { queue: 0 })).rejects.toThrow(
      'httpClients.service.concurrency needs max',
    );
  });
});
