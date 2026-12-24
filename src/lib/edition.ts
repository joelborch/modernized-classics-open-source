import type { CollectionEntry } from 'astro:content';
import type { MarkdownHeading } from 'astro';
import seriesColors from '../data/series-colors.json';

export type Edition = CollectionEntry<'books'>;
export const displayAuthor = (author: string) => author.replace(/,\s*simplified\s*$/i, '').trim();
export function yearLabel(year?: number): string | undefined {
  if (year == null) return undefined;
  if (year < 0) return `${Math.abs(year)} BC`;
  return year < 1000 ? `AD ${year}` : String(year);
}

export const wordCount = (body: string | undefined) => body?.match(/\S+/g)?.length ?? 0;
export const readingMinutes = (words: number) => Math.max(1, Math.round(words / 230));
export const editionHref = (slug: string) => `/books/${slug}/`;
export function readingTime(words: number): string {
  const minutes = readingMinutes(words), hours = Math.floor(minutes / 60), rest = minutes % 60;
  return [hours && `${hours} h`, rest && `${rest} min`].filter(Boolean).join(' ');
}

export const formatWords = (words: number) => `${words >= 1000 ? Math.round(words / 1000) + ',000' : words} words`;
export const seriesColor = (slug: string): string | undefined => (seriesColors as Record<string, string>)[slug];

export type EditionSummary = ReturnType<typeof editionSummary>;
/** Shared by the home shelves, library and reading edition. */
export function editionSummary(book: Edition, words = wordCount(book.body)) {
  const { id: slug, data: { title, author, yearPublished, downloads, coverAlt } } = book;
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
const shelf = (id: string, title: string, note: string, slugs: string[]) => ({ id, title, note, slugs });
export const shelves = [
  shelf('stoics', 'The Stoics and the Greeks', 'How to live, from the people who asked first.',
    ['meditations', 'enchiridion', 'nicomachean-ethics', 'consolation-of-philosophy']),
  shelf('power', 'Power and the state', 'The arguments behind every constitution written since.',
    ['the-prince', 'art-of-war', 'leviathan', 'second-treatise-of-government', 'the-social-contract', 'common-sense',
     'on-liberty-utilitarianism-other-essays']),
  shelf('mind', 'Reason and the mind', 'What we can know, and how we know it.',
    ['enquiry-concerning-human-understanding', 'critique-of-pure-reason', 'problems-of-philosophy',
     'interpretation-of-dreams', 'varieties-of-religious-experience', 'thus-spoke-zarathustra']),
  shelf('economy', 'Markets, money, and the world', 'The books the modern economy still argues with.',
    ['wealth-of-nations', 'communist-manifesto-and-das-kapital', 'economic-consequences-of-the-peace', 'origin-of-species']),
  shelf('self', 'The self and society', 'Independence, conscience, and the good life, American style.',
    ['walden', 'self-reliance', 'civil-disobedience', 'vindication-rights-of-woman', 'as-a-man-thinketh',
     'how-to-get-what-you-want', 'the-game-of-life-and-how-to-play-it']),
];

export const startHere = [
  { slug: 'meditations', line: 'A Roman emperor’s private notes on keeping your head. The best first classic there is.' },
  { slug: 'the-prince', line: 'Machiavelli on power, without flinching. Five hundred years old and still uncomfortable.' },
  { slug: 'art-of-war', line: 'Sun Tzu’s short, exact manual on strategy, read by generals and founders alike.' },
];

export function sortByTitle<T extends { data: { title: string }; id: string }>(entries: T[]): T[] {
  return entries.toSorted((a, b) => a.data.title.localeCompare(b.data.title, 'en') || a.id.localeCompare(b.id, 'en'));
}
