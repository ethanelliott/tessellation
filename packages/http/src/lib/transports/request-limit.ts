import type { Writable } from 'node:stream';

interface Connection {
  readonly destroyed: boolean;
  readonly destroy: () => unknown;
}

interface Response extends Writable {
  readonly aborted?: boolean;
}

interface Load {
  open: number;
  cancelled: number;
}

export class RequestLimit {
  private readonly loads = new WeakMap<Connection, Load>();

  constructor(private readonly limit: number) {}

  admits(connection: Connection, response: Response): boolean {
    const load = this.loadOf(connection);
    if (connection.destroyed || load.open + load.cancelled >= this.limit) {
      connection.destroy();
      return false;
    }
    load.open += 1;
    response.once('close', () => {
      load.open -= 1;
      load.cancelled =
        response.writableEnded && response.aborted !== true
          ? Math.max(load.cancelled - 1, 0)
          : load.cancelled + 1;
    });
    return true;
  }

  private loadOf(connection: Connection): Load {
    let load = this.loads.get(connection);
    if (load === undefined) {
      load = { open: 0, cancelled: 0 };
      this.loads.set(connection, load);
    }
    return load;
  }
}
