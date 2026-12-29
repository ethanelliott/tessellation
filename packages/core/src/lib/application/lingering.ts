import type { Logger } from '../logging/logger.js';

export const EXIT_GRACE = 5000;

export function exitIfLingering(log: Pick<Logger, 'warn'>): void {
  setTimeout(() => {
    log.warn('Stopped, but something is still open; exiting', openKinds());
    process.exit();
  }, EXIT_GRACE).unref();
}

function openKinds(): { open?: readonly string[] } {
  const kinds = new Set(process.getActiveResourcesInfo());
  return kinds.size === 0 ? {} : { open: [...kinds] };
}
