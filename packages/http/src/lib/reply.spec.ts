import { describe, expect, it } from 'vitest';

import { badRequest } from './errors.js';
import { errorReply } from './problem-details.js';
import { redirect, Reply, reply } from './reply.js';

describe('Reply', () => {
  it('lower-cases header names given to the constructor', () => {
    const response = new Reply(200, 'ok', {
      headers: { 'X-Trace': 'a', 'Content-Type': 'text/plain' },
    });

    expect(response.headers).toEqual({
      'x-trace': 'a',
      'content-type': 'text/plain',
    });
  });

  it('returns copies from header(), cookie() and clearCookie()', () => {
    const original = reply(200, 'ok');
    const changed = original
      .header('X-One', '1')
      .cookie('sid', 'abc')
      .clearCookie('old');

    expect(original.headers).toEqual({});
    expect(original.cookies).toEqual([]);
    expect(changed.headers).toEqual({ 'x-one': '1' });
    expect(changed.cookies).toHaveLength(2);
    expect(changed.status).toBe(200);
    expect(changed.body).toBe('ok');
  });

  it('keeps the subclass and the error of a copied reply', () => {
    const error = badRequest('No.');
    const problem = errorReply(error);
    const copy = problem.header('x-extra', 'yes');

    expect(copy).toBeInstanceOf(problem.constructor);
    expect(copy.error).toBe(error);
    expect(copy.headers).toEqual({
      'content-type': 'application/problem+json',
      'x-extra': 'yes',
    });
  });

  it('types a redirect with its status', () => {
    const moved = redirect('/new', 301);
    const status: 301 = moved.status;

    expect(status).toBe(301);
    // @ts-expect-error -- a redirect needs its status
    redirect('/new');
  });
});
