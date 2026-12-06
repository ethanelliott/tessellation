import { HttpError } from '../errors.js';

/** The 401 for a bearer token that is malformed, unsigned or not accepted. */
export function invalidToken(message: string, cause?: unknown): HttpError {
  return new HttpError(401, message, {
    cause,
    code: 'invalid_token',
    headers: { 'www-authenticate': 'Bearer error="invalid_token"' },
  });
}
