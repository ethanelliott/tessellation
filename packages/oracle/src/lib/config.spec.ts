import { describe, expect, it } from 'vitest';

import { loginOf } from './config.js';

describe('loginOf()', () => {
  it('reads the user, password, host and service from a URL', () => {
    expect(loginOf('oracle://app:p%40ss@db.example.com:1522/ORDERS')).toEqual({
      user: 'app',
      password: 'p@ss',
      connectString: 'db.example.com:1522/ORDERS',
    });
  });

  it('needs a service', () => {
    expect(() => loginOf('oracle://app:pass@localhost:1521')).toThrow(
      'needs a host and a service name',
    );
  });
});
