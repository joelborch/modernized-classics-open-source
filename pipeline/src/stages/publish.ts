import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { z } from 'zod';
import { modelAbort } from '../model.js';
import { watchCancellation } from '../providers/process.js';
import { generateMetadata } from './structured.js';
import { BOOKS_DIR, ROOT, validateSlug } from '../config.js';
import { Workspace, markDone, type BookState } from '../state.js';

const FrontmatterSchema = z.object({
  title: z.string(), author: z.string(), yearPublished: z.number().int(),
  description: z.string(), tags: z.array(z.string()).min(3).max(6),
  coverAlt: z.string(), coverPrompt: z.string(),
});

const exists = (file: string) => fs.access(file).then(() => true, () => false);
const yaml = JSON.stringify;

export async function publish(ws: Workspace, state: BookState, opts: { epub: boolean; force?: boolean }): Promise<string> {
  validateSlug(ws.slug);
  validateSlug(state.slug);
  const dir = path.join(BOOKS_DIR, ws.slug), rel = path.relative(BOOKS_DIR, dir);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Path escape detected: target directory "${dir}" is outside "${BOOKS_DIR}"`);
  }
  const target = path.join(dir, 'index.md');
  if (await exists(target) && !opts.force)
    throw new Error(`Destination "${target}" already exists. Pass --force to overwrite published book.`);

  const book = await ws.readText('book.md');
  if (!book) throw new Error('book.md missing; run assemble first.');

  const user = `Source title: ${state.title}\nSource author: ${state.author}\n\nOpening of the modernized text:\n\n${book.slice(0, 6000)}`;
  const fm = await generateMetadata(ws, state, 'frontmatter', user, FrontmatterSchema);
  throwIfCancelled();
  await fs.mkdir(dir, { recursive: true });
  const hasCover = await exists(path.join(dir, 'cover.png'));
  const markdown = [
    '---', `title: ${yaml(fm.title)}`, `author: ${yaml(fm.author)}`,
    `yearPublished: ${fm.yearPublished}`, `yearModernized: ${new Date().getFullYear()}`,
    `description: ${yaml(fm.description)}`,
    'tags:', ...fm.tags.map(tag => `  - ${yaml(tag)}`),
    ...(hasCover ? ['coverImage: ./cover.png', `coverAlt: ${yaml(fm.coverAlt)}`] : []),
    'downloads:', `  epub: /downloads/${ws.slug}.epub`, '---', book,
  ].join('\n');
  await fs.writeFile(target, markdown, 'utf8');

  if (!hasCover) {
    await fs.writeFile(path.join(dir, 'cover-prompt.txt'), fm.coverPrompt + '\n', 'utf8');
    console.log(`[publish] no cover.png yet; wrote cover-prompt.txt (generate-epubs removes it once a cover exists)`);
  }
  console.log(`[publish] wrote ${path.relative(ROOT, target)}`);

  if (opts.epub) {
    console.log('[publish] generating EPUBs...');
    await generateEpubs();
  }
  throwIfCancelled();
  markDone(state, 'publish');
  await ws.save(state);
  return target;
}

function throwIfCancelled() {
  if (modelAbort.signal.aborted) throw new Error('Run cancelled');
}

function generateEpubs() {
  throwIfCancelled();
  const windows = process.platform === 'win32', args = ['run', 'generate-epubs', '--silent'];
  return new Promise<void>((resolve, reject) => {
    const child = spawn('npm', args, { cwd: ROOT, stdio: 'inherit', shell: windows, detached: !windows });
    let cancelled = false;
    watchCancellation(child, modelAbort.signal, () => { cancelled = true; }, reject);
    child.on('error', reject).on('close', code => {
      if (cancelled) reject(new Error('Run cancelled'));
      else if (code === 0) resolve();
      else reject(new Error(`npm ${args.join(' ')} exited ${code}`));
    });
  });
}
