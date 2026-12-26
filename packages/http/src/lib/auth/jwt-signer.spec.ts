import { generateKeyPairSync, type KeyObject } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import { jwtSigner, jwtVerifier } from '../../index.js';

const secret = 's'.repeat(32);

function part(token: string, index: number): unknown {
  return JSON.parse(
    Buffer.from(token.split('.')[index], 'base64url').toString(),
  );
}

describe('jwtSigner()', () => {
  it('signs with a secret, with the usual claims', async () => {
    const signer = jwtSigner({
      secret,
      issuer: 'api',
      audience: ['web', 'app'],
      expiresIn: '1h',
    });
    const token = signer.sign({ sub: 'ada', roles: ['cook'] });

    const claims = await jwtVerifier({
      secret,
      issuer: 'api',
      audience: 'app',
      maxAge: '1m',
    })(token);
    expect(claims).toMatchObject({ sub: 'ada', roles: ['cook'], iss: 'api' });
    expect(Number(claims['exp']) - Number(claims['iat'])).toBe(3600);
    expect(part(token, 0)).toEqual({ alg: 'HS256', typ: 'JWT' });
    expect(signer.jwks).toEqual({ keys: [] });

    const short = signer.sign({ aud: 'invites' }, { expiresIn: '1m' });
    const other = part(short, 1) as { exp: number; iat: number; aud: string };
    expect(other.exp - other.iat).toBe(60);
    expect(other.aud).toBe('invites');
  });

  it('signs tokens of the type it is given', async () => {
    const verify = jwtVerifier({ secret, type: 'at+jwt' });
    const token = jwtSigner({ secret, type: 'at+jwt' }).sign({ sub: 'ada' });

    expect(part(token, 0)).toEqual({ alg: 'HS256', typ: 'at+jwt' });
    await expect(verify(token)).resolves.toMatchObject({ sub: 'ada' });
    await expect(
      verify(jwtSigner({ secret }).sign({ sub: 'ada' })),
    ).rejects.toThrow('The token type is not accepted.');
  });

  const pairs: [string, { privateKey: KeyObject }][] = [
    ['RS256', generateKeyPairSync('rsa', { modulusLength: 2048 })],
    ['ES256', generateKeyPairSync('ec', { namedCurve: 'P-256' })],
    ['ES384', generateKeyPairSync('ec', { namedCurve: 'P-384' })],
    ['EdDSA', generateKeyPairSync('ed25519')],
  ];

  it.each(pairs)(
    'signs %s with a private key, and publishes the public one',
    async (algorithm, { privateKey }) => {
      const forms = [
        privateKey,
        privateKey.export({ format: 'pem', type: 'pkcs8' }),
        { ...privateKey.export({ format: 'jwk' }) },
      ];
      for (const form of forms) {
        const signer = jwtSigner({ privateKey: form, keyId: 'k1' });
        const token = signer.sign({ sub: 'ada' });
        const [published] = signer.jwks.keys;

        expect(part(token, 0)).toEqual({
          alg: algorithm,
          typ: 'JWT',
          kid: 'k1',
        });
        expect(published).toMatchObject({
          alg: algorithm,
          kid: 'k1',
          use: 'sig',
        });
        expect(published).not.toHaveProperty('d');
        await expect(
          jwtVerifier({
            publicKey: published,
            algorithms: [algorithm as 'RS256'],
          })(token),
        ).resolves.toMatchObject({ sub: 'ada' });
      }
    },
  );

  it('refuses keys that are missing, short or of another kind', () => {
    const [, { privateKey }] = pairs[1];
    const small = generateKeyPairSync('rsa', { modulusLength: 1024 });
    expect(() => jwtSigner({})).toThrow('needs one of secret or privateKey');
    expect(() => jwtSigner({ secret: 'short' })).toThrow('at least 32 bytes');
    expect(() => jwtSigner({ secret, algorithm: 'RS256' })).toThrow(
      'RS256 needs a private key',
    );
    expect(() => jwtSigner({ privateKey, algorithm: 'ES384' })).toThrow(
      'ES384 does not match the private key',
    );
    expect(() => jwtSigner({ privateKey: small.privateKey })).toThrow(
      'at least 2048 bits',
    );
  });
});

describe('jwtVerifier()', () => {
  it('refuses tokens that expired or were changed', async () => {
    const verify = jwtVerifier({ secret });
    const token = jwtSigner({ secret }).sign({ sub: 'ada' });
    await expect(verify(`${token}x`)).rejects.toMatchObject({ status: 401 });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 16 * 60_000 });
    await expect(verify(token)).rejects.toThrow('The token has expired.');
    vi.useRealTimers();
  });
});
