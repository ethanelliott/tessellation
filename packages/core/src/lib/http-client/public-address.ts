import { lookup } from 'node:dns';
import { BlockList, isIP, type LookupFunction } from 'node:net';

/** The address of a URL is in a private network, on this machine or otherwise not on the public internet. */
export class PrivateAddressError extends Error {
  override readonly name = 'PrivateAddressError';

  constructor(readonly host: string) {
    super(`${host} is not on the public internet.`);
  }
}

const RESERVED_IPV4: readonly [string, number][] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];
const RESERVED_IPV6: readonly [string, number][] = [
  ['::', 3],
  ['4000::', 2],
  ['8000::', 1],
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
];

const reserved = new BlockList();
for (const [network, prefix] of RESERVED_IPV4) {
  reserved.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of RESERVED_IPV6) {
  reserved.addSubnet(network, prefix, 'ipv6');
}

export class AllowedAddresses {
  private readonly allowed = new BlockList();

  constructor(allow: readonly string[]) {
    for (const entry of allow) {
      const parts = entry.split('/');
      const [address] = parts;
      const prefix = parts.at(1);
      const family = isIP(address);
      const bits = prefix === undefined ? widthOf(family) : Number(prefix);
      if (family === 0 || !Number.isInteger(bits)) {
        throw new TypeError(
          `publicFetch() allows addresses such as 10.1.2.3 and networks such as 10.1.0.0/16, not ${JSON.stringify(entry)}.`,
        );
      }
      this.allowed.addSubnet(address, bits, nameOf(family));
    }
  }

  private permits(address: string): boolean {
    const family = nameOf(isIP(address));
    return (
      this.allowed.check(address, family) || !reserved.check(address, family)
    );
  }

  checkHost(hostname: string): void {
    const address = hostname.replace(/^\[(.*)\]$/, '$1');
    if (isIP(address) !== 0 && !this.permits(address)) {
      throw new PrivateAddressError(address);
    }
  }

  readonly lookup: LookupFunction = (hostname, options, callback) => {
    lookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error !== null) {
        callback(error, []);
        return;
      }
      const usable = addresses.filter(({ address }) => this.permits(address));
      const first = usable.at(0);
      if (first === undefined) {
        callback(new PrivateAddressError(hostname), []);
      } else if (options.all === true) {
        callback(null, usable);
      } else {
        callback(null, first.address, first.family);
      }
    });
  };
}

function widthOf(family: number): number {
  return family === 6 ? 128 : 32;
}

function nameOf(family: number): 'ipv4' | 'ipv6' {
  return family === 6 ? 'ipv6' : 'ipv4';
}
