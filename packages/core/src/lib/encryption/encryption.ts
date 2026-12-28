import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

import { onStart } from '../application/hooks.js';
import {
  type ConfigValues,
  defineConfig,
  provideConfig,
  provideTestConfig,
} from '../config/config-section.js';
import { type Secret, secret } from '../config/secret.js';
import { field, list } from '../config/settings-schema.js';
import { dependsOn } from '../di/depends-on.js';
import { inject } from '../di/inject.js';
import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken } from '../di/token.js';

const VERSION = 1;
const ID_BYTES = 4;
const SALT_BYTES = 16;
const IV_BYTES = 12;
const KEY_BYTES = 32;
const TAG_BYTES = 16;
const MAC_BYTES = 32;
const HEADER_BYTES = 1 + ID_BYTES + SALT_BYTES;
const CIPHER = 'aes-256-gcm';

const keyList = list(secret(/^.{32,}$/s, 'a key of at least 32 characters'));

/** The `encryption` config section. */
export const EncryptionConfig = defineConfig(
  'encryption',
  {
    /**
     * Secret texts of at least 32 characters, such as from
     * `openssl rand -base64 32`, that all other keys are made from. The first
     * encrypts and signs; the others still read what they wrote. Required.
     */
    keys: field<Secret[], readonly string[] | string>((value, path, issues) => {
      const keys = keyList(value, path, issues);
      if (value === undefined || keys?.length === 0) {
        issues.push({ message: 'Expected at least one key.', path });
        return undefined;
      }
      return keys;
    }),
  },
  { registeredBy: 'provideEncryption()' },
);

/** What was to be decrypted was altered, is for another purpose, or needs a key that `encryption.keys` does not have. */
export class DecryptionError extends Error {
  override readonly name = 'DecryptionError';
}

/** The application's `Encryption`, for packages that use it only when `provideEncryption()` is there. */
export const PROVIDED_ENCRYPTION = new InjectionToken<Encryption>(
  'PROVIDED_ENCRYPTION',
);

interface RootKey {
  readonly id: Buffer;
  readonly secret: string;
}

/**
 * Encrypts and signs text with the keys of the `encryption` config section.
 * Each call names its purpose: what was written for one cannot be read for
 * another, so a value copied to a different column or link is refused.
 *
 * ```ts
 * const encryption = inject(Encryption);
 * const stored = encryption.encrypt(taxNumber, 'customers.taxNumber');
 * encryption.decrypt(stored, 'customers.taxNumber');
 * ```
 */
export class Encryption {
  private readonly keys = (inject(EncryptionConfig).keys ?? []).map(rootKey);

  /** Encrypts with AES-256-GCM. The same text gives another result each time. */
  encrypt(text: string, purpose: string): string {
    const { id, secret: root } = this.newest();
    const salt = randomBytes(SALT_BYTES);
    const header = Buffer.concat([Buffer.of(VERSION), id, salt]);
    const { key, iv } = messageKey(root, salt, purpose);
    const cipher = createCipheriv(CIPHER, key, iv, {
      authTagLength: TAG_BYTES,
    });
    cipher.setAAD(header);
    return Buffer.concat([
      header,
      cipher.update(text, 'utf8'),
      cipher.final(),
      cipher.getAuthTag(),
    ]).toString('base64url');
  }

