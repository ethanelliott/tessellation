import {
  createECDH,
  createPrivateKey,
  type ECDH,
  type KeyObject,
  sign,
} from 'node:crypto';

const VALID_FOR = 12 * 3600;
const RENEW_BEFORE = 3600;
const MOST_TOKENS = 100;
const PRIVATE_KEY_BYTES = 32;

export interface VapidSettings {
  readonly publicKey: string;
  readonly privateKey: string;
  readonly subject: string;
}

/**
 * New keys for the `webPush` config. Make them once: subscriptions work only
 * with the keys they were made with.
 */
export function createPushKeys(): { publicKey: string; privateKey: string } {
  const pair = createECDH('prime256v1');
  pair.generateKeys();
  return pushKeysOf(pair);
}

export function pushKeysOf(pair: ECDH): {
  publicKey: string;
  privateKey: string;
} {
  const key = pair.getPrivateKey();
  const zeros = Buffer.alloc(PRIVATE_KEY_BYTES - key.length);
  return {
    publicKey: pair.getPublicKey('base64url'),
    privateKey: Buffer.concat([zeros, key]).toString('base64url'),
  };
}

interface Token {
  readonly token: string;
  readonly expires: number;
}

export class Vapid {
  private readonly key: KeyObject;
  private readonly tokens = new Map<string, Token>();

  constructor(private readonly settings: VapidSettings) {
    this.key = privateKeyOf(settings);
  }

  authorization(endpoint: string): string {
    return `vapid t=${this.token(new URL(endpoint).origin)}, k=${this.settings.publicKey}`;
  }

  private token(audience: string): string {
    const now = Math.floor(Date.now() / 1000);
    const known = this.tokens.get(audience);
    if (known !== undefined && known.expires - RENEW_BEFORE > now) {
      return known.token;
    }
    const expires = now + VALID_FOR;
    const token = this.signed({
      aud: audience,
      exp: expires,
      sub: this.settings.subject,
    });
    this.keep(audience, { token, expires });
    return token;
  }

  private keep(audience: string, token: Token): void {
    this.tokens.delete(audience);
    this.tokens.set(audience, token);
    if (this.tokens.size > MOST_TOKENS) {
      const [oldest] = this.tokens.keys();
      this.tokens.delete(oldest);
    }
  }

  private signed(claims: Readonly<Record<string, unknown>>): string {
    const content = `${encoded({ typ: 'JWT', alg: 'ES256' })}.${encoded(claims)}`;
    const signature = sign('sha256', Buffer.from(content), {
      key: this.key,
      dsaEncoding: 'ieee-p1363',
    });
    return `${content}.${signature.toString('base64url')}`;
  }
}

function privateKeyOf({ publicKey, privateKey }: VapidSettings): KeyObject {
  const pair = createECDH('prime256v1');
  pair.setPrivateKey(privateKey, 'base64url');
  if (pair.getPublicKey('base64url') !== publicKey) {
    throw new Error(
      'webPush.publicKey does not belong to webPush.privateKey. Make both with createPushKeys().',
    );
  }
  const point = pair.getPublicKey();
  return createPrivateKey({
    format: 'jwk',
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: point.subarray(1, 33).toString('base64url'),
      y: point.subarray(33).toString('base64url'),
      d: privateKey,
    },
  });
}

function encoded(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}
