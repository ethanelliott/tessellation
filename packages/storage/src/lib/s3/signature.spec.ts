import { describe, expect, it } from 'vitest';

import {
  presignedUrl,
  signedHeaders,
  type Signer,
  withQuery,
} from './signature.js';

const signer: Signer = {
  credentials: {
    accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
    secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  },
  region: 'us-east-1',
  now: new Date('2013-05-24T00:00:00Z'),
};
const bucket = 'https://examplebucket.s3.amazonaws.com';

describe('the examples in the Amazon S3 documentation', () => {
  it('signs a GET with a range', () => {
    const headers = signedHeaders(
      {
        method: 'GET',
        url: new URL(`${bucket}/test.txt`),
        headers: { range: 'bytes=0-9' },
      },
      undefined,
      signer,
    );
    expect(headers['authorization']).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
    );
  });

  it('signs a PUT with a body', () => {
    const headers = signedHeaders(
      {
        method: 'PUT',
        url: new URL(`${bucket}/test%24file.text`),
        headers: {
          date: 'Fri, 24 May 2013 00:00:00 GMT',
          'x-amz-storage-class': 'REDUCED_REDUNDANCY',
        },
      },
      Buffer.from('Welcome to Amazon S3.'),
      signer,
    );
    expect(headers['authorization']).toContain(
      'Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd',
    );
  });

  it('signs a listing', () => {
    const headers = signedHeaders(
      {
        method: 'GET',
        url: withQuery(new URL(`${bucket}/`), { prefix: 'J', 'max-keys': '2' }),
        headers: {},
      },
      undefined,
      signer,
    );
    expect(headers['authorization']).toContain(
      'Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7',
    );
  });

  it('signs a URL', () => {
    const url = presignedUrl(
      { method: 'GET', url: new URL(`${bucket}/test.txt`), headers: {} },
      86_400,
      signer,
    );
    expect(url.searchParams.get('X-Amz-Signature')).toBe(
      'aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404',
    );
  });
});
