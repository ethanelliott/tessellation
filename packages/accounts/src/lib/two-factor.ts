import {
  badRequest,
  conflict,
  createRecoveryCodes,
  createTotpSecret,
  matchRecoveryCode,
  totpUri,
  verifyTotp,
} from '@tessellation/http';
import type { Update } from '@tessellation/orm';

import type { AccountContext } from './account-context.js';
import type { Account, AccountTable, User, UserTable } from './columns.js';
import { wrongCode } from './errors.js';

/** What to show a user who turns on two-factor codes. */
export interface TwoFactorSetup {
  /** The link to show as a QR code. */
  readonly uri: string;
  /** For an authenticator app that can't scan it. */
  readonly secret: string;
  /** To pass on to `enable()` with the first code. */
  readonly setup: string;
}

const TOTP_CODE = /^\d{6}$/;

/** Two-factor codes of an authenticator app, at `accounts.twoFactor`. */
export class TwoFactor<T extends UserTable = UserTable> {
  constructor(private readonly context: AccountContext<T>) {}

  /** Starts to turn on codes for a user, who scans what it returns and passes the first code to `enable()`. */
  async start(id: string): Promise<TwoFactorSetup> {
    const { store, name, tokens } = this.context;
    const { email, totpSecret } = await store.existing(id);
    if (totpSecret !== null) {
      throw conflict('Two-factor codes are on already.', {
        code: 'two_factor_on',
      });
    }
    const secret = createTotpSecret();
    return {
      secret,
      uri: totpUri(secret, { issuer: name, account: email }),
      setup: await tokens.twoFactor.create({ id, secret }),
    };
  }

  /** Turns codes on, and returns recovery codes to show the user once. */
  async enable(
    id: string,
    { setup, code }: { readonly setup: string; readonly code: string },
  ): Promise<readonly string[]> {
    const data = await this.context.tokens.twoFactor.read(setup);
    if (data?.id !== id) {
      throw badRequest('This took too long. Start again.', {
        code: 'setup_expired',
      });
    }
    const totpStep = verifyTotp(code, data.secret);
    if (totpStep === undefined) {
      throw wrongCode();
    }
    const { codes, hashes } = createRecoveryCodes();
    const account = await this.context.store.set(id, {
      totpSecret: data.secret,
      totpStep,
      recoveryCodes: hashes.join(' '),
    });
    this.context.notify('twoFactorOn', account);
    return codes;
  }

  /** Replaces a user's recovery codes, given a code. */
  async replaceRecoveryCodes(
    id: string,
    code: string,
  ): Promise<readonly string[]> {
    const { codes, hashes } = createRecoveryCodes();
    await this.use(id, code, () => ({ recoveryCodes: hashes.join(' ') }));
    return codes;
  }

  /** Turns codes off, given a last one. */
  async disable(id: string, code: string): Promise<void> {
    const account = await this.use(id, code, () => ({
      totpSecret: null,
      totpStep: null,
      recoveryCodes: null,
    }));
    this.context.notify('twoFactorOff', account);
  }

  /** Signs in with a code of the app or a recovery code, each of which works once. */
  async check(id: string, code: string): Promise<User<T>> {
    return this.context.shown(
      await this.use(id, code, (used) => ({ ...used, signedInAt: new Date() })),
    );
  }

  private async use(
    id: string,
    code: string,
    change: (used: Update<AccountTable>) => Update<AccountTable>,
  ): Promise<Account> {
    const { attempts, store } = this.context;
    await attempts.check('code', id);
    const account = await store.existing(id);
    const used = codeUsed(account, code.replaceAll(/\s/g, ''));
    const changed =
      used === undefined
        ? undefined
        : await store.change(account, change(used), [
            'totpStep',
            'recoveryCodes',
          ]);
    if (changed === undefined) {
      throw wrongCode();
    }
    return changed;
  }
}

function codeUsed(
  { totpSecret, totpStep, recoveryCodes }: Account,
  code: string,
): Update<AccountTable> | undefined {
  if (TOTP_CODE.test(code)) {
    const step =
      totpSecret === null
        ? undefined
        : verifyTotp(code, totpSecret, { after: totpStep });
    return step === undefined ? undefined : { totpStep: step };
  }
  const hashes = recoveryCodes?.split(' ') ?? [];
  const match = matchRecoveryCode(code, hashes);
  return match === undefined
    ? undefined
    : { recoveryCodes: hashes.filter((hash) => hash !== match).join(' ') };
}
