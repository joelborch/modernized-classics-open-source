import { readdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { bulletShare, checkBookText, MAX_BULLET_SHARE, type BookTextAllowance } from './book-text-checks';

const booksRoot = path.join(process.cwd(), 'src/content/books');

const source = (slug: string) => path.join(booksRoot, slug, 'index.md');
const readBook = (slug: string) => readFileSync(source(slug), 'utf8');

// Every exception needs a reason. Remove an entry as soon as the text is fixed.
const ALLOWANCES: Record<string, BookTextAllowance[]> = {};
const PENDING: Record<string, string> = {};

// Written partly as bullet-point notes by the old pipeline, queued for a full redo.
const OUTLINE_PENDING = new Set([
  'art-of-war', 'communist-manifesto-and-das-kapital', 'economic-consequences-of-the-peace',
  'enquiry-concerning-human-understanding', 'nicomachean-ethics', 'on-liberty-utilitarianism-other-essays',
  'origin-of-species', 'second-treatise-of-government', 'varieties-of-religious-experience',
  'vindication-rights-of-woman', 'walden', 'wealth-of-nations',
]);

describe('book text', () => {
  const slugs = readdirSync(booksRoot).filter(s => existsSync(source(s)));

  for (const slug of slugs) {
    it.skipIf(slug in PENDING)(`${slug} has no pipeline leftovers, repeated passages or broken numbering`, () => {
      const problems = checkBookText(readBook(slug), ALLOWANCES[slug]);
      expect(problems.map(p => `${p.kind} line ${p.line}: ${p.detail}`)).toEqual([]);
    });
    it.skipIf(OUTLINE_PENDING.has(slug))(`${slug} is written as prose, not bullet-point notes`, () => {
      const { share } = bulletShare(readBook(slug));
      expect(share, `${(share * 100).toFixed(1)}% of lines are bullets`).toBeLessThanOrEqual(MAX_BULLET_SHARE);
    });
  }

  it('every outline exception is still an outline, so fixed books come off the list', () => {
    for (const slug of OUTLINE_PENDING) {
      const { share } = bulletShare(readBook(slug));
      expect(share, `${slug} is now prose; remove it from OUTLINE_PENDING`).toBeGreaterThan(MAX_BULLET_SHARE);
    }
  });

  it('every allowance still matches something, so stale exceptions get removed', () => {
    for (const [slug, allowances] of Object.entries(ALLOWANCES)) {
      const markdown = readBook(slug);
      const unallowed = checkBookText(markdown);
      for (const a of allowances) {
        expect(unallowed.some(p => p.kind === a.kind
          && markdown.replace(/\r\n/g, '\n').split('\n')[p.line - 1].trim().startsWith(a.startsWith)),
        `${slug}: allowance "${a.startsWith}" no longer matches`).toBe(true);
      }
    }
  });
});

describe('checkBookText', () => {
  const prose = 'paragraph of ordinary book prose that goes on for quite a while so that it passes the minimum length used for the duplicate paragraph check in these tests.';

  it('flags refusals, pipeline notes, repeats and backwards numbering', () => {
    const para = 'This is a long ' + prose;
    const md = [
      '---', 'title: Test', '---',
      '## Book 1', para,
      "I'm only a language model and can't help with that.",
      'The provided text consists of footnotes and endnotes.',
      '## Book 2', para,
      '## Book 2',
    ].join('\n');
    expect(checkBookText(md).map(p => p.kind)).toEqual(['leftover', 'leftover', 'duplicate', 'numbering']);
  });

  it('restarts chapter numbering under a new Book or Part', () => {
    const md = ['### Book I', '### Chapter 1', '### Chapter 2', '### Book II', '### Chapter 1'].join('\n');
    expect(checkBookText(md)).toEqual([]);
  });

  it('honours an allowance', () => {
    const para = 'Another long ' + prose;
    const md = [para, para].join('\n');
    expect(checkBookText(md, [{ kind: 'duplicate', startsWith: 'Another long', reason: 'test' }])).toEqual([]);
  });

  it('measures bullet share, ignoring headings, tables, quotes and numbered lists', () => {
    const md = ['---', 'title: T', '---', '# H', 'Prose.', '* a', '- b', '1. one', '| x |', '> q', ''].join('\n');
    expect(bulletShare(md)).toEqual({ bullets: 2, blocks: 4, share: 0.5 });
  });
});
