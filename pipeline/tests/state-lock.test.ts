// @vitest-environment node
import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { Workspace, writeJson, saveState, acquireSlugLock, releaseSlugLock, getSlugLock } from '../src/state';
import { tempDir } from './fixtures/temp-dir';

let tmpDir: string;
beforeEach(async () => { tmpDir = await tempDir('state-lock-test-'); });

describe('atomic JSON writes', () => {
  it('writes json atomically without leaving temp files behind', async () => {
    const targetFile = path.join(tmpDir, 'state.json');
    const data = { hello: 'world', count: 42 };
    await writeJson(targetFile, data);
    expect(JSON.parse(await fs.readFile(targetFile, 'utf8'))).toEqual(data);
    expect(await fs.readdir(tmpDir)).toEqual(['state.json']);
  });

  it('saveState atomically updates state file and timestamp', async () => {
    const ws = new Workspace('sample-slug', tmpDir);
    await saveState(ws, {
      slug: 'sample-slug', sourceEpub: '/path/to/source.epub', title: 'Sample Book', author: 'Sample Author',
      completed: ['extract'], chunks: {}, usage: {}, updatedAt: '2000-01-01T00:00:00.000Z',
    });
    const loaded = await ws.load();
    expect(loaded.title).toBe('Sample Book');
    expect(loaded.completed).toEqual(['extract']);
    expect(new Date(loaded.updatedAt).getTime()).toBeGreaterThan(new Date('2000-01-01').getTime());
    expect(await fs.readdir(ws.dir)).toEqual(['state.json']);
  });

  it('binds a workspace to source content and rejects a different EPUB for the same slug', async () => {
    const ws = new Workspace('source-bound', tmpDir);
    const [first, same, different] = ['first', 'same', 'different'].map(name => path.join(tmpDir, name + '.epub'));
    for (const file of [first, same]) await fs.writeFile(file, 'same source bytes');
    await fs.writeFile(different, 'different source bytes');

    const metadata = { title: 'One', author: 'Author' };
    const created = await ws.init(first, metadata);
    expect(created.sourceSha256).toMatch(/^[a-f0-9]{64}$/);
    await expect(ws.init(same, metadata)).resolves.toMatchObject({ sourceSha256: created.sourceSha256 });
    await expect(ws.init(different, { title: 'Two', author: 'Other' })).rejects.toThrow('different source EPUB');
  });
});

describe('slug locking', () => {
  it('acquires and releases file lock with complete metadata', async () => {
    const ws = new Workspace('my-book', tmpDir);
    const lock = await acquireSlugLock(ws);
    expect(lock.pid).toBe(process.pid);
    expect(lock.hostname).toBe(os.hostname());
    expect(typeof lock.operator).toBe('string');
    expect(new Date(lock.timestamp).getTime()).not.toBeNaN();
    expect(await getSlugLock(ws)).toEqual(lock);
    const exists = await fs.access(ws.file('.lock')).then(() => true, () => false);
    expect(exists).toBe(true);

    expect(await releaseSlugLock(ws)).toBe(true);
    expect(await getSlugLock(ws)).toBeNull();
    expect(await releaseSlugLock(ws)).toBe(false);
  });

  it('rejects concurrent lock acquisition on the same slug', async () => {
    const ws = new Workspace('locked-book', tmpDir);
    await acquireSlugLock(ws);
    await expect(acquireSlugLock(ws)).rejects.toThrow(/is locked by PID|is locked \(\.lock file exists\)/);
    await releaseSlugLock(ws);
    expect((await acquireSlugLock(ws)).pid).toBe(process.pid);
    await releaseSlugLock(ws);
  });

  it('works with slug string and workRoot parameter', async () => {
    expect((await acquireSlugLock('string-slug', tmpDir)).pid).toBe(process.pid);
    expect((await getSlugLock('string-slug', tmpDir))?.pid).toBe(process.pid);
    expect(await releaseSlugLock('string-slug', tmpDir)).toBe(true);
  });
});
