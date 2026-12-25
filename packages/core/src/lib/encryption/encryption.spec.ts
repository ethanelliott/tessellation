import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestApplication } from '../../testing.js';
import { createApplication } from '../application/application.js';
import { provideConfigValues } from '../config/config-options.js';
import { runInInjectionContext } from '../di/inject.js';
import type { Injector } from '../di/injector.js';
import {
  DecryptionError,
  Encryption,
  provideEncryption,
} from './encryption.js';
import { defineToken } from './token.js';

const OLD = 'old-'.repeat(8);
const NEW = 'new-'.repeat(8);

async function started(encryption: unknown): Promise<Injector> {
  const app = createApplication({
    providers: [
      provideEncryption(),
      provideConfigValues({ encryption, logging: { level: 'silent' } }),
    ],
  });
  onTestFinished(() => app.stop());
  await app.start();
  return app.injector;
}

const withKeys = async (...keys: string[]): Promise<Encryption> =>
  (await started({ keys })).get(Encryption);

afterEach(() => vi.useRealTimers());

describe('Encryption', () => {
  it('reads what it encrypted, for the same purpose only', async () => {
    const encryption = await withKeys(NEW);
    for (const text of ['', 'héllo 👋', 'x'.repeat(100_000)]) {
      const encrypted = encryption.encrypt(text, 'users.note');
      expect(encrypted).toMatch(/^[\w-]+$/);
      expect(encryption.decrypt(encrypted, 'users.note')).toBe(text);
      expect(() => encryption.decrypt(encrypted, 'users.name')).toThrow(
        DecryptionError,
      );
    }
    expect(encryption.encrypt('a', 'p')).not.toBe(encryption.encrypt('a', 'p'));
  });

  it('refuses what was altered in any byte', async () => {
    const encryption = await withKeys(NEW);
    const bytes = Buffer.from(encryption.encrypt('hi', 'p'), 'base64url');
    for (let index = 0; index < bytes.length; index += 1) {
      const altered = Buffer.from(bytes);
      altered.writeUInt8(altered.readUInt8(index) ^ 1, index);
      expect(() =>
        encryption.decrypt(altered.toString('base64url'), 'p'),
      ).toThrow(DecryptionError);
    }
    expect(() => encryption.decrypt('', 'p')).toThrow(DecryptionError);
    expect(() => encryption.decrypt('AQ', 'p')).toThrow(DecryptionError);
  });

  it('reads with older keys and writes with the first', async () => {
    const before = await withKeys(OLD);
    const during = await withKeys(NEW, OLD);
    const after = await withKeys(NEW);
    const encrypted = before.encrypt('hi', 'p');
    const signature = before.sign('hi', 'p');

    expect(during.decrypt(encrypted, 'p')).toBe('hi');
    expect(during.verify('hi', signature, 'p')).toBe(true);
    expect(during.isCurrent(encrypted)).toBe(false);
    expect(during.isCurrent(during.encrypt('hi', 'p'))).toBe(true);
    expect(after.decrypt(during.encrypt('hi', 'p'), 'p')).toBe('hi');
    expect(() => after.decrypt(encrypted, 'p')).toThrow(
      'a key that encryption.keys does not have',
    );
    expect(after.verify('hi', signature, 'p')).toBe(false);
  });

  it('signs a text for one purpose', async () => {
    const encryption = await withKeys(NEW);
    const signature = encryption.sign('hi', 'p');
    expect(encryption.verify('hi', signature, 'p')).toBe(true);
    expect(encryption.verify('ho', signature, 'p')).toBe(false);
    expect(encryption.verify('hi', signature, 'q')).toBe(false);
    expect(encryption.verify('hi', signature.slice(0, -2), 'p')).toBe(false);
    expect(encryption.verify('hi', '', 'p')).toBe(false);
  });

  it.each([
    [undefined, 'at least one key'],
    [{ keys: [] }, 'at least one key'],
    [{ keys: ['short'] }, 'at least 32 characters'],
  ])('does not start with %j', async (config, message) => {
    await expect(started(config)).rejects.toThrow(message);
  });

  it('has a key in tests', async () => {
    const app = await createTestApplication({
      providers: [provideEncryption()],
    });
    onTestFinished(() => app.stop());
    const encryption = app.injector.get(Encryption);
    expect(encryption.decrypt(encryption.encrypt('hi', 'p'), 'p')).toBe('hi');
  });
});

describe('defineToken()', () => {
  it('holds data until it expires', async () => {
    const injector = await started({ keys: [NEW] });
    const Invite = defineToken<{ team: number }>('invite', { expiresIn: '1h' });
    const Other = defineToken<{ team: number }>('other', { expiresIn: '1h' });
    await runInInjectionContext(injector, async () => {
      const token = await Invite.create({ team: 7 });
      expect(await Invite.read(token)).toEqual({ team: 7 });
      expect(await Other.read(token)).toBeUndefined();
      expect(await Invite.read(`x${token.slice(1)}`)).toBeUndefined();
      expect(await Invite.read('nonsense')).toBeUndefined();

      vi.useFakeTimers({ now: Date.now() + 3_600_001, toFake: ['Date'] });
      expect(await Invite.read(token)).toBeUndefined();
    });
  });

  it('stops working once what it is bound to changes', async () => {
    const injector = await started({ keys: [NEW] });
    const passwords = new Map([['ada', 'hash-1']]);
    const Reset = defineToken<string>('reset', {
      expiresIn: '1h',
      boundTo: (user) => passwords.get(user),
    });
    await runInInjectionContext(injector, async () => {
      const token = await Reset.create('ada');
      expect(await Reset.read(token)).toBe('ada');
      passwords.set('ada', 'hash-2');
      expect(await Reset.read(token)).toBeUndefined();
      passwords.delete('ada');
      expect(await Reset.read(token)).toBeUndefined();
      await expect(Reset.create('bob')).rejects.toThrow('boundTo()');
    });
  });
});
