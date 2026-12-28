import { Condition } from './comparison.js';

function containing(pattern: string): Condition<string> {
  return new Condition('containing', [pattern]);
}

function literally(text: string): string {
  return text.replaceAll(/[\\%_]/g, String.raw`\$&`);
}

/**
 * Text that has `text` somewhere in it, ignoring case. Unlike with `ilike()`,
 * every character stands for itself, so it is safe with what someone typed.
 */
export const includes = (text: string): Condition<string> =>
  containing(`%${literally(text)}%`);
/** Text that begins with `text`, ignoring case. */
export const startsWith = (text: string): Condition<string> =>
  containing(`${literally(text)}%`);
/** Text that ends with `text`, ignoring case. */
export const endsWith = (text: string): Condition<string> =>
  containing(`%${literally(text)}`);
