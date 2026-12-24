import { useEffect, useMemo, useState } from 'react';
import Fuse from 'fuse.js';
import type { EditionSummary } from '../lib/edition';

export interface LibraryBook extends EditionSummary {
  description: string; tags: string[];
  year?: number; shelf: string;
  cover?: { src: string; srcSet: string; width: number; height: number };
}

interface Option<T extends string = string> { id: T; title: string }
interface Props { books: LibraryBook[]; shelves: Option[] }
const STORAGE_VIEW = 'mc-library-view';
const views = [{ id: 'covers', title: 'Covers' }, { id: 'spines', title: 'Spines' }] as const;
type View = typeof views[number]['id'];
const orders = { title: 'By title', year: 'Oldest first', length: 'Shortest first' };
type Sort = keyof typeof orders;
const weights = { title: 0.45, author: 0.35, tags: 0.12, description: 0.08 };

function choices<T extends string>(label: string, options: readonly Option<T>[], active: T, select: (id: T) => void) {
  return <div className="library-filter" role="group" aria-label={label}>
    <span className="t-label">{label}</span>
    <div className="chips">
      {options.map(({ id, title }) => (
        <button key={id} type="button" aria-pressed={active === id} onClick={() => select(id)}>{title}</button>
      ))}
    </div>
  </div>;
}

export default function LibraryClient({ books, shelves }: Props) {
  const [query, setQuery] = useState('');
  const [shelf, setShelf] = useState('all');
  const [sort, setSort] = useState<Sort>('title');
  const [view, setView] = useState<View>('covers');

  useEffect(() => {
    try {
      const saved = localStorage.getItem(STORAGE_VIEW);
      setView(views.find(v => v.id === saved)?.id ?? 'covers');
    } catch { /* ignore */ }
  }, []);
  const changeView = (next: View) => {
    setView(next);
    try { localStorage.setItem(STORAGE_VIEW, next); } catch { /* ignore */ }
  };

  const fuse = useMemo(() => new Fuse(books, {
    keys: Object.entries(weights).map(([name, weight]) => ({ name, weight })),
    threshold: 0.35, ignoreLocation: true, minMatchCharLength: 2,
  }), [books]);
  const term = query.trim();
  const results = useMemo(() => {
    const matches = term ? fuse.search(term).map(r => r.item) : books;
    const list = matches.filter(book => shelf === 'all' || book.shelf === shelf);
    if (term && sort === 'title') return list; // Preserve Fuse relevance.
    const rank = (book: LibraryBook) => sort === 'year' ? book.year ?? 9999 : sort === 'length' ? book.minutes : 0;
    return list.sort((a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title, 'en'));
  }, [books, fuse, term, shelf, sort]);

  const covers = view === 'covers', List = covers ? 'ul' : 'ol';
  const meta = (field: 'author' | 'length') => covers ? 'library-item-meta t-meta' : `spine-${field} t-meta`;
  const clear = () => { setQuery(''); setShelf('all'); };
  const showAll = (text: string) => <button type="button" className="library-clear" onClick={clear}>{text}</button>;

  return (
    <div className="library">
      <div className="library-controls">
        <label className="library-search">
          <span className="t-label">Search</span>
          <input type="search" value={query} onChange={e => setQuery(e.target.value)}
            placeholder="Title, author, or subject" autoComplete="off" spellCheck={false} />
        </label>
        {choices('Subject', [{ id: 'all', title: 'All' }, ...shelves], shelf, setShelf)}
        <div className="library-row">
          <label className="library-filter library-sort">
            <span className="t-label">Order</span>
            <select value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
              {Object.entries(orders).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
          {choices('View', views, view, changeView)}
        </div>
      </div>

      <p className="library-count t-meta" aria-live="polite">
        {results.length !== books.length && `${results.length} of `}{books.length} editions
        {(term || shelf !== 'all') && <>{' · '}{showAll('Show all')}</>}
      </p>
      {!results.length ? (
        <div className="library-empty t-text">
          <p>Nothing on the shelf matches <em>{term || 'those filters'}</em>.</p>
          <p className="t-meta">Try an author’s surname, or {showAll('show every edition')}.</p>
        </div>
      ) : (
        <List className={covers ? 'library-grid' : 'spines'}>
          {results.map(({ slug, title, author, cover, coverAlt, yearLabel, length, series }) => (
            <li key={slug} style={{ ['--series' as string]: series ?? 'var(--ink-8)' }}>
              <a href={`/books/${slug}/`} className={covers ? 'cover-link library-item' : 'spine'}>
                {covers ? (
                  <span className="cover">
                    {cover
                      ? <img {...cover} alt={coverAlt || `Cover of ${title}`} loading="lazy" decoding="async"
                          sizes="(min-width: 1024px) 170px, (min-width: 640px) 22vw, 42vw" />
                      : <span className="library-board t-text"><span>{title}</span></span>}
                  </span>
                ) : <span className="spine-band" aria-hidden="true" />}
                <span className={covers ? 'library-item-title t-text' : 'spine-title t-text'}>{title}</span>
                <span className={meta('author')}>{author}{covers && yearLabel && `, ${yearLabel}`}</span>
                {!covers && <span className="spine-year t-meta">{yearLabel}</span>}
                <span className={meta('length')}>{length}</span>
                {!covers && <span className="spine-formats t-meta">EPUB</span>}
              </a>
            </li>
          ))}
        </List>
      )}
    </div>
  );
}
