import cluster from 'node:cluster';

import { ApplicationConfig } from '../application/application-config.js';
import type { Application } from '../application/application.js';
import { EXIT_GRACE } from '../application/lingering.js';
import {
  type GuardOptions,
  ProcessGuard,
} from '../application/process-guard.js';
import { HealthConfig } from '../health/health-server.js';
import { ProbeListener } from '../health/probe-listener.js';
import { Logger } from '../logging/logger.js';
import { combinedAnswer } from './combined-probes.js';
import { PROCESS_NUMBER } from './supervised-process.js';
import { type Child, Supervisor } from './supervisor.js';

export async function superviseApplication(
  app: Application,
  count: number,
  options: Pick<GuardOptions, 'signals' | 'handleErrors'>,
): Promise<never> {
  const log = app.injector.get(Logger).child('application');
  const { shutdownDelay, shutdownTimeout } =
    app.injector.get(ApplicationConfig);
  const supervisor = new Supervisor({
    count,
    log,
    fork,
    stopTimeout:
      shutdownTimeout === 0
        ? Infinity
        : shutdownDelay + shutdownTimeout + EXIT_GRACE,
  });
  const finished = Promise.withResolvers<undefined>();
  const guard = new ProcessGuard(
    async () => {
      supervisor.stop();
      await finished.promise;
    },
    { ...options, log: () => log, exitOnRepeat: true },
  );
  guard.install();

  const probes = await listenForProbes(app, supervisor);
  log.info('Starting processes', { processes: count });
  const code = await supervisor.run();
  await probes?.close();
  await app.stop();
  finished.resolve(undefined);
  process.exit(Math.max(code, Number(process.exitCode ?? 0)));
}

async function listenForProbes(
  app: Application,
  supervisor: Supervisor,
): Promise<ProbeListener | undefined> {
  const settings = app.injector.get(HealthConfig, { optional: true });
  if (settings === undefined) {
    return undefined;
  }
  const log = app.injector.get(Logger).child('health');
  const probes = new ProbeListener(
    (path) => combinedAnswer(path, settings, supervisor),
    log,
  );
  await probes.listen(settings);
  log.info('Health server listening', { port: probes.address?.port });
  return probes;
}

function fork(number: number): Child {
  const worker = cluster.fork({ [PROCESS_NUMBER]: String(number) });
  worker.on('error', () => undefined);
  return {
    pid: worker.process.pid,
    send: (message) => {
      if (worker.isConnected()) {
        worker.send(message);
      }
    },
    kill: () => {
      worker.process.kill('SIGKILL');
    },
    onMessage: (receive) => {
      worker.on('message', receive);
    },
    onExit: (exited) => {
      worker.on('exit', exited);
    },
  };
}
