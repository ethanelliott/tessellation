import { badRequest, type HttpError } from '@tessellation/http';

export const invalidLink = (): HttpError =>
  badRequest('This link is not valid any more. Ask for another.', {
    code: 'invalid_link',
  });

export const wrongCode = (): HttpError =>
  badRequest('The code is wrong.', { code: 'wrong_code' });
