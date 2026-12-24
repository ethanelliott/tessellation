import { InjectionToken } from '../di/token.js';

/** Whether the application was started to run one command: nothing should serve requests or take work. */
export const COMMAND_MODE = new InjectionToken<boolean>('COMMAND_MODE', {
  factory: () => false,
});
