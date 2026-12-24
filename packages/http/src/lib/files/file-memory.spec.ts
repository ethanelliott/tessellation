import {
  mkdtempSync,
  rmSync,
  type Stats,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FileMemory } from './file-memory.js';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'memory-'));
});

afterEach(() => {
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

function write(name: string, content: string): { path: string; stats: Stats } {
  const path = join(root, name);
  writeFileSync(path, content);
  return { path, stats: statSync(path) };
}

function later(): void {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.now() + 60_000);
}

describe('FileMemory', () => {
  it('holds a file until it changes', async () => {
    const memory = new FileMemory(1000);
    const { path, stats } = write('a.txt', 'one');
    later();

    const loaded = await memory.load(path, stats);
    expect(String(loaded?.bytes)).toBe('one');
    expect(memory.get(path, stats)).toBe(loaded);

    const changed = write('a.txt', 'two');
    expect(memory.get(path, changed.stats)).toBeUndefined();
    vi.setSystemTime(Date.now() + 60_000);
    expect(String((await memory.load(path, changed.stats))?.bytes)).toBe('two');
  });

  it('leaves files that may still be being written on disk', async () => {
    const memory = new FileMemory(1000);
    const { path, stats } = write('a.txt', 'one');

    expect(await memory.load(path, stats)).toBeUndefined();
  });

  it('leaves out files that are too large, or changed size since', async () => {
    const { path, stats } = write('a.txt', 'one');
    write('a.txt', 'longer');
    later();

    expect(await new FileMemory(2).load(path, stats)).toBeUndefined();
    expect(await new FileMemory(0).load(path, stats)).toBeUndefined();
    expect(await new FileMemory(100).load(path, stats)).toBeUndefined();
  });

  it('drops the files used longest ago past its limit', async () => {
    const memory = new FileMemory(10);
    const files = ['a', 'b', 'c'].map((name) => write(name, 'xxxx'));
    later();
    const [a, b, c] = files as [
      (typeof files)[0],
      (typeof files)[0],
      (typeof files)[0],
    ];

    await memory.load(a.path, a.stats);
    await memory.load(b.path, b.stats);
    memory.get(a.path, a.stats);
    await memory.load(c.path, c.stats);

    expect(files.map((f) => memory.get(f.path, f.stats) !== undefined)).toEqual(
      [true, false, true],
    );
  });
});
