import type { PluginFunction } from 'nodemailer';

const deliveries = new WeakMap<AbortSignal, Interruption>();

export class Interruption implements Disposable {
  private readonly controller = new AbortController();

  constructor(private readonly caller: AbortSignal | undefined) {
    deliveries.set(this.signal, this);
    if (caller?.aborted === true) {
      this.stop();
    }
    caller?.addEventListener('abort', this.stop, { once: true });
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  letGo(): void {
    this.caller?.removeEventListener('abort', this.stop);
  }

  [Symbol.dispose](): void {
    this.letGo();
  }

  private readonly stop = (): void => {
    this.controller.abort(this.caller?.reason);
  };
}

export const letGoOnceSent: PluginFunction = ({ data, message }, done) => {
  message.processFunc((content) =>
    content.once('end', () => {
      if (data.signal instanceof AbortSignal) {
        deliveries.get(data.signal)?.letGo();
      }
    }),
  );
  done();
};
