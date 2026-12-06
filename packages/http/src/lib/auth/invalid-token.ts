import { HttpError } from '../errors.js';

export function invalidToken(message: string, cause?: unknown): HttpError {
  return new HttpError(401, message, {
    cause,
    code: 'invalid_token',
    headers: { 'www-authenticate': 'Bearer error="invalid_token"' },
  });
}
