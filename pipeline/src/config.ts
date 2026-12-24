import path from 'node:path';
import type { Effort } from './providers/types.js';

export const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function validateSlug(slug: string): string {
  if (!slug || typeof slug !== 'string') throw new Error('Invalid slug: slug must be a non-empty string');
  if (slug.includes('..') || slug.includes('/') || slug.includes('\\')) {
    throw new Error(`Invalid slug "${slug}": path traversal characters (.., /, \\) are not allowed`);
  }
  if (!SLUG_REGEX.test(slug)) throw new Error(`Invalid slug "${slug}": must match pattern ${SLUG_REGEX.source}`);
  return slug;
}

export const ROOT = path.resolve(import.meta.dirname, '..', '..');
export const PIPELINE_DIR = path.join(ROOT, 'pipeline');
export const PROMPTS_DIR = path.join(PIPELINE_DIR, 'prompts');

export function getWorkRoot(customWorkRoot?: string): string {
  return path.resolve(customWorkRoot || process.env.MODERNIZE_WORK_ROOT || path.join(PIPELINE_DIR, 'work'));
}

export const WORK_ROOT = getWorkRoot();
export const BOOKS_DIR = path.join(ROOT, 'src', 'content', 'books');

// Character counts per request, per adjacent context window and per spine preview.
export const SETTINGS = {
  chunkChars: num('MODERNIZE_CHUNK_CHARS', 24_000),
  contextPrevChars: 400,
  contextNextChars: 500,
  previewChars: 300,
  effort: {
    select: effort('MODERNIZE_EFFORT_SELECT', 'high'),
    rewrite: effort('MODERNIZE_EFFORT_REWRITE', 'high'),
    qa: effort('MODERNIZE_EFFORT_QA', 'medium'),
    revise: effort('MODERNIZE_EFFORT_REVISE', 'high'),
    frontmatter: effort('MODERNIZE_EFFORT_FRONTMATTER', 'low'),
  } as const,
  maxRevisions: 2, // QA flags unresolved chunks after two revisions.
};

function num(envKey: string, fallback: number): number {
  const raw = process.env[envKey];
  const n = raw ? Number(raw) : fallback;
  if (!Number.isSafeInteger(n) || n < 1) throw new Error(`${envKey} must be a positive integer`);
  return n;
}

function effort(key: string, fallback: Effort): Effort {
  const value = process.env[key] ?? fallback;
  if (!['low', 'medium', 'high', 'xhigh', 'max'].includes(value)) throw new Error(`${key} has an unsupported effort`);
  return value as Effort;
}
