import {
  bootstrapApplication,
  defineTopic,
  inject,
  provideConfigValues,
  provideHealthServer,
  provideMetrics,
} from '@tessellation/core';
import { provideHttp, provideRoutes, routes, sse } from '@tessellation/http';

const News = defineTopic<string>('news');

await bootstrapApplication({
  providers: [
    provideConfigValues({
      application: { processes: 2 },
      health: { port: Number(process.env['HEALTH_PORT']) },
      http: {
        port: Number(process.env['HTTP_PORT']),
        transport: process.env['HTTP_TRANSPORT'],
      },
      logging: { level: 'warn' },
    }),
    provideHealthServer(),
    provideMetrics(),
    provideHttp(),
    provideRoutes(
      routes('/', (r) => [
        r.get('/pid', { handler: () => process.pid }),
        r.get('/news', {
          handler: () =>
            sse((events) =>
              inject(News).subscribe((data) => {
                events.send({ data });
                events.close();
              }),
            ),
        }),
        r.post('/news', {
          handler: () => {
            inject(News).publish('hello');
          },
        }),
      ]),
    ),
  ],
});
