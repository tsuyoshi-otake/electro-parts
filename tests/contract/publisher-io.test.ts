import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openInMemory } from '../../src/db/connection.ts';
import { importSnapshot } from '../../src/db/importSnapshot.ts';
import { migrate, SQLITE_SCHEMA_VERSION } from '../../src/db/migrations/index.ts';
import { readStoreHistory } from '../../src/db/read.ts';
import { generateStoreDataset } from '../../src/publisher/generate.ts';
import { verifyStoreDataset, writeStoreDataset } from '../../src/publisher/write.ts';
import { day, SYNTHETIC_CAPABILITIES, syntheticSnapshot } from '../helpers/synthetic.ts';

const io = vi.hoisted(() => ({
  before: vi.fn<(op: 'read' | 'write', name: string) => Promise<void>>(),
  beforeRename: vi.fn<(source: string) => void>(),
  active: 0,
  peak: 0,
  activeDuringCleanup: [] as number[],
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  async function track<T>(op: 'read' | 'write', file: unknown, perform: () => Promise<T>): Promise<T> {
    if (typeof file !== 'string' || path.basename(path.dirname(file)) !== 'products') return perform();
    io.active++;
    io.peak = Math.max(io.peak, io.active);
    try {
      await io.before(op, path.basename(file));
      return await perform();
    } finally {
      io.active--;
    }
  }
  return {
    ...fs,
    rename: (...args: Parameters<typeof fs.rename>) => {
      io.beforeRename(String(args[0]));
      return fs.rename(...args);
    },
    readFile: (...args: Parameters<typeof fs.readFile>) => track('read', args[0], () => fs.readFile(...args)),
    writeFile: (...args: Parameters<typeof fs.writeFile>) => track('write', args[0], () => fs.writeFile(...args)),
    rm: (...args: Parameters<typeof fs.rm>) => {
      if (String(args[0]).includes('.staging-')) io.activeDuringCleanup.push(io.active);
      return fs.rm(...args);
    },
  };
});

function dataset(ids: string) {
  const db = openInMemory();
  try {
    migrate(db);
    importSnapshot(db, syntheticSnapshot(day(0), [...ids].map((id) => ({ id, name: `商品 ${id}` }))), {
      capabilities: SYNTHETIC_CAPABILITIES,
    });
    return generateStoreDataset(readStoreHistory(db, 'synthetic'), {
      generatedAt: day(1), sqliteSchemaVersion: SQLITE_SCHEMA_VERSION, sourceSchemaVersion: 'test',
    });
  } finally {
    db.close();
  }
}

function resetTracking(): void {
  io.before.mockReset();
  io.beforeRename.mockReset();
  io.peak = 0;
  io.activeDuringCleanup.length = 0;
}

let root: string;
beforeEach(async () => {
  resetTracking();
  root = await mkdtemp(path.join(os.tmpdir(), 'ep-publisher-io-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it('bounds product writes and reads to four and keeps every byte, including the final short batch', async () => {
  const data = dataset('abcdefghi');
  const written = await writeStoreDataset(root, data);
  expect(io.peak).toBe(4);
  resetTracking();
  const checked = await verifyStoreDataset(root, 'synthetic');
  expect(io.peak).toBe(4);
  expect(io.before).toHaveBeenCalledTimes(9);
  expect(checked).toMatchObject(written);
  const manifest = JSON.stringify(data.manifest);
  expect(await readFile(path.join(written.storeDir, 'manifest.json'), 'utf8')).toBe(manifest);
  let total = Buffer.byteLength(manifest);
  for (const product of data.products) {
    const body = JSON.stringify(product);
    total += Buffer.byteLength(body);
    expect(await readFile(path.join(written.storeDir, 'products', `${product.pageKey}.json`), 'utf8')).toBe(body);
  }
  expect(written.bytesTotal).toBe(total);
});

it('rejects a duplicate destination in a later batch before writing any product', async () => {
  const data = dataset('abcde');
  data.products[4]!.pageKey = 'a';
  await expect(writeStoreDataset(root, data)).rejects.toThrow('duplicate page key a');
  expect(io.before).not.toHaveBeenCalled();
});

it('restores the previous complete dataset if the final rename fails', async () => {
  const previous = await writeStoreDataset(root, dataset('ab'));
  io.beforeRename.mockImplementation((source) => {
    if (source.includes('.staging-') && !source.endsWith('.previous')) throw new Error('swap failed');
  });
  await expect(writeStoreDataset(root, dataset('c'))).rejects.toThrow('swap failed');
  expect(await verifyStoreDataset(root, 'synthetic')).toMatchObject(previous);
  expect(await readdir(path.dirname(previous.storeDir))).toEqual(['synthetic']);
});

it('preserves the recoverable copy and reports its path if rollback also fails', async () => {
  const previous = await writeStoreDataset(root, dataset('ab'));
  io.beforeRename.mockImplementation((source) => {
    if (source.includes('.staging-')) throw new Error('rename failed');
  });
  const saved = `${previous.storeDir}.staging-${process.pid}.previous`;
  await expect(writeStoreDataset(root, dataset('c'))).rejects.toThrow(`previous dataset preserved at ${saved}`);
  expect(JSON.parse(await readFile(path.join(saved, 'manifest.json'), 'utf8'))).toMatchObject({ productCount: 2 });
  expect(await readdir(path.dirname(previous.storeDir))).toEqual([path.basename(saved)]);
});

it.each(['read', 'write'] as const)('drains failed %s operations in name order without starting another batch', async (op) => {
  const previous = await writeStoreDataset(root, dataset('abcdefgh'));
  resetTracking();
  const first = new Error('a failed last');
  io.before.mockImplementation(async (_, name) => {
    if (name === 'b.json') throw new Error('b failed first');
    await nextTurn();
    if (name === 'a.json') throw first;
  });
  const pending = op === 'write' ? writeStoreDataset(root, dataset('abcdefghi')) : verifyStoreDataset(root, 'synthetic');
  await expect(pending).rejects.toBe(first);
  expect(io.before.mock.calls).toEqual(['a', 'b', 'c', 'd'].map((key) => [op, `${key}.json`]));
  expect(io.active).toBe(0);
  expect(io.activeDuringCleanup.every((active) => active === 0)).toBe(true);
  expect(await readdir(path.dirname(previous.storeDir))).toEqual(['synthetic']);
  resetTracking();
  expect(await verifyStoreDataset(root, 'synthetic')).toMatchObject(previous);
});

it('reports malformed product files in filename order across batches', async () => {
  const { storeDir } = await writeStoreDataset(root, dataset('abcdef'));
  for (const name of ['e.json', 'b.json', 'a.json']) await writeFile(path.join(storeDir, 'products', name), '{');
  io.before.mockImplementation(async (_, name) => { if (name === 'a.json') await nextTurn(); });
  await expect(verifyStoreDataset(root, 'synthetic')).rejects.toMatchObject({
    issues: ['a.json: not valid JSON', 'b.json: not valid JSON', 'e.json: not valid JSON'],
  });
});
