import { createHash, createPublicKey, type KeyObject } from 'node:crypto';

import { isJsonObject } from '../json.js';
import { type CborMap, decodeCbor } from './cbor.js';

export interface ClientData {
  readonly type: string;
  readonly challenge: string;
  readonly origin: string;
  readonly crossOrigin: boolean;
}

export interface AuthenticatorData {
  readonly domainHash: Buffer;
  readonly present: boolean;
  readonly verified: boolean;
  readonly backedUp: boolean;
  readonly counter: number;
  readonly credential:
    { readonly id: string; readonly publicKey: Buffer } | undefined;
}

const HEADER_BYTES = 37;
const MODEL_BYTES = 16;
const LONGEST_ID = 1023;
const PRESENT = 0x01;
const VERIFIED = 0x04;
const BACKED_UP = 0x10;
const HAS_CREDENTIAL = 0x40;
const DER_SEQUENCE = 0x30;

export class PasskeyError extends Error {}

export function reading<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    throw error instanceof PasskeyError
      ? error
      : new PasskeyError('The passkey could not be read.', { cause: error });
  }
}

export function clientDataOf(bytes: Buffer): ClientData {
  const data: unknown = JSON.parse(bytes.toString());
  if (!isJsonObject(data)) {
    throw new PasskeyError('The client data is not an object.');
  }
  return {
    type: textOf(data, 'type'),
    challenge: textOf(data, 'challenge'),
    origin: textOf(data, 'origin'),
    crossOrigin: data['crossOrigin'] === true,
  };
}

export function attestedData(attestation: Buffer): AuthenticatorData {
  const { value } = decodeCbor(attestation);
  const data: unknown =
    value instanceof Map ? value.get('authData') : undefined;
  if (!Buffer.isBuffer(data)) {
    throw new PasskeyError('The attestation has no authenticator data.');
  }
  return authenticatorDataOf(data);
}

export function authenticatorDataOf(bytes: Buffer): AuthenticatorData {
  if (bytes.byteLength < HEADER_BYTES) {
    throw new PasskeyError('The authenticator data is too short.');
  }
  const flags = bytes.readUInt8(32);
  return {
    domainHash: bytes.subarray(0, 32),
    present: (flags & PRESENT) !== 0,
    verified: (flags & VERIFIED) !== 0,
    backedUp: (flags & BACKED_UP) !== 0,
    counter: bytes.readUInt32BE(33),
    credential:
      (flags & HAS_CREDENTIAL) === 0
        ? undefined
        : credentialOf(bytes.subarray(HEADER_BYTES + MODEL_BYTES)),
  };
}

function credentialOf(bytes: Buffer): AuthenticatorData['credential'] {
  const length = bytes.byteLength < 2 ? 0 : bytes.readUInt16BE();
  const end = 2 + length;
  if (length === 0 || length > LONGEST_ID || end > bytes.byteLength) {
    throw new PasskeyError('The credential id is missing or too long.');
  }
  const { value, end: keyEnd } = decodeCbor(bytes, end);
  publicKeyOf(value);
  return {
    id: bytes.subarray(2, end).toString('base64url'),
    publicKey: bytes.subarray(end, keyEnd),
  };
}

export function publicKeyFrom(bytes: Buffer): KeyObject {
  return bytes.at(0) === DER_SEQUENCE
    ? createPublicKey({ key: bytes, format: 'der', type: 'spki' })
    : publicKeyOf(decodeCbor(bytes).value);
}

function publicKeyOf(value: unknown): KeyObject {
  if (!(value instanceof Map)) {
    throw new PasskeyError('The public key is missing.');
  }
  const key: CborMap = value;
  const [type, algorithm, curve] = [key.get(1), key.get(3), key.get(-1)];
  if (type === 2 && algorithm === -7 && curve === 1) {
    return fromJwk({
      kty: 'EC',
      crv: 'P-256',
      x: partOf(key, -2),
      y: partOf(key, -3),
    });
  }
  if (type === 1 && algorithm === -8 && curve === 6) {
    return fromJwk({ kty: 'OKP', crv: 'Ed25519', x: partOf(key, -2) });
  }
  if (type === 3 && algorithm === -257) {
    return fromJwk({ kty: 'RSA', n: partOf(key, -1), e: partOf(key, -2) });
  }
  throw new PasskeyError(
    `The public key is of a kind that was not asked for: ${String(algorithm)}.`,
  );
}

function fromJwk(jwk: Record<string, string>): KeyObject {
  return createPublicKey({ key: jwk, format: 'jwk' });
}

function partOf(key: CborMap, label: number): string {
  const part = key.get(label);
  if (!Buffer.isBuffer(part)) {
    throw new PasskeyError('The public key is incomplete.');
  }
  return part.toString('base64url');
}

export function textOf(
  object: Readonly<Record<string, unknown>>,
  key: string,
): string {
  const value = object[key];
  if (typeof value !== 'string') {
    throw new PasskeyError(`The passkey's ${key} is missing.`);
  }
  return value;
}

export function bytesOf(
  object: Readonly<Record<string, unknown>>,
  key: string,
): Buffer {
  return Buffer.from(textOf(object, key), 'base64url');
}

export function sha256(data: string | Uint8Array): Buffer {
  return createHash('sha256').update(data).digest();
}
