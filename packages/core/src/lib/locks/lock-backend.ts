import {
  type ConfigValues,
  defineConfig,
  provideConfig,
} from '../config/config-section.js';
import { duration, string } from '../config/settings-schema.js';
import { inject } from '../di/inject.js';
import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken } from '../di/token.js';
import { Logger } from '../logging/logger.js';
import { supervisedProcess } from '../processes/supervised-process.js';

/** The `locks` config section. */
export const LocksConfig = defineConfig(
  'locks',
  {
    /**
     * Where locks are kept: `memory` covers this process only; a backend such
     * as `redis` or `postgres` covers every instance.
     */
    backend: string(/^[\w-]+$/, 'a backend name').default('memory'),
    /**
     * How long others wait for the lock of an instance that died. A running
     * one renews its locks three times in that time. At least 1s.
     */
    ttl: duration().default('30s'),
    /** How long `run()` waits for a lock when no `wait` is given. */
    wait: duration().default('10s'),
  },
  { registeredBy: 'provideLocks()' },
);

/** Who asks for a lock, and for how long. */
export interface LockClaim {
  /** Differs for every attempt to take a lock. */
  readonly holder: string;
  readonly ttlMs: number;
}

/** Keeps locks where every instance can see them. */
export interface LockBackend {
  /** Takes the lock unless someone holds it. Resolves whether it did. */
  acquire: (name: string, claim: LockClaim) => Promise<boolean>;
  /** Holds the lock for another `ttlMs`. Resolves false if this holder no longer has it. */
  renew: (name: string, claim: LockClaim) => Promise<boolean>;
  /** Gives the lock up, if this holder has it. */
  release: (name: string, holder: string) => Promise<void>;
}

interface LockBackendProvider {
  readonly name: string;
  readonly create: () => LockBackend;
}

const LOCK_BACKENDS = new InjectionToken<LockBackendProvider[]>(
  'LOCK_BACKENDS',
);

/**
 * Adds a lock backend that `locks.backend` can choose.
 *
 * ```ts
 * provideLockBackend('redis', () => new RedisLockBackend(inject(RedisClient)))
 * ```
 */
export function provideLockBackend(
  name: string,
  create: () => LockBackend,
): Provider {
  return provide(LOCK_BACKENDS, { useValue: { name, create }, multi: true });
}

/**
 * Lets the application inject `Locks`, configured by the `locks` section.
 *
 * ```ts
 * createApplication({ providers: [provideLocks()] })
 * ```
 */
export function provideLocks(
  values?: ConfigValues<typeof LocksConfig>,
): Provider[] {
  return provideConfig(LocksConfig, values);
}

class MemoryLockBackend implements LockBackend {
  private readonly holders = new Map<string, string>();

  acquire(name: string, { holder }: LockClaim): Promise<boolean> {
    const free = !this.holders.has(name);
    if (free) {
      this.holders.set(name, holder);
    }
    return Promise.resolve(free);
  }

  renew(name: string, { holder }: LockClaim): Promise<boolean> {
    return Promise.resolve(this.holders.get(name) === holder);
  }

  release(name: string, holder: string): Promise<void> {
    if (this.holders.get(name) === holder) {
      this.holders.delete(name);
    }
    return Promise.resolve();
  }
}

export function createLockBackend(): LockBackend {
  const { backend } = inject(LocksConfig);
  if (backend === 'memory') {
    if (supervisedProcess() !== undefined) {
      inject(Logger).warn(
        'locks.backend is "memory", which each process of this application keeps for itself. Use a shared backend, such as "redis" or "postgres".',
      );
    }
    return new MemoryLockBackend();
  }
  const providers = inject(LOCK_BACKENDS, { optional: true }) ?? [];
  const provider = providers.find((candidate) => candidate.name === backend);
  if (provider === undefined) {
    const known = ['memory', ...providers.map((candidate) => candidate.name)];
    throw new Error(
      `locks.backend is "${backend}", which is not provided. Provided: ${known.join(', ')}. "redis" comes with provideRedis() from @tessellation/redis, and "postgres" and "oracle" with provideLockTable() from @tessellation/postgres or @tessellation/oracle.`,
    );
  }
  return provider.create();
}
