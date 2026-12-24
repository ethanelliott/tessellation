const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function toBase32(bytes: Uint8Array): string {
  const bits = Array.from(bytes, (byte) =>
    byte.toString(2).padStart(8, '0'),
  ).join('');
  return (bits.match(/.{1,5}/g) ?? [])
    .map((group) => ALPHABET[Number.parseInt(group.padEnd(5, '0'), 2)])
    .join('');
}

export function fromBase32(text: string): Buffer | undefined {
  const bits: string[] = [];
  for (const letter of text.replaceAll(/[\s=-]/g, '').toUpperCase()) {
    const value = ALPHABET.indexOf(letter);
    if (value === -1) {
      return undefined;
    }
    bits.push(value.toString(2).padStart(5, '0'));
  }
  const bytes = bits.join('').match(/.{8}/g) ?? [];
  return Buffer.from(bytes.map((byte) => Number.parseInt(byte, 2)));
}
