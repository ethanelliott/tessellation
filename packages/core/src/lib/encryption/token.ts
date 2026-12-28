import { hash } from 'node:crypto';

import { type Duration, toMilliseconds } from '../config/settings-schema.js';
import { dependsOn } from '../di/depends-on.js';
import { inject } from '../di/inject.js';
import { DecryptionError, Encryption } from './encryption.js';

/** Options of `defineToken()`. */
export interface TokenOptions<T> {
  /** How long a token can be used. */
  expiresIn: Duration;
  /**
   * A text that a token stops working with once it changes, such as the hash
   * of the password that a reset link replaces. Read when a token is made and
   * again when it is used; undefined, such as for a deleted user, refuses it.
   * Runs in the injection context.
   */
  boundTo?: (data: T) => Promise<string | undefined> | string | undefined;
}

type Envelope<T> = readonly [expiresAt: number, data: T, bound?: string];

/** A kind of token, made by `defineToken()`. */
export class TokenDefinition<T> {
  private readonly purpose: string;
  private readonly lifetime: number;

  constructor(
    readonly name: string,
    private readonly options: TokenOptions<T>,
  ) {
    this.purpose = `token ${name}`;
    this.lifetime = toMilliseconds(
      options.expiresIn,
      `defineToken('${name}') expiresIn`,
    );
    dependsOn(this, Encryption);
  }

  /** A token that holds `data`, encrypted, for use in a URL or a message. */
  async create(data: T): Promise<string> {
    const encryption = inject(Encryption);
    const bound = await this.binding(data);
    if (this.options.boundTo !== undefined && bound === undefined) {
      throw new Error(
        `A "${this.name}" token cannot be made: boundTo() returned undefined for it.`,
      );
    }
    const envelope: Envelope<T> = [Date.now() + this.lifetime, data, bound];
    return encryption.encrypt(JSON.stringify(envelope), this.purpose);
  }

  /** What the token holds, or undefined if it is not valid: altered, expired, of another kind, or no longer bound to the same text. */
  async read(token: string): Promise<T | undefined> {
    const envelope = this.open(token);
    if (envelope === undefined || envelope[0] <= Date.now()) {
      return undefined;
    }
    const [, data, bound] = envelope;
    if (this.options.boundTo === undefined) {
      return data;
    }
    const current = await this.binding(data);
    return current !== undefined && current === bound ? data : undefined;
  }

  private open(token: string): Envelope<T> | undefined {
    try {
      const text = inject(Encryption).decrypt(token, this.purpose);
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- only create() can have encrypted it for this purpose.
      return JSON.parse(text) as Envelope<T>;
    } catch (error) {
      if (error instanceof DecryptionError) {
        return undefined;
      }
      throw error;
    }
  }

  private async binding(data: T): Promise<string | undefined> {
    const text = await this.options.boundTo?.(data);
    return text === undefined ? undefined : hash('sha256', text, 'base64url');
  }
}

/**
 * Defines a kind of token for a link or a code: it holds JSON data that the
 * client cannot read or change, and nothing is stored for it. Needs
 * `provideEncryption()`.
 *
 * ```ts
 * export const PasswordReset = defineToken<{ userId: string }>('password-reset', {
 *   expiresIn: '1h',
 *   boundTo: async ({ userId }) =>
 *     (await inject(Users).find(userId))?.passwordHash,
 * });
 *
 * const token = await PasswordReset.create({ userId: user.id });
 * const data = await PasswordReset.read(token);
 * ```
 */
export function defineToken<T>(
  name: string,
  options: TokenOptions<T>,
): TokenDefinition<T> {
  return new TokenDefinition(name, options);
}
