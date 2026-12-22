import { InjectionToken } from '@tessellation/core';

import type { Principal } from './strategy.js';

/** Who a session belongs to, as `signIn()` was given it. */
export type SessionPrincipal = Omit<Principal, 'strategy'>;

/** What is kept for a session. Times are in milliseconds since 1970. */
export interface StoredSession {
  readonly principal: SessionPrincipal;
  readonly createdAt: number;
  /** When its lifetime was last extended. */
  readonly renewedAt: number;
  /** When it ends however much it is used. */
  readonly expiresAt: number;
}

/** Keeps sessions, by a hash of the token in the cookie. */
export interface SessionStore {
  get: (key: string) => Promise<StoredSession | undefined>;
  /** Stores a new session for `ttlMs`. */
  create: (key: string, session: StoredSession, ttlMs: number) => Promise<void>;
  /** Replaces a session for another `ttlMs`, unless it has gone. Resolves with whether it was there. */
  renew: (
    key: string,
    session: StoredSession,
    ttlMs: number,
  ) => Promise<boolean>;
  delete: (key: string) => Promise<void>;
  /** Ends every session of a principal, but for the one under `exceptKey`. */
  deleteFor: (principalId: string, exceptKey?: string) => Promise<void>;
}

interface MemoryEntry {
  readonly session: StoredSession;
  readonly expiresAt: number;
}

/**
 * Keeps sessions in this process, at most `maxSessions` (100,000 by default):
 * the least recently renewed end first. They end when the process does.
 */
export class MemorySessionStore implements SessionStore {
  private readonly entries = new Map<string, MemoryEntry>();
  private readonly byPrincipal = new Map<string, Set<string>>();
  private readonly maxSessions: number;

  constructor(options: { maxSessions?: number } = {}) {
    this.maxSessions = options.maxSessions ?? 100_000;
  }

  /** Number of sessions held, including expired ones not yet evicted. */
  get size(): number {
    return this.entries.size;
  }

  get(key: string): Promise<StoredSession | undefined> {
    const entry = this.entries.get(key);
    return Promise.resolve(
      entry === undefined || entry.expiresAt <= Date.now()
        ? undefined
        : entry.session,
    );
  }

  create(key: string, session: StoredSession, ttlMs: number): Promise<void> {
    this.remove(key);
    this.entries.set(key, { session, expiresAt: Date.now() + ttlMs });
    const { id } = session.principal;
    this.byPrincipal.set(id, (this.byPrincipal.get(id) ?? new Set()).add(key));
    this.evict();
    return Promise.resolve();
  }

  async renew(
    key: string,
    session: StoredSession,
    ttlMs: number,
  ): Promise<boolean> {
    if ((await this.get(key)) === undefined) {
      return false;
    }
    await this.create(key, session, ttlMs);
    return true;
  }

  delete(key: string): Promise<void> {
    this.remove(key);
    return Promise.resolve();
  }

  deleteFor(principalId: string, exceptKey?: string): Promise<void> {
    for (const key of [...(this.byPrincipal.get(principalId) ?? [])]) {
      if (key !== exceptKey) {
        this.remove(key);
      }
    }
    return Promise.resolve();
  }

  private evict(): void {
    const now = Date.now();
    for (const [key, { expiresAt }] of this.entries) {
      if (this.entries.size <= this.maxSessions && expiresAt > now) {
        break;
      }
      this.remove(key);
    }
  }

  private remove(key: string): void {
    const entry = this.entries.get(key);
    if (entry === undefined) {
      return;
    }
    this.entries.delete(key);
    const { id } = entry.session.principal;
    const keys = this.byPrincipal.get(id);
    keys?.delete(key);
    if (keys?.size === 0) {
      this.byPrincipal.delete(id);
    }
  }
}

/** The store `sessionAuth()` uses. Defaults to a `MemorySessionStore`. */
export const SESSION_STORE = new InjectionToken<SessionStore>('SESSION_STORE', {
  factory: () => new MemorySessionStore(),
});
