// Each pipeline/work/<slug> holds the source, resumable state, stage output and exclusive lock.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { hash, randomUUID } from 'node:crypto';
import type { RunConfig } from './provenance.js';
import { getWorkRoot, validateSlug } from './config.js';
import { addUsage, zeroUsage, type Usage } from './providers/types.js';

export { validateSlug, type Usage };
export const STAGES = ['extract', 'select', 'rewrite', 'qa', 'assemble', 'publish'] as const;
export type Stage = typeof STAGES[number];

export interface ChunkStatus {
  rewritten: boolean; revisions: number;
  qa?: 'pass' | 'revise' | 'flagged'; lastError?: string;
}
export interface BookState {
  runConfig?: RunConfig;
  configHistory?: { previous: RunConfig | null; next: string; reason: string; at: string }[];
  slug: string; sourceEpub: string; sourceSha256?: string;
  title: string; author: string;
  completed: Stage[]; updatedAt: string;
  chunks: Record<string, ChunkStatus>;
  usage: Record<string, Usage>;
}
export interface LockInfo { pid: number; hostname: string; operator: string; timestamp: string }

const sha256File = async (file: string) => hash('sha256', await fs.readFile(file));
const ensureDir = (dir: string) => fs.mkdir(dir, { recursive: true });
const json = (data: unknown) => JSON.stringify(data, null, 2) + '\n';

export class Workspace {
  readonly dir: string;
  readonly workRoot: string;
  constructor(readonly slug: string, workRoot?: string) {
    validateSlug(slug);
    this.workRoot = getWorkRoot(workRoot);
    this.dir = path.join(this.workRoot, this.slug);
  }
  file(...parts: string[]) { return path.join(this.dir, ...parts); }
  load() { return this.readJson<BookState>('state.json'); }
  save(state: BookState) { return saveState(this, state); }
  writeJson(name: string, data: unknown) { return writeJson(this.file(name), data); }
  async readJson<T>(name: string): Promise<T> { return JSON.parse(await fs.readFile(this.file(name), 'utf8')); }
  async readText(...parts: string[]) {
    try { return await fs.readFile(this.file(...parts), 'utf8'); } catch { return null; }
  }

  async writeText(name: string, text: string) {
    const file = this.file(name);
    await ensureDir(path.dirname(file));
    await fs.writeFile(file, text, 'utf8');
  }
  async ensureOutputDirs() {
    for (const dir of ['rewrites', 'qa']) await ensureDir(this.file(dir));
  }

  async init(sourceEpub: string, { title, author }: Pick<BookState, 'title' | 'author'>) {
    await this.ensureOutputDirs();
    const sourceSha256 = await sha256File(sourceEpub);
    const state: BookState = await this.load().catch(() => null) || {
      slug: this.slug, sourceEpub, sourceSha256: undefined, title, author,
      completed: [], chunks: {}, usage: {}, updatedAt: '',
    };
    let recorded = state.sourceSha256;
    if (!recorded && (state.completed.length || Object.keys(state.chunks).length)) {
      recorded = await sha256File(this.file('source.epub')).catch(() => undefined);
      if (!recorded) throw new Error(`Workspace "${this.slug}" has generated output but no verifiable source fingerprint. Resume with --slug only or start a new workspace.`);
    }
    if (recorded && recorded !== sourceSha256)
      throw new Error(`Workspace "${this.slug}" belongs to a different source EPUB. Use its existing source or choose a new slug.`);
    if (state.sourceSha256) return state;
    state.sourceSha256 = sourceSha256;
    await this.save(state);
    return state;
  }
}

/** Atomic write to JSON file via temporary file rename in the same directory. */
export async function writeJson(file: string, data: unknown): Promise<void> {
  const dir = path.dirname(file);
  await ensureDir(dir);
  const tmpFile = path.join(dir, `.${path.basename(file)}.${randomUUID()}.tmp`);
  await fs.writeFile(tmpFile, json(data), 'utf8');
  await fs.rename(tmpFile, file);
}
export const writeJsonAtomic = writeJson;

export async function saveState(target: string | Workspace, state: BookState): Promise<void> {
  state.updatedAt = new Date().toISOString();
  await writeJson(typeof target === 'string' ? target : target.file('state.json'), state);
}

const workspace = (target: string | Workspace, root?: string) =>
  typeof target === 'string' ? new Workspace(target, root) : target;

function getOperator() {
  const operator = process.env.MODERNIZE_OPERATOR || process.env.USER || process.env.USERNAME;
  if (operator) return operator;
  try { return os.userInfo().username || 'unknown'; } catch { return 'unknown'; }
}

export async function acquireSlugLock(target: string | Workspace, workRoot?: string): Promise<LockInfo> {
  const ws = workspace(target, workRoot);
  const info = { pid: process.pid, hostname: os.hostname(), operator: getOperator(), timestamp: new Date().toISOString() };
  await ensureDir(ws.dir);
  try {
    await fs.writeFile(ws.file('.lock'), json(info), { flag: 'wx' });
    return info;
  } catch (err: any) {
    if (err?.code !== 'EEXIST') throw err;
    const lock = await getSlugLock(ws);
    const owner = lock?.pid
      ? `by PID ${lock.pid} (${lock.operator}@${lock.hostname}) since ${lock.timestamp}`
      : '(.lock file exists)';
    throw new Error(`Slug "${ws.slug}" is locked ${owner}. Run "modernize unlock --slug ${ws.slug}" to force unlock if stale.`);
  }
}

export async function releaseSlugLock(target: string | Workspace, workRoot?: string): Promise<boolean> {
  return fs.unlink(workspace(target, workRoot).file('.lock')).then(() => true, err => {
    if (err?.code === 'ENOENT') return false;
    throw err;
  });
}

export async function getSlugLock(target: string | Workspace, workRoot?: string) {
  return workspace(target, workRoot).readJson<LockInfo>('.lock').catch(() => null);
}

export function markDone(state: BookState, stage: Stage) {
  if (!state.completed.includes(stage)) state.completed.push(stage);
}

export function restartFromStage(state: BookState, stage: Stage): void {
  const fromIdx = STAGES.indexOf(stage);
  state.completed = state.completed.filter((s) => STAGES.indexOf(s) < fromIdx);
  if (fromIdx > STAGES.indexOf('qa')) return;
  for (const chunk of Object.values(state.chunks)) {
    if (fromIdx <= STAGES.indexOf('rewrite')) chunk.rewritten = false;
    chunk.qa = chunk.lastError = undefined;
    chunk.revisions = 0;
  }
}

/** Explicit --from must not bypass unfinished upstream work or failed QA. */
export function assertStageReady(state: BookState, stage: Stage): void {
  const missing = STAGES.slice(0, STAGES.indexOf(stage)).filter(s => !state.completed.includes(s));
  if (missing.length) throw new Error(`Cannot run ${stage}: unfinished stages ${missing.join(', ')}`);
  if (stage !== 'assemble' && stage !== 'publish') return;
  const chunks = Object.values(state.chunks);
  if (!chunks.length || chunks.some(c => !c.rewritten || c.qa !== 'pass')) {
    throw new Error(`Cannot run ${stage}: every chunk must have a rewrite and passing QA`);
  }
}

export function addStageUsage(state: BookState, stage: string, u: Usage) {
  addUsage(state.usage[stage] ??= zeroUsage(), u);
}

export function slugify(s: string): string {
  return validateSlug(s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, ''));
}
