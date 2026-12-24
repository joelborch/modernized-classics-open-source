import { z } from 'zod';
import { completeStructured, completeText, loadPrompt, pool, zeroUsage, addUsage, usageFromError } from '../model.js';
import { SETTINGS } from '../config.js';
import type { Chunk } from '../chunk.js';
import { Workspace, markDone, addStageUsage, type BookState } from '../state.js';
import { rewriteUserMessage } from './rewrite.js';

export const QaSchema = z.object({
  verdict: z.enum(['pass', 'revise']),
  stray_lines: z.array(z.string()).describe('Whole lines to delete verbatim'),
  issues: z.array(z.object({
    type: z.enum([
      'dropped_content', 'meaning_changed', 'flawed_analogy', 'persona_drift',
      'summarized', 'structural_defect', 'archaic_residue', 'meta_or_editorial',
    ]),
    description: z.string(),
    original_quote: z.string().describe('Short quote from original, or empty'),
    rewrite_quote: z.string().describe('Snippet from draft with the defect, or empty'),
    fix_instruction: z.string().describe('Actionable repair directive'),
  })),
});
export type QaResult = z.infer<typeof QaSchema>;

function describeIssue(issue: QaResult['issues'][number]): string {
  const { type, description, original_quote, rewrite_quote, fix_instruction } = issue;
  return [
    `- [${type}] ${description}`,
    original_quote && `Original snippet: "${original_quote}"`,
    rewrite_quote && `Draft location: "${rewrite_quote}"`,
    fix_instruction && `Action: ${fix_instruction}`,
  ].filter(Boolean).join('\n    ');
}

export function stripStrayLines(text: string, stray: string[]): string {
  if (!stray.length) return text;
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
  const bad = new Set(stray.map(norm).filter(Boolean));
  return text.split('\n').filter(line => !bad.has(norm(line))).join('\n').replace(/\n{3,}/g, '\n\n');
}

export async function qa(ws: Workspace, state: BookState, opts: { concurrency: number; force: boolean }): Promise<void> {
  const chunks = await ws.readJson<Chunk[]>('chunks.json');
  const system = await loadPrompt('qa');
  const rewriteSystem = await loadPrompt('rewrite');
  const reviseNote = await loadPrompt('revise');
  const pending = chunks.filter(c => opts.force || !state.chunks[c.id]?.qa);
  const usage = zeroUsage();

  async function reviewChunk(chunk: Chunk) {
    const { id } = chunk;
    const status = state.chunks[id] ??= { rewritten: false, revisions: 0 };
    let current = (await ws.readText('rewrites', `${id}.md`)) ?? '';
    try {
      let round = status.revisions;
      while (true) {
        const { data, usage: cost } = await completeStructured({
          system, schema: QaSchema, effort: SETTINGS.effort.qa,
          user: `<original>\n${chunk.text}\n</original>\n\n<rewrite>\n${current}\n</rewrite>`,
        });
        addUsage(usage, cost);
        // A cancelled re-review must leave the revision retryable.
        status.revisions = round;
        await ws.writeJson(`qa/${id}.json`, data);
        current = stripStrayLines(current, data.stray_lines);
        await ws.writeText(`rewrites/${id}.md`, current.trim() + '\n');

        const retry = data.verdict === 'revise' && round < SETTINGS.maxRevisions;
        if (!retry) {
          status.qa = data.verdict === 'pass' ? 'pass' : 'flagged';
          status.lastError = undefined;
          console.log(status.qa === 'pass' ? `[qa] ✔ ${id}` : `[qa] ⚑ ${id} — see qa/${id}.json`);
          break;
        }
        round++;
        console.log(`[qa] revising ${id} (round ${round}): ${data.issues.map(i => i.type).join(', ')}`);
        const issues = data.issues.map(describeIssue).join('\n\n');
        const revised = await completeText({
          system: rewriteSystem, effort: SETTINGS.effort.revise,
          user: `${rewriteUserMessage(chunk)}\n\n<previous_rewrite>\n${current}\n</previous_rewrite>\n\n${reviseNote}\n\n<issues>\n${issues}\n</issues>`,
        });
        addUsage(usage, revised.usage);
        current = revised.text;
      }
    } catch (error) {
      const failedUsage = usageFromError(error);
      if (failedUsage) addUsage(usage, failedUsage);
      status.qa = undefined;
      status.lastError = (error as Error).message;
      console.error(`[qa] ✖ ${id}: ${status.lastError}`);
      throw error;
    }
    await ws.save(state);
  }

  if (pending.length) {
    console.log(`[qa] reviewing ${pending.length}/${chunks.length} chunk(s), concurrency ${opts.concurrency}`);
    try {
      await pool(pending, opts.concurrency, reviewChunk);
    } catch (error) {
      addStageUsage(state, 'qa', usage);
      await ws.save(state);
      throw error;
    }
    addStageUsage(state, 'qa', usage);
  }

  // Check every chunk, including those flagged by an earlier run.
  const flagged = chunks.filter(c => state.chunks[c.id]?.qa === 'flagged').map(c => c.id);
  if (flagged.length) {
    if (pending.length) await ws.save(state);
    throw new Error(`QA failed closed: ${flagged.length} chunk(s) (${flagged.join(', ')}) remained flagged after ${SETTINGS.maxRevisions} revision attempts.`);
  }
  console.log(pending.length ? `[qa] done. All ${chunks.length} chunk(s) passed QA.` : '[qa] all chunks already reviewed');
  markDone(state, 'qa');
  await ws.save(state);
}
