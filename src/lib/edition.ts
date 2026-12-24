import type { CollectionEntry } from 'astro:content';
import type { MarkdownHeading } from 'astro';
import seriesColors from '../data/series-colors.json';

export type Edition = CollectionEntry<'books'>;

/** The author as printed: frontmatter carries a ", simplified" suffix on some titles. */
export const displayAuthor = (author: string) => author.replace(/,\s*simplified\s*$/i, '').trim();

/** Original publication year as a label: "AD 180", "AD 524", "1776". */
export function yearLabel(year?: number): string | undefined {
  if (year == null) return undefined;
  if (year < 0) return `${Math.abs(year)} BC`;
  return year < 1000 ? `AD ${year}` : String(year);
}

export const wordCount = (body: string | undefined) => body?.match(/\S+/g)?.length ?? 0;
export const readingMinutes = (words: number) => Math.max(1, Math.round(words / 230));
export const editionHref = (slug: string) => `/books/${slug}/`;

/** Reading time at roughly 230 words a minute, printed as "10 h 30 min" or "48 min". */
export function readingTime(words: number): string {
  const minutes = readingMinutes(words);
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

export function formatWords(words: number): string {
  return `${words >= 1000 ? Math.round(words / 1000) + ',000' : words} words`;
}

/** One colour per edition, sampled from its cover by scripts/series-colors.mjs. */
export function seriesColor(slug: string): string | undefined {
  return (seriesColors as Record<string, string>)[slug];
}

export type EditionSummary = ReturnType<typeof editionSummary>;

/** Shared by the home shelves, library and reading edition. */
export function editionSummary(book: Edition, words = wordCount(book.body)) {
  const { title, author, yearPublished, downloads, coverAlt } = book.data;
  const slug = book.id;
  return {
    slug, title, author: displayAuthor(author), yearLabel: yearLabel(yearPublished),
    minutes: readingMinutes(words), length: readingTime(words),
    epub: downloads?.epub || `/downloads/${slug}.epub`, series: seriesColor(slug), coverAlt,
  };
}

export interface Chapter extends MarkdownHeading { index: number }

/** Keep distinct level-one essays. Prefer ## divisions, falling back to ### for short contents. */
export function chaptersFrom(headings: MarkdownHeading[], title: string): Chapter[] {
  const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const bookTitle = normalize(title);
  const candidates = headings.filter(h => h.depth === 3 || (h.depth <= 2 && normalize(h.text) !== bookTitle));
  const count = (depth: number) => candidates.filter(h => h.depth === depth).length;
  const division = count(2) < 3 && count(3) >= 2 ? 3 : 2;
  return candidates.filter(h => h.depth === 1 || h.depth === division)
    .map(({ slug, text, depth }, i) => ({
      slug, depth, index: i + 1, text: text.replace(/\s+/g, ' ').replace(/^[#\s]+/, '').trim(),
    }));
}

/** Editorial shelving for the home page. Any slug not listed lands in "Further reading". */
export const shelves: { id: string; title: string; note: string; slugs: string[] }[] = [
  {
    id: 'stoics', title: 'The Stoics and the Greeks',
    note: 'How to live, from the people who asked first.',
    slugs: ['meditations', 'enchiridion', 'nicomachean-ethics', 'consolation-of-philosophy'],
  },
  {
    id: 'power', title: 'Power and the state',
    note: 'The arguments behind every constitution written since.',
    slugs: ['the-prince', 'art-of-war', 'leviathan', 'second-treatise-of-government', 'the-social-contract', 'common-sense', 'on-liberty-utilitarianism-other-essays'],
  },
  {
    id: 'mind', title: 'Reason and the mind',
    note: 'What we can know, and how we know it.',
    slugs: ['enquiry-concerning-human-understanding', 'critique-of-pure-reason', 'problems-of-philosophy', 'interpretation-of-dreams', 'varieties-of-religious-experience', 'thus-spoke-zarathustra'],
  },
  {
    id: 'economy', title: 'Markets, money, and the world',
    note: 'The books the modern economy still argues with.',
    slugs: ['wealth-of-nations', 'communist-manifesto-and-das-kapital', 'economic-consequences-of-the-peace', 'origin-of-species'],
  },
  {
    id: 'self', title: 'The self and society',
    note: 'Independence, conscience, and the good life, American style.',
    slugs: ['walden', 'self-reliance', 'civil-disobedience', 'vindication-rights-of-woman', 'as-a-man-thinketh', 'how-to-get-what-you-want', 'the-game-of-life-and-how-to-play-it'],
  },
];

export const startHere: { slug: string; line: string }[] = [
  { slug: 'meditations', line: 'A Roman emperor’s private notes on keeping your head. The best first classic there is.' },
  { slug: 'the-prince', line: 'Machiavelli on power, without flinching. Five hundred years old and still uncomfortable.' },
  { slug: 'art-of-war', line: 'Sun Tzu’s short, exact manual on strategy, read by generals and founders alike.' },
];

export function sortByTitle<T extends { data: { title: string }; id: string }>(entries: T[]): T[] {
  return [...entries].sort(
    (left, right) => left.data.title.localeCompare(right.data.title, 'en') || left.id.localeCompare(right.id, 'en'),
  );
}
