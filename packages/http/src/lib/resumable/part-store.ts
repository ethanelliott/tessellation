import { randomBytes } from 'node:crypto';
import { text } from 'node:stream/consumers';

/** Where unfinished uploads are kept. `Storage` from `@tessellation/storage` is one. */
export interface PartStorage {
  put: (key: string, content: Uint8Array) => Promise<void>;
  get: (
    key: string,
  ) => Promise<{ readonly body: AsyncIterable<Uint8Array> } | undefined>;
  delete: (key: string) => Promise<void>;
  list: (
    prefix: string,
  ) => AsyncIterable<{ readonly key: string; readonly size: number }>;
}

interface Part {
  readonly key: string;
  readonly size: number;
}

export interface UploadRecord {
  readonly size: number;
  readonly metadata: Readonly<Record<string, string>>;
  readonly done: boolean;
}

export interface UploadProgress extends UploadRecord {
  readonly id: string;
  readonly offset: number;
  readonly parts: readonly string[];
}

const RECORD = 'upload.json';
const OFFSET_DIGITS = 16;
const PART = /^(\d{16})(?:-[0-9a-f]{16})?$/;
const ID = /^([0-9a-z]{9})-[0-9a-f]{32}$/;

export class PartStore {
  constructor(
    private readonly storage: PartStorage,
    private readonly prefix: string,
  ) {}

  async create(record: UploadRecord): Promise<UploadProgress> {
    const id = `${Date.now().toString(36).padStart(9, '0')}-${randomBytes(16).toString('hex')}`;
    await this.save(id, record);
    return { ...record, id, offset: 0, parts: [] };
  }

  async find(id: string): Promise<UploadProgress | undefined> {
    if (!ID.test(id)) {
      return undefined;
    }
    const stored = await this.storage.get(this.key(id, RECORD));
    if (stored === undefined) {
      return undefined;
    }
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- only save() writes this file.
    const record = JSON.parse(await text(stored.body)) as UploadRecord;
    return record.done
      ? { ...record, id, offset: record.size, parts: [] }
      : { ...record, id, ...(await this.received(id)) };
  }

  async add(id: string, offset: number, bytes: Uint8Array): Promise<void> {
    const name = String(offset).padStart(OFFSET_DIGITS, '0');
    const own = randomBytes(8).toString('hex');
    await this.storage.put(this.key(id, `${name}-${own}`), bytes);
  }

  async *read({ parts }: UploadProgress): AsyncGenerator<Uint8Array> {
    for (const key of parts) {
      const part = await this.storage.get(key);
      if (part === undefined) {
        throw new Error(`Part ${key} of an upload is gone.`);
      }
      yield* part.body;
    }
  }

  async finish({ id, size, metadata }: UploadProgress): Promise<void> {
    await this.save(id, { size, metadata, done: true });
    await this.deleteAll(id, (key) => key !== this.key(id, RECORD));
  }

  async delete(id: string): Promise<void> {
    await this.deleteAll(id);
  }

  async deleteOlderThan(time: number): Promise<void> {
    for await (const { key } of this.storage.list(this.prefix)) {
      const [id] = key.slice(this.prefix.length).split('/');
      if (startOf(id) < time) {
        await this.storage.delete(key);
      }
    }
  }

  private async received(
    id: string,
  ): Promise<Pick<UploadProgress, 'offset' | 'parts'>> {
    const largest = new Map<number, Part>();
    const folder = this.key(id, '');
    for await (const part of this.storage.list(folder)) {
      const start = PART.exec(part.key.slice(folder.length))?.[1];
      const at = Number(start);
      if (start !== undefined && part.size > (largest.get(at)?.size ?? 0)) {
        largest.set(at, part);
      }
    }
    const parts: string[] = [];
    let offset = 0;
    for (
      let part = largest.get(0);
      part !== undefined;
      part = largest.get(offset)
    ) {
      parts.push(part.key);
      offset += part.size;
    }
    return { offset, parts };
  }

  private async deleteAll(
    id: string,
    chosen: (key: string) => boolean = () => true,
  ): Promise<void> {
    for await (const { key } of this.storage.list(this.key(id, ''))) {
      if (chosen(key)) {
        await this.storage.delete(key);
      }
    }
  }

  private async save(id: string, record: UploadRecord): Promise<void> {
    await this.storage.put(
      this.key(id, RECORD),
      Buffer.from(JSON.stringify(record)),
    );
  }

  private key(id: string, name: string): string {
    return `${this.prefix}${id}/${name}`;
  }
}

export function startOf(id: string): number {
  const time = ID.exec(id)?.[1];
  return time === undefined ? Number.POSITIVE_INFINITY : parseInt(time, 36);
}
