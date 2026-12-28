import type { Logger } from '@tessellation/core';

import type { HttpSettings } from '../config.js';
import { bunTransport } from './bun.js';
import { certificateFiles, readCertificate } from './certificate.js';
import { nodeTransport } from './node.js';
import type { Transport, TransportOptions, TransportTls } from './transport.js';

const HOW_TO_INSTALL =
  'Add it to the application as https://ethanelliott.github.io/tessellation/http/configuration#the-faster-server says';

function isNotInstalled(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    error.code === 'ERR_MODULE_NOT_FOUND' &&
    error.message.includes("'uWebSockets.js'")
  );
}

export async function selectTransport(
  { transport, tls }: HttpSettings,
  log: Logger,
): Promise<Transport> {
  const onBun = process.versions['bun'] !== undefined;
  if (transport === 'node' || (transport === 'auto' && tls !== undefined)) {
    return nodeTransport;
  }
  if (transport === 'bun' || (transport === 'auto' && onBun)) {
    return bunTransport;
  }

  try {
    const { uwsTransport } = await import('./uws.js');
    return await uwsTransport();
  } catch (error) {
    const missing = isNotInstalled(error);
    if (transport === 'uws') {
      throw new Error(
        missing
          ? `The uws transport needs uWebSockets.js, which is not installed. ${HOW_TO_INSTALL}.`
          : 'The uws transport could not be loaded.',
        { cause: error },
      );
    }
    if (missing) {
      log.warn(
        `uWebSockets.js is not installed; using node:http, which is slower. ${HOW_TO_INSTALL}, or set http.transport to node if that is what you want`,
      );
    } else {
      log.warn(
        'uWebSockets.js is unavailable; using node:http. Set http.transport to node if that is what you want',
        { err: error },
      );
    }
    return nodeTransport;
  }
}

export async function loadTls(
  tls: HttpSettings['tls'],
): Promise<TransportTls | undefined> {
  const files = certificateFiles(tls);
  return files === undefined
    ? undefined
    : {
        files,
        certificate: await readCertificate(files),
        http2: tls?.http2 === true,
      };
}

export function transportOptions(
  settings: HttpSettings,
  tls: TransportTls | undefined,
): TransportOptions {
  return {
    port: settings.port,
    host: settings.host,
    tls,
    keepAliveTimeout: settings.keepAliveTimeout,
    headersTimeout: settings.headersTimeout,
    receiveTimeout: settings.receiveTimeout,
    sendTimeout: settings.sendTimeout,
    websocket: settings.websocket,
  };
}
