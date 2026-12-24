import type { Stats } from 'node:fs';
import { readFile } from 'node:fs/promises';

import { FileBody } from './file.js';

const LARGEST = 256 * 1024;
const SETTLED_MS = 2000;

export class LoadedFile extends FileBody {
  constructor(
    path: string,
    readonly stats: Stats,
    readonly bytes: Uint8Array,
  ) {
    super(path);
  }
}

export class FileMemory {
  private readonly files = new Map<string, LoadedFile>();
  private readonly loading = new Map<string, Promise<LoadedFile | undefined>>();
  private used = 0;

  constructor(private readonly limit: number) {}

  get(path: string, stats: Stats): LoadedFile | undefined {
    const loaded = this.files.get(path);
    if (loaded === undefined) {
      return undefined;
    }
    this.files.delete(path);
    if (!unchanged(loaded.stats, stats)) {
      this.used -= loaded.bytes.byteLength;
      return undefined;
    }
    this.files.set(path, loaded);
    return loaded;
  }

  async load(path: string, stats: Stats): Promise<LoadedFile | undefined> {
    if (
      stats.size > Math.min(LARGEST, this.limit) ||
      Date.now() - stats.ctimeMs < SETTLED_MS
    ) {
      return undefined;
    }
    let loading = this.loading.get(path);
    if (loading === undefined) {
      loading = this.read(path, stats).finally(() => this.loading.delete(path));
      this.loading.set(path, loading);
    }
    const loaded = await loading;
    return loaded !== undefined && unchanged(loaded.stats, stats)
      ? loaded
      : undefined;
  }

  private async read(
    path: string,
    stats: Stats,
  ): Promise<LoadedFile | undefined> {
    const bytes = await readFile(path);
    if (bytes.byteLength !== stats.size) {
      return undefined;
    }
    const loaded = new LoadedFile(path, stats, bytes);
    this.keep(loaded);
    return loaded;
  }

  private keep(loaded: LoadedFile): void {
    this.used +=
      loaded.bytes.byteLength -
      (this.files.get(loaded.path)?.bytes.byteLength ?? 0);
    this.files.delete(loaded.path);
    this.files.set(loaded.path, loaded);
    for (const [path, { bytes }] of this.files) {
      if (this.used <= this.limit) {
        return;
      }
      this.files.delete(path);
      this.used -= bytes.byteLength;
    }
  }
}

function unchanged(before: Stats, now: Stats): boolean {
  return (
    before.ino === now.ino &&
    before.dev === now.dev &&
    before.size === now.size &&
    before.mtimeMs === now.mtimeMs &&
    before.ctimeMs === now.ctimeMs
  );
}
