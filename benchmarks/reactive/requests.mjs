import { firstValueFrom, forkJoin, from, map, of } from 'rxjs';

import {
  BenchRequest,
  compare,
  ReplySink,
  startApp,
  table,
} from './harness.mjs';

const IN_FLIGHT = 64;
const MS = Number(process.env.BENCH_MS ?? 400);
const ROUNDS = Number(process.env.BENCH_ROUNDS ?? 9);

const user = (id) => ({
  id,
  name: 'Ada Lovelace',
  roles: ['admin'],
  active: true,
});
const load = async (id) => user(id);
const orders = async (id) => [{ id: 1, owner: id }];
const visible = ({ id, name }) => ({ id, name });

const { app, engine } = await startApp((r) => [
  r.get('/value/:id', { handler: ({ params }) => user(params.id) }),
  r.get('/async/:id', { handler: async ({ params }) => load(params.id) }),
  r.get('/of/:id', {
    handler: ({ params }) => firstValueFrom(of(user(params.id))),
  }),
  r.get('/from/:id', {
    handler: ({ params }) => firstValueFrom(from(load(params.id))),
  }),
  r.get('/two-async/:id', {
    handler: async ({ params: { id } }) => {
      const [owner, list] = await Promise.all([load(id), orders(id)]);
      return { ...visible(owner), orders: list.length };
    },
  }),
  r.get('/two-rx/:id', {
    handler: ({ params: { id } }) =>
      firstValueFrom(
        forkJoin([from(load(id)).pipe(map(visible)), orders(id)]).pipe(
          map(([owner, list]) => ({ ...owner, orders: list.length })),
        ),
      ),
  }),
]);

function rate(path) {
  return new Promise((resolve) => {
    const started = performance.now();
    const deadline = started + MS;
    let open = 0;
    let completed = 0;
    const start = () => {
      if (performance.now() >= deadline) {
        if (open === 0) {
          resolve(completed / ((performance.now() - started) / 1000));
        }
        return;
      }
      open += 1;
      engine.handle(new BenchRequest(`/${path}/42`), new ReplySink(finish));
    };
    const finish = () => {
      open -= 1;
      completed += 1;
      start();
    };
    for (let i = 0; i < IN_FLIGHT; i += 1) {
      start();
    }
  });
}

table(
  'One value',
  { unit: 'requests/s, in process, without a network' },
  await compare(
    {
      'a value': 'value',
      'an async function': 'async',
      'an Observable of a value': 'of',
      'an Observable of a promise': 'from',
    },
    ROUNDS,
    rate,
  ),
);
table(
  'Two loads, combined',
  { unit: 'requests/s, in process, without a network' },
  await compare(
    { 'Promise.all': 'two-async', forkJoin: 'two-rx' },
    ROUNDS,
    rate,
  ),
);
await app.stop();
