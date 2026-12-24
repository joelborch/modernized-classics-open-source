// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { Workspace, type BookState } from '../src/state';
import { SETTINGS } from '../src/config';
import { qa } from '../src/stages/qa';
import { completeStructured, completeText } from '../src/model';
import { tempDir } from './fixtures/temp-dir';

vi.mock('../src/model.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/model')>(),
  loadPrompt: vi.fn().mockResolvedValue('system prompt'),
  completeStructured: vi.fn(),
  completeText: vi.fn(),
}));

const usage = { input: 10, output: 10, cacheRead: 0, usd: 0.001 };
const pass = { data: { verdict: 'pass', stray_lines: [], issues: [] }, usage };
const review = vi.mocked(completeStructured);

async function setup(slug: string, ...texts: string[]) {
  const ws = new Workspace(slug, await tempDir('qa-test-'));
  const chunks = texts.map((text, i) => ({
    id: `ch01-p0${i + 1}`, chapterIndex: 1, chapterTitle: 'Ch1', part: i + 1, partCount: 1, text,
  }));
  await ws.writeJson('chunks.json', chunks);
  for (const { id, part } of chunks) await ws.writeText(`rewrites/${id}.md`, `Rewrite ${part}`);
  const state: BookState = {
    slug, sourceEpub: '/dummy/source.epub', title: 'QA Book', author: 'QA Author',
    completed: ['extract', 'select', 'rewrite'], usage: {}, updatedAt: '',
    chunks: Object.fromEntries(chunks.map(({ id }) => [id, { rewritten: true, revisions: 0 }])),
  };
  await ws.save(state);
  review.mockReset();
  vi.mocked(completeText).mockReset();
  return { ws, state, run: () => qa(ws, state, { concurrency: 1, force: false }) };
}

describe('qa fail-closed logic', () => {
  it('throws error and does not mark QA stage done when chunks remain flagged after max revisions', async () => {
    const { ws, run } = await setup('qa-book', 'Original text 1', 'Original text 2');
    await ws.ensureOutputDirs();
    const issues = [{ type: 'dropped_content', description: 'Missing half the paragraph', original_quote: 'test' }];
    review.mockImplementation(async ({ user }) => user.includes('Original text 2')
      ? { data: { verdict: 'revise', stray_lines: [], issues }, usage }
      : pass);
    vi.mocked(completeText).mockResolvedValue({ text: 'Revised rewrite 2', usage });

    await expect(run()).rejects.toThrow(
      /QA failed closed: 1 chunk\(s\) \(ch01-p02\) remained flagged after 2 revision attempts/
    );
    const savedState = await ws.load();
    expect(savedState.completed).not.toContain('qa');
    expect(savedState.chunks['ch01-p01'].qa).toBe('pass');
    expect(savedState.chunks['ch01-p02'].qa).toBe('flagged');
    expect(savedState.chunks['ch01-p02'].revisions).toBe(SETTINGS.maxRevisions);
  });

  it('completes QA stage and marks stage done when all chunks pass', async () => {
    const { ws, run } = await setup('qa-pass-book', 'Original text 1');
    await ws.ensureOutputDirs();
    review.mockResolvedValue(pass);
    await run();
    const savedState = await ws.load();
    expect(savedState.completed).toContain('qa');
    expect(savedState.chunks['ch01-p01'].qa).toBe('pass');
  });

  it('leaves a cancelled review retryable and completes it on the next run', async () => {
    const { state, run } = await setup('qa-retry-book', 'Original text');
    review.mockRejectedValueOnce(new Error('Model call cancelled'));
    await expect(run()).rejects.toThrow('cancelled');
    expect(state.chunks['ch01-p01'].qa).toBeUndefined();
    expect(state.chunks['ch01-p01'].lastError).toBe('Model call cancelled');

    review.mockResolvedValueOnce(pass);
    await run();
    expect(state.chunks['ch01-p01'].qa).toBe('pass');
    expect(state.chunks['ch01-p01'].lastError).toBeUndefined();
  });
});
