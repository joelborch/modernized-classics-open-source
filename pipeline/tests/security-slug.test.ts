// @vitest-environment node
import { describe, it, expect, afterEach, vi } from 'vitest';
import path from 'node:path';
import { validateSlug, getWorkRoot, PIPELINE_DIR } from '../src/config';
import { Workspace, slugify } from '../src/state';

describe('validateSlug', () => {
  it('accepts valid canonical slugs', () => {
    for (const slug of ['walden', 'the-great-gatsby', '1984', 'book-123-abc']) {
      expect(validateSlug(slug)).toBe(slug);
    }
  });

  it('rejects path traversal attempts', () => {
    for (const slug of ['..', '../walden', 'walden/..', 'sub/slug', 'sub\\slug', '..\\walden']) {
      expect(() => validateSlug(slug)).toThrow(/path traversal/);
    }
  });

  it('rejects non-canonical slug formats', () => {
    expect(() => validateSlug('')).toThrow(/non-empty/);
    const invalid = ['Walden', '-leading-hyphen', 'trailing-hyphen-', 'double--hyphen', 'with space', 'special@char', 'walden.epub'];
    for (const slug of invalid) expect(() => validateSlug(slug)).toThrow(/must match pattern/);
  });

  it('slugify normalizes and validates titles', () => {
    expect(slugify('The Great Gatsby')).toBe('the-great-gatsby');
    expect(slugify('Café & Restaurant')).toBe('cafe-restaurant');
    expect(() => slugify('---')).toThrow();
  });
});

describe('getWorkRoot', () => {
  const defaultRoot = path.join(PIPELINE_DIR, 'work');
  const env = '/custom/env/work';
  const arg = '/explicit/arg/work';
  afterEach(() => { vi.unstubAllEnvs(); });

  it.each([
    ['defaults to pipeline/work in repository', undefined, undefined, defaultRoot],
    ['respects MODERNIZE_WORK_ROOT environment variable', env, undefined, path.resolve(env)],
    ['prioritizes explicit custom work root argument', env, arg, path.resolve(arg)],
  ] as const)('%s', (_, value, root, expected) => {
    vi.stubEnv('MODERNIZE_WORK_ROOT', value);
    expect(getWorkRoot(root)).toBe(expected);
  });

  it('Workspace uses provided work root or default', () => {
    vi.stubEnv('MODERNIZE_WORK_ROOT', undefined);
    for (const root of [undefined, '/custom/work/path']) {
      const ws = new Workspace('test-slug', root);
      const expected = root ? path.resolve(root) : defaultRoot;
      expect(ws.workRoot).toBe(expected);
      expect(ws.dir).toBe(path.join(expected, 'test-slug'));
    }
  });

  it('Workspace rejects invalid slugs on instantiation', () => {
    expect(() => new Workspace('../invalid')).toThrow(/path traversal/);
    expect(() => new Workspace('Invalid Slug')).toThrow(/must match pattern/);
  });
});
