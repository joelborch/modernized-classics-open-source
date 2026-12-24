// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Workspace, type BookState } from '../src/state';
import { BOOKS_DIR } from '../src/config';
import { publish } from '../src/stages/publish';
import { tempDir } from './fixtures/temp-dir';

let workDir: string;
vi.mock('../src/config.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/config')>(),
  get BOOKS_DIR() { return path.join(workDir, 'books'); },
}));

const modelSignal = vi.hoisted(() => ({ aborted: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
vi.mock('../src/model.js', () => ({
  loadPrompt: vi.fn().mockResolvedValue('system prompt'),
  completeStructured: vi.fn().mockResolvedValue({
    data: {
      title: 'Modern Title', author: 'Modern Author', yearPublished: 1920,
      description: 'A great modernized book description.', tags: ['classic', 'fiction', 'literature'],
      coverAlt: 'Cover art', coverPrompt: 'Prompt for cover generation',
    },
    usage: { input: 50, output: 50, cacheRead: 0, usd: 0.002 },
  }),
  modelAbort: { signal: modelSignal },
  usageFromError: (error: any) => error.usage,
}));

const testSlug = 'test-published-book';
beforeEach(async () => {
  workDir = await tempDir('pub-work-');
  modelSignal.aborted = false;
});

function bookState(overrides: Partial<BookState> = {}): BookState {
  return {
    slug: testSlug, sourceEpub: '/dummy.epub', title: 'Modern Title', author: 'Modern Author',
    completed: ['extract', 'select', 'rewrite', 'qa', 'assemble'],
    chunks: {}, usage: {}, updatedAt: new Date().toISOString(), ...overrides,
  };
}

async function setup(content = 'Modern content.', state = bookState()) {
  const ws = new Workspace(testSlug, workDir);
  await ws.writeText('book.md', `## Chapter 1\n\n${content}\n`);
  return { ws, state, target: path.join(BOOKS_DIR, testSlug, 'index.md') };
}

describe('publish stage validation and overwrite protection', () => {
  it('publishes successfully on fresh slug', async () => {
    const { ws, state, target } = await setup();
    const file = await publish(ws, state, { epub: false });
    expect(file).toBe(target);
    const content = await fs.readFile(file, 'utf8');
    expect(content).toContain('title: "Modern Title"');
    expect(content).toContain('## Chapter 1');
    expect(state.completed).toContain('publish');
  });

  it('rejects accidental overwrite when destination exists without force option', async () => {
    const { ws, state, target } = await setup('Content.');
    await publish(ws, state, { epub: false });
    await expect(publish(ws, state, { epub: false })).rejects.toThrow(/already exists\. Pass --force to overwrite/);
    await expect(publish(ws, state, { epub: false, force: true })).resolves.toBe(target);
  });

  it('validates slug and rejects invalid slugs / path escape', async () => {
    const slug = '../escaped-slug';
    const ws = Object.assign(Object.create(Workspace.prototype), {
      slug, dir: path.join(workDir, 'escaped'), readText: async () => 'book text', save: async () => {},
    });
    const state = bookState({ slug, title: 'Escaped Title', author: 'Author', completed: ['assemble'] });
    await expect(publish(ws, state, { epub: false })).rejects.toThrow(/path traversal/);
  });

  it('does not mark publish done when cancellation arrives before finalization', async () => {
    const state = bookState({ title: 'Title', author: 'Author', updatedAt: '' });
    const { ws } = await setup('Modern content.', state);
    modelSignal.aborted = true;
    await expect(publish(ws, state, { epub: false })).rejects.toThrow('cancelled');
    expect(state.completed).not.toContain('publish');
  });
});
