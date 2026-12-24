import { defineConfig } from '../config/config-section.js';
import { string } from '../config/settings-schema.js';
import { inject } from '../di/inject.js';
import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken } from '../di/token.js';
import { Logger } from '../logging/logger.js';
import { supervisedProcess } from '../processes/supervised-process.js';
import { randomHex } from '../tracing/ids.js';

/** The `topics` config section. */
export const TopicsConfig = defineConfig('topics', {
  /**
   * Where published values go: `local` reaches the subscribers in this
   * instance, in every one of its `application.processes`; a backend such as `redis` or `postgres` reaches every instance.
   */
  backend: string(/^[\w-]+$/, 'a backend name').default('local'),
});

/** Carries topic messages between instances. */
export interface TopicBackend {
  /** Sends `message` to every instance subscribed to `topic`. */
  publish: (topic: string, message: string) => void;
  /** Calls `receive` with each message any instance publishes to `topic`. Returns a function that unsubscribes. */
  subscribe: (topic: string, receive: (message: string) => void) => () => void;
  /** Stops sending and receiving. */
  close: () => Promise<void>;
}

/** A topic backend that `topics.backend` can name. */
export interface TopicBackendProvider {
  readonly name: string;
  /** Creates the backend, in the injection context. */
  readonly create: () => TopicBackend;
}

const TOPIC_BACKENDS = new InjectionToken<TopicBackendProvider[]>(
  'TOPIC_BACKENDS',
);

/**
 * Adds a topic backend that `topics.backend` can choose.
 *
 * ```ts
 * provideTopicBackend('redis', () => new RedisTopicBackend())
 * ```
 */
export function provideTopicBackend(
  name: string,
  create: () => TopicBackend,
): Provider {
  return provide(TOPIC_BACKENDS, { useValue: { name, create }, multi: true });
}

const ORIGIN_LENGTH = 16;

export class TopicBroker implements AsyncDisposable {
  private readonly origin = randomHex(ORIGIN_LENGTH / 2);
  private readonly backend = createBackend();
  private readonly log = inject(Logger).child('topics');

  join(
    topic: string,
    receive: (message: string) => void,
  ): ((message: string) => void) | undefined {
    const { backend, origin } = this;
    if (backend === undefined) {
      return undefined;
    }
    backend.subscribe(topic, (message) => {
      if (!message.startsWith(origin)) {
        receive(message.slice(ORIGIN_LENGTH));
      }
    });
    return (message) => {
      try {
        backend.publish(topic, origin + message);
      } catch (error) {
        this.log.error('Could not publish to the topic backend', {
          topic,
          err: error,
        });
      }
    };
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.backend?.close();
  }
}

function createBackend(): TopicBackend | undefined {
  const backend = inject(TopicsConfig, { optional: true })?.backend ?? 'local';
  if (backend === 'local') {
    return supervisedProcess()?.topics();
  }
  const providers = inject(TOPIC_BACKENDS, { optional: true }) ?? [];
  const provider = providers.find((candidate) => candidate.name === backend);
  if (provider === undefined) {
    const known = ['local', ...providers.map((candidate) => candidate.name)];
    throw new Error(
      `topics.backend is "${backend}", which is not provided. Provided: ${known.join(', ')}. The redis backend comes with provideBullMQ() from @tessellation/bullmq, and the postgres backend with provideTopics() from @tessellation/postgres.`,
    );
  }
  return provider.create();
}
