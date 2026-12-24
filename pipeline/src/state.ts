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
  rewritten: boolean;
  qa?: 'pass' | 'revise' | 'flagged';
  revisions: number;
  lastError?: string;
}

export interface BookState {
  runConfig?: RunConfig;
  configHistory?: { previous: RunConfig | null; next: string; reason: string; at: string }[];
  slug: string;
  sourceEpub: string;
  sourceSha256?: string;
  title: string;
  author: string;
  completed: Stage[];
  chunks: Record<string, ChunkStatus>;
  usage: Record<string, Usage>;
  updatedAt: string;
}

export interface LockInfo {
  pid: number;
  hostname: string;
  operator: string;
  timestamp: string;
}

export class Workspace {
  readonly slug: string;
  readonly workRoot: string;
  readonly dir: string;

  constructor(slug: string, workRoot?: string) {
    this.slug = validateSlug(slug);
    this.workRoot = getWorkRoot(workRoot);
    this.dir = path.join(this.workRoot, this.slug);
  }

  file(...parts: string[]) {
    return path.join(this.dir, ...parts);
  }

  async ensureOutputDirs() {
    await fs.mkdir(this.file('rewrites'), { recursive: true });
    await fs.mkdir(this.file('qa'), { recursive: true });
  }

  async init(sourceEpub: string, { title, author }: { title: string; author: string }) {
    await this.ensureOutputDirs();
    const sourceSha256 = await sha256File(sourceEpub);
    const existing = await this.load().catch(() => null);
    if (existing) {
      let recorded = existing.sourceSha256;
      if (!recorded && (existing.completed.length || Object.keys(existing.chunks).length)) {
        recorded = await sha256File(this.file('source.epub')).catch(() => undefined);
        if (!recorded) {
          throw new Error(`Workspace "${this.slug}" has generated output but no verifiable source fingerprint. Resume with --slug only or start a new workspace.`);
        }
      }
      if (recorded && recorded !== sourceSha256) {
        throw new Error(`Workspace "${this.slug}" belongs to a different source EPUB. Use its existing source or choose a new slug.`);
      }
      if (!existing.sourceSha256) {
        existing.sourceSha256 = sourceSha256;
        await this.save(existing);
      }
      return existing;
    }
    const state: BookState = {
      slug: this.slug, sourceEpub, sourceSha256, title, author,
      completed: [], chunks: {}, usage: {}, updatedAt: new Date().toISOString(),
    };
    await this.save(state);
    return state;
  }

  load() { return this.readJson<BookState>('state.json'); }
  save(state: BookState) { return saveState(this, state); }

  async readJson<T>(name: string): Promise<T> {
    return JSON.parse(await fs.readFile(this.file(name), 'utf8'));
  }

  writeJson(name: string, data: unknown) { return writeJson(this.file(name), data); }

  async readText(...parts: string[]) {
    try { return await fs.readFile(this.file(...parts), 'utf8'); }
    catch { return null; }
  }

  async writeText(name: string, text: string) {
    await fs.mkdir(path.dirname(this.file(name)), { recursive: true });
    await fs.writeFile(this.file(name), text, 'utf8');
  }
}

async function sha256File(file: string): Promise<string> {
  return hash('sha256', await fs.readFile(file));
}

/** Atomic write to JSON file via temporary file rename in the same directory. */
export async function writeJson(file: string, data: unknown): Promise<void> {
  const dir = path.dirname(file);
  await fs.mkdir(dir, { recursive: true });
  const tmpFile = path.join(dir, `.${path.basename(file)}.${randomUUID()}.tmp`);
  await fs.writeFile(tmpFile, JSON.stringify(data, null, 2) + '\n', 'utf8');
  await fs.rename(tmpFile, file);
}

export const writeJsonAtomic = writeJson;

/** Persist state.json atomically with updated timestamp. */
export async function saveState(target: string | Workspace, state: BookState): Promise<void> {
  state.updatedAt = new Date().toISOString();
  const file = typeof target === 'string' ? target : target.file('state.json');
  await writeJson(file, state);
}

function workspace(target: string | Workspace, workRoot?: string) {
  return typeof target === 'string' ? new Workspace(target, workRoot) : target;
}

function getOperator() {
  const operator = process.env.MODERNIZE_OPERATOR || process.env.USER || process.env.USERNAME;
  if (operator) return operator;
  try { return os.userInfo().username || 'unknown'; } catch { return 'unknown'; }
}

export async function acquireSlugLock(target: string | Workspace, workRoot?: string): Promise<LockInfo> {
  const ws = workspace(target, workRoot);
  const info = {
    pid: process.pid, hostname: os.hostname(), operator: getOperator(), timestamp: new Date().toISOString(),
  };
  await fs.mkdir(ws.dir, { recursive: true });
  try {
    await fs.writeFile(ws.file('.lock'), JSON.stringify(info, null, 2) + '\n', { flag: 'wx' });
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
  try {
    await fs.unlink(workspace(target, workRoot).file('.lock'));
    return true;
  } catch (err: any) {
    if (err?.code === 'ENOENT') return false;
    throw err;
  }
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
    chunk.qa = undefined;
    chunk.revisions = 0;
    chunk.lastError = undefined;
  }
}

/** Explicit --from must not bypass unfinished upstream work or failed QA. */
export function assertStageReady(state: BookState, stage: Stage): void {
  const prior = STAGES.slice(0, STAGES.indexOf(stage));
  const missing = prior.filter(s => !state.completed.includes(s));
  if (missing.length) throw new Error(`Cannot run ${stage}: unfinished stages ${missing.join(', ')}`);
  if (stage === 'assemble' || stage === 'publish') {
    const chunks = Object.values(state.chunks);
    if (!chunks.length || chunks.some(c => !c.rewritten || c.qa !== 'pass')) {
      throw new Error(`Cannot run ${stage}: every chunk must have a rewrite and passing QA`);
    }
  }
}

export function addStageUsage(state: BookState, stage: string, u: Usage) {
  addUsage(state.usage[stage] ??= zeroUsage(), u);
}

export function slugify(s: string): string {
  const slug = s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
  return validateSlug(slug);
}
