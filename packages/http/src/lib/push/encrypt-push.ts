import {
  createCipheriv,
  createECDH,
  type ECDH,
  hkdfSync,
  randomBytes,
} from 'node:crypto';

export interface PushKeys {
  /** The browser's public key, as `PushSubscription.toJSON()` gives it. */
  readonly p256dh: string;
  /** The secret the browser made for this subscription. */
  readonly auth: string;
}

interface OneTime {
  readonly salt: Uint8Array;
  readonly sender: ECDH;
}

const RECORD_SIZE = 4096;
const LAST_RECORD = Buffer.of(2);
const OVERHEAD = 103;
export const LONGEST_MESSAGE = RECORD_SIZE - OVERHEAD;

export function encryptPush(
  text: Uint8Array,
  keys: PushKeys,
  { salt, sender }: OneTime = { salt: randomBytes(16), sender: newSender() },
): Buffer {
  const receiverKey = Buffer.from(keys.p256dh, 'base64url');
  const senderKey = sender.getPublicKey();
  const derive = (
    { from, salted }: { from: Uint8Array; salted: Uint8Array },
    info: Uint8Array,
    length: number,
  ): Buffer => Buffer.from(hkdfSync('sha256', from, salted, info, length));
  const shared = derive(
    {
      from: sender.computeSecret(receiverKey),
      salted: Buffer.from(keys.auth, 'base64url'),
    },
    Buffer.concat([Buffer.from('WebPush: info\0'), receiverKey, senderKey]),
    32,
  );
  const content = { from: shared, salted: salt };
  const key = derive(content, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = derive(content, Buffer.from('Content-Encoding: nonce\0'), 12);
  const cipher = createCipheriv('aes-128-gcm', key, nonce);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(RECORD_SIZE);
  return Buffer.concat([
    salt,
    size,
    Buffer.of(senderKey.length),
    senderKey,
    cipher.update(text),
    cipher.update(LAST_RECORD),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
}

function newSender(): ECDH {
  const sender = createECDH('prime256v1');
  sender.generateKeys();
  return sender;
}
