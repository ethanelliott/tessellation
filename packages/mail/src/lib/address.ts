/** An email address, with the name to show for it. */
export interface Mailbox {
  readonly name?: string;
  readonly address: string;
}

/** One address: `ada@example.com`, `Ada <ada@example.com>` or a `Mailbox`. */
export type Address = string | Mailbox;

const SPECIAL = String.raw`[^\s@<>()[\]\\,;:"]`;
const ADDRESS = new RegExp(`^${SPECIAL}+@${SPECIAL}+$`, 'u');
const NAMED = /^([^<>]*)<([^<>]*)>$/u;

export function mailbox(value: Address): Mailbox {
  const { name, address } = typeof value === 'string' ? parse(value) : value;
  if (!ADDRESS.test(address)) {
    throw new TypeError(
      `${JSON.stringify(value)} is not one email address. Pass several as a list.`,
    );
  }
  return name === undefined || name === '' ? { address } : { name, address };
}

export function mailboxes(
  value: Address | readonly Address[] | undefined,
): Mailbox[] {
  if (value === undefined) {
    return [];
  }
  return isList(value) ? value.map(mailbox) : [mailbox(value)];
}

function isList(
  value: Address | readonly Address[],
): value is readonly Address[] {
  return Array.isArray(value);
}

function parse(value: string): Mailbox {
  const named = NAMED.exec(value.trim());
  return named === null
    ? { address: value.trim() }
    : {
        name: named[1].trim().replace(/^"(.*)"$/u, '$1'),
        address: named[2].trim(),
      };
}
