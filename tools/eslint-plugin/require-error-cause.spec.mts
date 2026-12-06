import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';

import { requireErrorCause } from './require-error-cause.mts';

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester().run('require-error-cause', requireErrorCause, {
  valid: [
    'try { run(); } catch (error) { log(error); }',
    'try { run(); } catch (error) { throw error; }',
    "try { run(); } catch (error) { throw new Error('Failed.', { cause: error }); }",
    "try { run(); } catch (error) { throw badRequest('Bad.', { cause: error }); }",
    'try { run(); } catch (error) { if (!(error instanceof TypeError)) { throw error; } return fallback(error); }',
    "try { run(); } catch (error) { queue.push(() => { throw new Error('later'); }); report(error); }",
    'promise.catch((error: unknown) => log(error));',
    'promise.then(ok, (error: unknown) => log(error));',
    'promise.then(ok);',
    'promise.catch(handle);',
    "throw new Error('Top level.');",
  ],
  invalid: [
    { code: 'try { run(); } catch {}', errors: [{ messageId: 'unnamed' }] },
    {
      code: 'try { run(); } catch { return null; }',
      errors: [{ messageId: 'unnamed' }],
    },
    {
      code: 'try { run(); } catch (error) { return null; }',
      errors: [{ messageId: 'swallowed' }],
    },
    {
      code: "try { run(); } catch (error) { log(error); throw new Error('Failed.'); }",
      errors: [{ messageId: 'missingCause' }],
    },
    {
      code: "try { run(); } catch (error) { throw badRequest('Bad.'); }",
      errors: [{ messageId: 'swallowed' }, { messageId: 'missingCause' }],
    },
    {
      code: 'promise.catch(() => undefined);',
      errors: [{ messageId: 'swallowedRejection' }],
    },
    {
      code: 'promise.catch((error) => undefined);',
      errors: [{ messageId: 'swallowedRejection' }],
    },
    {
      code: 'promise.then(ok, () => {});',
      errors: [{ messageId: 'swallowedRejection' }],
    },
  ],
});