  /** The text that `encrypt()` was given. Throws a `DecryptionError` if there is none for this purpose. */
  decrypt(encrypted: string, purpose: string): string {
    const bytes = Buffer.from(encrypted, 'base64url');
    if (
      bytes.length < HEADER_BYTES + TAG_BYTES ||
      bytes.readUInt8(0) !== VERSION
    ) {
      throw new DecryptionError('This is not text that encrypt() returned.');
    }
    const root = this.withId(bytes.subarray(1, 1 + ID_BYTES));
    if (root === undefined) {
      throw new DecryptionError(
        'This was encrypted with a key that encryption.keys does not have. Keep old keys at the end of the list.',
      );
    }
    const header = bytes.subarray(0, HEADER_BYTES);
    const { key, iv } = messageKey(
      root.secret,
      header.subarray(1 + ID_BYTES),
      purpose,
    );
    const decipher = createDecipheriv(CIPHER, key, iv, {
      authTagLength: TAG_BYTES,
    });
    decipher.setAAD(header);
    decipher.setAuthTag(bytes.subarray(-TAG_BYTES));
    try {
      return Buffer.concat([
        decipher.update(bytes.subarray(HEADER_BYTES, -TAG_BYTES)),
        decipher.final(),
      ]).toString('utf8');
    } catch (error) {
      throw new DecryptionError(
        `This was altered, or encrypted for a purpose other than "${purpose}".`,
        { cause: error },
      );
    }
  }

  /** Whether the first key encrypted this. If not, encrypt it again before removing the older key. */
  isCurrent(encrypted: string): boolean {
    const id = Buffer.from(encrypted, 'base64url').subarray(1, 1 + ID_BYTES);
    return this.newest().id.equals(id);
  }

  /** A signature that `verify()` accepts for this text and purpose only. The text itself stays readable. */
  sign(text: string, purpose: string): string {
    const { id, secret: root } = this.newest();
    return Buffer.concat([id, mac(root, text, purpose)]).toString('base64url');
  }

  /** Whether `sign()` made this signature, for this text and purpose. */
  verify(text: string, signature: string, purpose: string): boolean {
    const bytes = Buffer.from(signature, 'base64url');
    const root = this.withId(bytes.subarray(0, ID_BYTES));
    return (
      root !== undefined &&
      bytes.length === ID_BYTES + MAC_BYTES &&
      timingSafeEqual(bytes.subarray(ID_BYTES), mac(root.secret, text, purpose))
    );
  }

  private newest(): RootKey {
    const key = this.keys.at(0);
    if (key === undefined) {
      throw new Error('encryption.keys has no key.');
    }
    return key;
  }

  private withId(id: Buffer): RootKey | undefined {
    return this.keys.find((key) => key.id.equals(id));
  }
}

dependsOn(Encryption, EncryptionConfig);

function rootKey(key: Secret): RootKey {
  const value = key.reveal();
  return { secret: value, id: derive(value, { use: 'id', length: ID_BYTES }) };
}

interface Derivation {
  readonly use: string;
  readonly length: number;
  readonly salt?: Buffer;
}

function derive(
  root: string,
  { use, length, salt = Buffer.alloc(0) }: Derivation,
): Buffer {
  return Buffer.from(
    hkdfSync('sha256', root, salt, `tessellation ${use}`, length),
  );
}

function messageKey(
  root: string,
  salt: Buffer,
  purpose: string,
): { key: Buffer; iv: Buffer } {
  const bytes = derive(root, {
    use: `encrypt ${purpose}`,
    length: KEY_BYTES + IV_BYTES,
    salt,
  });
  return {
    key: bytes.subarray(0, KEY_BYTES),
    iv: bytes.subarray(KEY_BYTES),
  };
}

function mac(root: string, text: string, purpose: string): Buffer {
  const key = derive(root, { use: `sign ${purpose}`, length: KEY_BYTES });
  return createHmac('sha256', key).update(text).digest();
}

/**
 * Lets the application inject `Encryption`, with the keys of the
 * `encryption` config section. An application made by
 * `createTestApplication()` has a key without configuring one.
 *
 * ```yaml
 * encryption:
 *   keys: ${env:ENCRYPTION_KEYS}
 * ```
 */
export function provideEncryption(
  values?: ConfigValues<typeof EncryptionConfig>,
): Provider[] {
  return [
    ...provideConfig(EncryptionConfig, values),
    provideTestConfig(EncryptionConfig, { keys: ['test'.repeat(8)] }),
    Encryption,
    provide(PROVIDED_ENCRYPTION, { useFactory: () => inject(Encryption) }),
    onStart(() => {
      inject(Encryption);
      return undefined;
    }),
  ];
}
