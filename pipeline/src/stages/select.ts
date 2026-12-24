import { z } from 'zod';
import { generateMetadata } from './structured.js';
import { SETTINGS } from '../config.js';
import { chunkChapters, type Chapter } from '../chunk.js';
import type { SpineItem } from '../epub.js';
import { Workspace, markDone, type BookState } from '../state.js';

const SelectionSchema = z.object({
  include: z.array(z.object({
    id: z.string().describe('Manifest id exactly as shown in the catalogue'),
    title: z.string().describe('Chapter title, or empty string when not confidently known'),
  })),
  reasoning: z.string(),
});
export type Selection = z.infer<typeof SelectionSchema>;

const BACKMATTER = /^(index|references|further reading|bibliography|appendix|notes?|glossary)\b/i;

// Reuse a manually edited selection.json unless the caller requests a fresh selection.
export async function select(ws: Workspace, state: BookState, opts: { reuseSelection: boolean }): Promise<void> {
  const items = await ws.readJson<SpineItem[]>('items.json');
  let selection = opts.reuseSelection ? await ws.readJson<Selection>('selection.json').catch(() => null) : null;

  if (!selection) {
    const catalogue = (await ws.readText('catalogue.txt'))!;
    console.log(`[select] asking ${SETTINGS.effort.select}-effort model to choose chapters...`);
    selection = await generateMetadata(ws, state, 'select', catalogue, SelectionSchema);
    await ws.writeJson('selection.json', selection);
    console.log(`[select] ${selection.include.length} item(s) chosen. ${selection.reasoning}`);
  } else {
    console.log(`[select] using existing selection.json (${selection.include.length} items)`);
  }

  const byId = new Map(items.map((i) => [i.id, i]));
  const chapters: Chapter[] = [];
  for (const { id, title } of selection.include) {
    const item = byId.get(id);
    if (!item) {
      console.warn(`[select] id "${id}" not in manifest; skipping`);
      continue;
    }
    const name = title?.trim() || item.title || '';
    if (BACKMATTER.test(name)) console.warn(`[select] skipping "${name}" (looks like back matter)`);
    else if (item.text.length < 50) console.warn(`[select] skipping ${id}: only ${item.text.length} chars`);
    else {
      const index = chapters.length + 1;
      chapters.push({ index, id, title: name || `Section ${index}`, text: item.text });
    }
  }
  if (!chapters.length) throw new Error('Selection produced no usable chapters. Inspect selection.json.');

  const chunks = chunkChapters(chapters, {
    chunkChars: SETTINGS.chunkChars,
    prevChars: SETTINGS.contextPrevChars,
    nextChars: SETTINGS.contextNextChars,
  });
  await ws.writeJson('chapters.json', chapters);
  await ws.writeJson('chunks.json', chunks);
  state.chunks = Object.fromEntries(
    chunks.map((c) => [c.id, state.chunks[c.id] ?? { rewritten: false, revisions: 0 }]),
  );
  const totalChars = chapters.reduce((n, c) => n + c.text.length, 0);
  console.log(`[select] ${chapters.length} chapter(s), ${chunks.length} chunk(s), ${totalChars.toLocaleString()} chars`);
  chapters.forEach((c) => console.log(`  ${String(c.index).padStart(2)}. ${c.title} (${c.text.length.toLocaleString()})`));
  markDone(state, 'select');
  await ws.save(state);
}
