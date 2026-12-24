#!/usr/bin/env tsx
import fs from 'node:fs/promises';
import path from 'node:path';
import { modelAbort, zeroUsage, addUsage } from './model.js';
import { currentRunConfig, bindRunConfig } from './provenance.js';
import { readEpub } from './epub.js';
import { acquireSlugLock, releaseSlugLock, STAGES, Workspace, slugify,
  assertStageReady, restartFromStage, type BookState, type Stage } from './state.js';
import { extract } from './stages/extract.js';
import { select } from './stages/select.js';
import { rewrite } from './stages/rewrite.js';
import { qa } from './stages/qa.js';
import { assemble } from './stages/assemble.js';
import { publish } from './stages/publish.js';

function parseArgs(argv: string[]) {
  const switches = ['unlock', '--help', '--status', '--no-epub', '--force', '--force-qa', '--reselect', '--adopt-run-config'] as const;
  const flags = new Set<typeof switches[number]>();
  let epub: string | undefined, slug: string | undefined, workRoot: string | undefined;
  const options: { from?: Stage; to?: Stage; concurrency: number } = { concurrency: 4 };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i] === '-h' ? '--help' : argv[i];
    const flag = switches.find(name => name === t);
    if (flag) flags.add(flag);
    else if (t === '--slug') slug = argv[++i];
    else if (t === '--work-root') workRoot = argv[++i];
    else if (t === '--from' || t === '--to') {
      const name = argv[++i], stage = STAGES.find(s => s === name);
      if (!stage) throw new Error(`Stage must be one of ${STAGES.join(', ')}`);
      options[t === '--from' ? 'from' : 'to'] = stage;
    } else if (t === '--concurrency') options.concurrency = Number(argv[++i]);
    else if (t.startsWith('-')) throw new Error(`Unknown option ${t}`);
    else if (!epub && !flags.has('unlock')) epub = t;
  }
  return { flags, epub, slug, workRoot, ...options };
}

const HELP = `
modernize — turn a public-domain EPUB into a modernized book on the site

Usage:
  npm run modernize -- <book.epub> [--slug my-book] [--from STAGE] [--to STAGE]
  npm run modernize -- --slug my-book --status
  npm run modernize -- unlock --slug my-book

Stages (in order): ${STAGES.join(' → ')}

Options:
  --slug NAME        Folder name under src/content/books and pipeline/work (default: from EPUB title)
  --work-root DIR    Custom directory for work files (default: pipeline/work, or MODERNIZE_WORK_ROOT)
  --from STAGE       Re-run from this stage even if it already completed
  --to STAGE         Stop after this stage
  --concurrency N    Parallel model calls (default 4)
  --force            Overwrite existing published book or force execution
  --reselect         Ask the model to choose chapters again, ignoring selection.json
  --force-qa         Re-review every chunk, not just unreviewed ones
  --no-epub          Skip EPUB generation at the end
  --status           Print progress for a slug and exit
  --adopt-run-config Explicitly record settings for legacy output of unknown provenance

Commands:
  unlock             Release stale file lock for --slug

Choose MODERNIZE_PROVIDER=claude|codex|agy|custom and MODERNIZE_MODEL (gemini is an alias for AGY).
Claude defaults to opus; other providers require an explicit model. Authenticate your CLI locally.
See docs/providers.md for executable settings, the custom protocol and isolation limits.

Typical flow:
  1. npm run modernize -- pipeline/input/walden.epub --to select
     (inspect pipeline/work/walden/selection.json; edit if the model picked wrong)
  2. npm run modernize -- --slug walden
     (rewrite, QA, assemble, publish; safe to re-run)
  3. Add cover.png to src/content/books/walden/, then npm run build
`.trim();

