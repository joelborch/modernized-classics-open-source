import { completeText, loadPrompt, pool, usageFromError } from '../model.js';
import { SETTINGS } from '../config.js';
import type { Chunk } from '../chunk.js';
import { Workspace, markDone, addStageUsage, type BookState } from '../state.js';

export function rewriteUserMessage(chunk: Chunk): string {
  const { chapterTitle, part, partCount, text, prevContext, nextContext } = chunk;
  const heading = part === 1 ? `## ${chapterTitle}\n\n` : '';
  return [
    `Passage: "${chapterTitle}" (part ${part} of ${partCount})`,
    'Notice: This passage is a continuous excerpt. Do not add standalone introductions or concluding summaries.',
    `\n<previous_context>\n${prevContext || '(start of chapter/book)'}\n</previous_context>`,
    `\n<next_context>\n${nextContext || '(end of chapter/book)'}\n</next_context>`,
    `\n<passage>\n${heading}${text}\n</passage>`,
  ].join('\n');
}

/** Rewrite every chunk that doesn't have output yet, `concurrency` at a time. */
export async function rewrite(ws: Workspace, state: BookState, opts: { concurrency: number }): Promise<void> {
  const chunks = await ws.readJson<Chunk[]>('chunks.json');
  const system = await loadPrompt('rewrite');
  const pending: Chunk[] = [];
  function record(id: string, rewritten: boolean, lastError?: string) {
    const previous = state.chunks[id];
    state.chunks[id] = { ...previous, rewritten, revisions: previous?.revisions ?? 0, lastError };
  }
  for (const chunk of chunks) {
    const existing = await ws.readText('rewrites', `${chunk.id}.md`);
    if (existing && existing.trim().length > 60) record(chunk.id, true, state.chunks[chunk.id]?.lastError);
    else pending.push(chunk);
  }
  console.log(pending.length
    ? `[rewrite] ${pending.length}/${chunks.length} chunk(s), concurrency ${opts.concurrency}`
    : '[rewrite] all chunks already rewritten');

  let done = 0;
  await pool(pending, opts.concurrency, async (c) => {
    try {
      const { text, usage: u } = await completeText({ system, user: rewriteUserMessage(c), effort: SETTINGS.effort.rewrite });
      addStageUsage(state, 'rewrite', u);
      await ws.save(state);
      await ws.writeText(`rewrites/${c.id}.md`, text.trim() + '\n');
      record(c.id, true);
      console.log(`[rewrite] ✔ ${c.id} (${++done}/${pending.length}, ${u.output?.toLocaleString() ?? 'unknown'} tokens out)`);
    } catch (e) {
      const usage = usageFromError(e);
      if (usage) addStageUsage(state, 'rewrite', usage);
      record(c.id, false, (e as Error).message);
      console.error(`[rewrite] ✖ ${c.id}: ${(e as Error).message}`);
    }
    await ws.save(state);
  });
  const failed = chunks.filter((c) => !state.chunks[c.id]?.rewritten);
  if (failed.length) {
    await ws.save(state);
    throw new Error(`${failed.length} chunk(s) still missing: ${failed.map((c) => c.id).join(', ')}. Re-run to retry.`);
  }
  markDone(state, 'rewrite');
  await ws.save(state);
}
