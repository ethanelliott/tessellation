import type { Application } from '../application/application.js';
import { inject } from '../di/inject.js';
import { Injector } from '../di/injector.js';
import type { DoctorCheck } from '../doctor/doctor-check.js';
import type { Logger } from '../logging/logger.js';
import { errorMessage } from '../util/errors.js';
import {
  findMissingProviders,
  type MissingProviderUse,
} from './missing-providers.js';

export const providerCheck: DoctorCheck = {
  name: 'the providers',
  run: async () =>
    (await findMissingProviders(inject(Injector))).map((missing) => ({
      level: 'problem',
      message: described(missing),
      fix: missing.fix,
    })),
};

export async function warnAboutMissingProviders(
  { injector }: Application,
  log: Pick<Logger, 'debug' | 'warn'>,
): Promise<void> {
  try {
    for (const missing of await findMissingProviders(injector)) {
      log.warn(`${described(missing)} ${missing.fix}`);
    }
  } catch (error) {
    log.debug(`Did not check the providers: ${errorMessage(error)}`);
  }
}

function described({ name, places }: MissingProviderUse): string {
  const [first = '', ...others] = places;
  const more =
    others.length === 0
      ? ''
      : ` and ${others.length} other ${others.length === 1 ? 'place' : 'places'}`;
  return `${name}, used in ${first}${more}, lacks a provider.`;
}