async function main() {
  const { flags, epub, slug: requestedSlug, workRoot, from, to, concurrency } = parseArgs(process.argv.slice(2));
  if (flags.has('--help') || (!flags.has('unlock') && !epub && !requestedSlug)) return console.log(HELP);
  if (flags.has('unlock')) {
    if (!requestedSlug) throw new Error('Missing --slug for unlock command.');
    const ws = new Workspace(requestedSlug, workRoot);
    const released = await releaseSlugLock(ws);
    return console.log(`[lock] ${released ? 'released lock' : 'no active lock found'} for slug "${ws.slug}" in ${ws.workRoot}`);
  }

  const epubPath = epub && path.resolve(epub), book = epubPath ? await readEpub(epubPath) : undefined;
  const slug = requestedSlug ?? (book && slugify(book.title));
  if (!slug) throw new Error('Need an EPUB path or --slug.');
  const ws = new Workspace(slug, workRoot);
  const load = () => ws.load().catch(() => {
    const hint = flags.has('--status') ? 'Run without --status and pass' : 'Pass';
    throw new Error(`No workspace for "${slug}" under ${ws.workRoot}. ${hint} the EPUB path to start one.`);
  });
  if (flags.has('--status')) return printStatus(ws, await load());

  await acquireSlugLock(ws);
  try {
    const state = epubPath && book ? await ws.init(epubPath, book) : await load();
    const fromIdx = STAGES.indexOf(from ?? 'extract'), toIdx = STAGES.indexOf(to ?? 'publish');
    if (fromIdx > toIdx) throw new Error('--from must not be later than --to');
    if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new Error('--concurrency must be a positive integer');
    const rerun = from ? STAGES.slice(fromIdx) : [];
    if (toIdx >= STAGES.indexOf('select')) {
      const config = await currentRunConfig(), restartSelection = rerun.includes('select');
      if (restartSelection && state.runConfig?.fingerprint !== config.fingerprint) flags.add('--reselect');
      bindRunConfig(state, config, { restartSelection, adoptLegacy: flags.has('--adopt-run-config') });
    }
    if (from) restartFromStage(state, from);
    if (rerun.includes('qa')) {
      const clear = (dir: 'rewrites' | 'qa') => fs.rm(ws.file(dir), { recursive: true, force: true });
      if (rerun.includes('rewrite')) await clear('rewrites');
      await clear('qa');
      await ws.ensureOutputDirs();
    }
    await ws.save(state);

    console.log(`modernize "${state.title}" by ${state.author} → ${slug} (${state.runConfig?.details.provider ?? 'no model'} / ${state.runConfig?.details.model ?? 'extract only'})`);
    const started = Date.now();
    const run = {
      extract: () => extract(ws, state), assemble: () => assemble(ws, state),
      select: () => select(ws, state, { reuseSelection: !flags.has('--reselect') }),
      rewrite: () => rewrite(ws, state, { concurrency }),
      qa: () => qa(ws, state, { concurrency, force: flags.has('--force-qa') }),
      publish: () => publish(ws, state, { epub: !flags.has('--no-epub'), force: flags.has('--force') }),
    };
    for (const s of STAGES.slice(fromIdx, toIdx + 1)) {
      if (modelAbort.signal.aborted) throw new Error('Run cancelled');
      if (state.completed.includes(s)) { console.log(`— ${s}: done`); continue; }
      assertStageReady(state, s);
      console.log(`▶ ${s}`);
      await run[s]();
      if (modelAbort.signal.aborted) throw new Error('Run cancelled');
    }
    console.log(`\nfinished in ${Math.round((Date.now() - started) / 1000)}s`);
    printStatus(ws, state);
  } finally { await releaseSlugLock(ws); }
}

function printStatus(ws: Workspace, state: BookState) {
  const chunkList = Object.entries(state.chunks);
  const rewritten = chunkList.filter(([, c]) => c.rewritten).length;
  const pass = chunkList.filter(([, c]) => c.qa === 'pass').length;
  const flagged = chunkList.filter(([, c]) => c.qa === 'flagged');
  console.log(`\n${state.title} — ${state.author}\nworkspace: ${ws.dir}`);
  console.log(`stages: ${STAGES.map((s) => (state.completed.includes(s) ? `✔ ${s}` : `· ${s}`)).join('  ')}`);
  if (chunkList.length) console.log(`chunks: ${chunkList.length} total, ${rewritten} rewritten, ${pass} QA pass, ${flagged.length} flagged`);
  for (const [id, c] of flagged) console.log(`  ⚑ ${id}${c.lastError ? ` — ${c.lastError}` : ''} (see qa/${id}.json)`);
  const totals = zeroUsage();
  for (const u of Object.values(state.usage)) addUsage(totals, u);
  const count = (n: number | null) => n === null ? 'unknown' : n.toLocaleString();
  if (Object.keys(state.usage).length) console.log(`tokens: ${count(totals.input)} in, ${count(totals.output)} out, ${count(totals.cacheRead)} cached; reported cost: ${totals.usd === null ? 'unknown' : '$' + totals.usd.toFixed(2)}`);
}

for (const event of ['SIGINT', 'SIGTERM']) process.once(event, () => modelAbort.abort());

main().catch((err) => {
  console.error(`\n✖ ${err.message ?? err}`);
  process.exit(1);
});
