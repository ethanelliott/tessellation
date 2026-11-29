import { describe, expect, it } from 'vitest';

import { Router } from './router.js';

function router(...routes: [string, string][]): Router<string> {
  const r = new Router<string>();
  for (const [method, path] of routes) {
    r.add(method, path, `${method} ${path}`);
  }
  return r;
}

describe('Router', () => {
  it('matches static, param and wildcard routes', () => {
    const r = router(
      ['GET', '/'],
      ['GET', '/users'],
      ['GET', '/users/:id'],
      ['GET', '/users/:id/posts/:postId'],
      ['GET', '/files/*path'],
    );

    expect(r.find('GET', '/')).toEqual({
      kind: 'found',
      value: 'GET /',
      params: [],
    });
    expect(r.find('GET', '/users')).toMatchObject({ value: 'GET /users' });
    expect(r.find('GET', '/users/42')).toEqual({
      kind: 'found',
      value: 'GET /users/:id',
      params: ['42'],
    });
    expect(r.find('GET', '/users/42/posts/7')).toMatchObject({
      params: ['42', '7'],
    });
    expect(r.find('GET', '/files/a/b/c.txt')).toMatchObject({
      value: 'GET /files/*path',
      params: ['a/b/c.txt'],
    });
  });

  it('prefers static segments and backtracks to params', () => {
    const r = router(
      ['GET', '/users/me'],
      ['GET', '/users/:id/posts'],
      ['POST', '/users/:id'],
    );

    expect(r.find('GET', '/users/me')).toMatchObject({
      value: 'GET /users/me',
    });
    expect(r.find('GET', '/users/me/posts')).toMatchObject({
      value: 'GET /users/:id/posts',
      params: ['me'],
    });
    expect(r.find('POST', '/users/me')).toMatchObject({
      value: 'POST /users/:id',
      params: ['me'],
    });
  });

  it('ignores a trailing slash', () => {
    const r = router(['GET', '/users/:id']);

    expect(r.find('GET', '/users/1/')).toMatchObject({ params: ['1'] });
  });

  it('matches an empty wildcard at the end of a prefix', () => {
    const r = router(['GET', '/docs/*']);

    expect(r.find('GET', '/docs')).toMatchObject({ params: [''] });
    expect(r.find('GET', '/docs/')).toMatchObject({ params: [''] });
  });

  it('falls back from HEAD to GET', () => {
    expect(router(['GET', '/a']).find('HEAD', '/a')).toMatchObject({
      value: 'GET /a',
    });
  });

  it('reports allowed methods', () => {
    const r = router(['GET', '/a'], ['POST', '/a']);

    expect(r.find('DELETE', '/a')).toEqual({
      kind: 'method-not-allowed',
      allowed: ['GET', 'HEAD', 'POST'],
    });
    expect(r.find('GET', '/b')).toEqual({ kind: 'not-found' });
  });

  it('does not match empty params or empty segments', () => {
    const r = router(['GET', '/users/:id']);

    expect(r.find('GET', '/users//')).toEqual({ kind: 'not-found' });
    expect(r.find('GET', '//users/1')).toEqual({ kind: 'not-found' });
  });

  it('returns parameter names in order', () => {
    expect(new Router().add('GET', '/a/:x/b/:y/*rest', 1)).toEqual([
      'x',
      'y',
      'rest',
    ]);
  });

  it('rejects conflicting and invalid routes', () => {
    expect(() => router(['GET', '/a'], ['GET', '/a'])).toThrow(
      'Duplicate route GET /a',
    );
    expect(() => router(['GET', '/a/:id'], ['GET', '/a/:key/b'])).toThrow(
      'names a parameter ":key" where another route uses ":id"',
    );
    expect(() => router(['GET', 'a'])).toThrow('must start with "/"');
    expect(() => router(['GET', '/a/*/b'])).toThrow(
      'wildcard must be the last segment',
    );
    expect(() => router(['GET', '/a/:1x'])).toThrow('Invalid parameter name');
    expect(() => router(['GET', '/a//b'])).toThrow('empty segment');
  });
});
