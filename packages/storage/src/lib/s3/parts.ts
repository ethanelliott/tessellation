const SMALLEST = 8 * 1024 * 1024;
const SAME_SIZE = 1000;

export async function* partsOf(
  chunks: AsyncIterable<Uint8Array>,
): AsyncGenerator<Uint8Array> {
  let waiting: Uint8Array[] = [];
  let length = 0;
  let sent = 0;
  for await (const chunk of chunks) {
    waiting.push(chunk);
    length += chunk.byteLength;
    let size = sizeOf(sent);
    if (length >= size) {
      let joined = Buffer.concat(waiting);
      while (joined.length >= size) {
        yield joined.subarray(0, size);
        joined = joined.subarray(size);
        sent += 1;
        size = sizeOf(sent);
      }
      waiting = [joined];
      ({ length } = joined);
    }
  }
  if (length > 0) {
    yield Buffer.concat(waiting);
  }
}

function sizeOf(sent: number): number {
  return SMALLEST * 2 ** Math.floor(sent / SAME_SIZE);
}
