import pg from 'pg';

const TIMEOUT_MS = 5000;

declare module 'pg' {
  interface ClientBase {
    readonly processID: number | null;
    readonly secretKey: number | null;
    readonly sslNegotiation: string;
  }

  interface Connection {
    connect: (
      ...address: [port: number, host: string] | [path: string]
    ) => void;
    requestSsl: () => void;
    cancel: (processID: number, secretKey: number) => void;
  }
}

export async function sendCancel(client: pg.PoolClient): Promise<boolean> {
  const { host, port, ssl, sslNegotiation, processID, secretKey } = client;
  if (processID === null || secretKey === null) {
    return false;
  }
  const encryption = { ssl, sslNegotiation };
  const connection = new pg.Connection(encryption);
  const closed = Promise.withResolvers<undefined>();
  let sent = false;
  const send = (): void => {
    connection.cancel(processID, secretKey);
    connection.stream.end();
    sent = true;
  };
  connection.on('error', () => closed.resolve(undefined));
  connection.once('end', () => {
    closed.resolve(undefined);
  });
  connection.once('sslconnect', send);
  connection.once('connect', () => {
    if (!ssl) {
      send();
    } else if (sslNegotiation !== 'direct') {
      connection.requestSsl();
    }
  });
  connection.connect(
    ...(host.startsWith('/')
      ? ([`${host}/.s.PGSQL.${port}`] as const)
      : ([port, host] as const)),
  );
  const { stream } = connection;
  const timer = setTimeout(() => stream.destroy(), TIMEOUT_MS);
  await closed.promise;
  clearTimeout(timer);
  stream.destroy();
  return sent;
}
