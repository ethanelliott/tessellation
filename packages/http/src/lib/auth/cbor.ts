type CborKey = string | number;

export type CborMap = ReadonlyMap<CborKey, unknown>;

const MAX_DEPTH = 8;

export function decodeCbor(
  bytes: Buffer,
  start = 0,
): { readonly value: unknown; readonly end: number } {
  const reader = new Reader(bytes, start);
  const value = reader.value(0);
  return { value, end: reader.position };
}

class Reader {
  constructor(
    private readonly bytes: Buffer,
    public position: number,
  ) {}

  value(depth: number): unknown {
    if (depth > MAX_DEPTH) {
      throw new RangeError('The CBOR is nested too deeply.');
    }
    const initial = this.take(1).readUInt8();
    const major = initial >> 5;
    const info = initial & 0b1_1111;
    if (major === 7) {
      return simple(info);
    }
    const argument = this.argument(info);
    switch (major) {
      case 0:
        return argument;
      case 1:
        return -1 - argument;
      case 2:
        return this.take(argument);
      case 3:
        return this.take(argument).toString();
      case 4:
        return this.list(argument, depth);
      case 5:
        return this.map(argument, depth);
      default:
        throw new TypeError('The CBOR has a tag, which is not supported.');
    }
  }

  private argument(info: number): number {
    if (info < 24) {
      return info;
    }
    switch (info) {
      case 24:
        return this.take(1).readUInt8();
      case 25:
        return this.take(2).readUInt16BE();
      case 26:
        return this.take(4).readUInt32BE();
      default:
        throw new RangeError('The CBOR has a length that is not supported.');
    }
  }

  private list(length: number, depth: number): unknown[] {
    const items: unknown[] = [];
    while (items.length < length) {
      items.push(this.value(depth + 1));
    }
    return items;
  }

  private map(length: number, depth: number): CborMap {
    const entries = new Map<CborKey, unknown>();
    for (let index = 0; index < length; index += 1) {
      const key = this.value(depth + 1);
      if (typeof key !== 'string' && typeof key !== 'number') {
        throw new TypeError('The CBOR has a key that is not text or a number.');
      }
      entries.set(key, this.value(depth + 1));
    }
    return entries;
  }

  private take(length: number): Buffer {
    const end = this.position + length;
    if (end > this.bytes.byteLength) {
      throw new RangeError('The CBOR ends too soon.');
    }
    const taken = this.bytes.subarray(this.position, end);
    this.position = end;
    return taken;
  }
}

function simple(info: number): unknown {
  switch (info) {
    case 20:
      return false;
    case 21:
      return true;
    case 22:
      return null;
    default:
      throw new TypeError('The CBOR has a value that is not supported.');
  }
}
