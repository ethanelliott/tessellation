import { inspect } from 'node:util';

import { describe, expect, it } from 'vitest';

import { loginOf } from './config.js';

function failure(run: () => unknown): unknown {
  try {
    return run();
  } catch (error) {
    return error;
  }
}

describe('loginOf()', () => {
  it('reads the user, password, host and service from a URL', () => {
    expect(loginOf('oracle://app:p%40ss@db.example.com:1522/ORDERS')).toEqual({
      user: 'app',
      password: 'p@ss',
      connectString: 'db.example.com:1522/ORDERS',
    });
  });

  it('refuses a URL it cannot read, without its password', () => {
    const url = 'oracle://app:hun/ter2@db:1521/ORDERS';
    const failed = failure(() => loginOf(url));
    expect(inspect(failed)).toContain('is not a valid URL');
    expect(inspect(failed)).not.toContain('ter2');
  });

  it('needs a service', () => {
    expect(() => loginOf('oracle://app:pass@localhost:1521')).toThrow(
      'needs a host and a service name',
    );
  });
});
