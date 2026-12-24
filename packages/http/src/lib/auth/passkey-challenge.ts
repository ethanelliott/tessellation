import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const TIME_BYTES = 6;
const RANDOM_BYTES = 16;
const CONTENT_BYTES = TIME_BYTES + RANDOM_BYTES;

export class PasskeyChallenges {
  constructor(
    private readonly secret: Buffer,
    private readonly lifetime: number,
  ) {}

  issue(purpose: string): string {
    const expires = Buffer.alloc(TIME_BYTES);
    expires.writeUIntBE(Date.now() + this.lifetime, 0, TIME_BYTES);
    const content = Buffer.concat([expires, randomBytes(RANDOM_BYTES)]);
    return Buffer.concat([content, this.seal(content, purpose)]).toString(
      'base64url',
    );
  }

  isGenuine(challenge: string, purpose: string): boolean {
    const bytes = Buffer.from(challenge, 'base64url');
    const content = bytes.subarray(0, CONTENT_BYTES);
    const seal = bytes.subarray(CONTENT_BYTES);
    const expected = this.seal(content, purpose);
    return (
      seal.byteLength === expected.byteLength &&
      timingSafeEqual(seal, expected) &&
      content.readUIntBE(0, TIME_BYTES) > Date.now()
    );
  }

  private seal(content: Buffer, purpose: string): Buffer {
    return createHmac('sha256', this.secret)
      .update(content)
      .update(purpose)
      .digest();
  }
}
