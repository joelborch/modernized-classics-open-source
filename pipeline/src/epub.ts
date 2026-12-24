import path, { posix } from 'node:path';
import AdmZip from 'adm-zip';
import { parseStringPromise as parseXml } from 'xml2js';
import { parse as parseHtml, type HTMLElement } from 'node-html-parser';

interface ManifestItem { id: string; href: string; 'media-type'?: string; properties?: string }
export interface SpineItem extends Pick<ManifestItem, 'id' | 'href'> {
  title: string | null; text: string; inNav: boolean;
  ids: string[]; // All manifest ids merged from _split_ files.
}
export interface EpubBook { title: string; author: string; items: SpineItem[] }

/** Keep paragraph gaps, collapse all other whitespace. */
export const cleanText = (s: string) =>
  s.replace(/\r?\n[ \t]*\r?\n/g, '\n\n').replace(/[^\S\n]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();

function detectTitle(root: HTMLElement): string | null {
  const heading = root.querySelector('h1,h2,h3,h4,h5,h6');
  if (heading) return cleanText(heading.innerText) || null;
  const titles = ['.cn', '.ct'].map(selector => root.querySelector(selector)).filter(el => el != null);
  return titles.map(el => cleanText(el.innerText)).join(' ') || null;
}

function textOf(node: any): string {
  const first = Array.isArray(node) ? node[0] : node;
  const value = typeof first === 'string' ? first : first?._;
  return typeof value === 'string' ? value.trim() : '';
}

export async function readEpub(epubPath: string): Promise<EpubBook> {
  const zip = new AdmZip(epubPath);
  const container = await parseXml(zip.readAsText('META-INF/container.xml'));
  const opfPath: string = container.container.rootfiles[0].rootfile[0].$['full-path'];
  const { package: opf } = await parseXml(zip.readAsText(opfPath));
  const read = (href: string) => zip.readAsText(posix.join(posix.dirname(opfPath), href));
  const meta = opf.metadata?.[0] ?? {};
  const title = textOf(meta['dc:title']) || path.basename(epubPath, '.epub');
  const author = textOf(meta['dc:creator']) || 'Unknown';
  const manifest: ManifestItem[] = opf.manifest[0].item.map((item: { $: ManifestItem }) => item.$);

  // Prefer EPUB3 nav titles and keep the first link to each document.
  const navTitles = new Map<string, string>();
  function addTitle(link: string | undefined, label: string) {
    const href = link?.split('#')[0], text = cleanText(label);
    if (href && text && !navTitles.has(href)) navTitles.set(href, text);
  }
  const nav = manifest.find(m => m.properties?.includes('nav'));
  const ncx = manifest.find(m => m['media-type'] === 'application/x-dtbncx+xml');
  if (nav) {
    parseHtml(read(nav.href)).querySelectorAll('nav a').forEach(a => addTitle(a.getAttribute('href'), a.textContent ?? ''));
  } else if (ncx) {
    function walk(points: any[]) {
      for (const p of points) {
        addTitle(p.content?.[0]?.$?.src, p.navLabel?.[0]?.text?.[0] ?? '');
        if (p.navPoint) walk(p.navPoint);
      }
    }
    try { walk((await parseXml(read(ncx.href)))?.ncx?.navMap?.[0]?.navPoint ?? []); }
    catch { /* NCX is optional and may be malformed. */ }
  }

  const items: SpineItem[] = [];
  const remaining = new Map(manifest.map(m => [m.id, m]));
  for (const { $: { idref } } of opf.spine[0].itemref) {
    const item = remaining.get(idref);
    if (!item) continue;
    const group = splitGroup(item, manifest);
    let navTitle: string | undefined, heading: string | null = null;
    const texts: string[] = [];
    for (const part of group) {
      remaining.delete(part.id);
      navTitle ??= navTitles.get(part.href);
      let doc: HTMLElement;
      try { doc = parseHtml(read(part.href)); }
      catch { continue; }
      heading ??= detectTitle(doc);
      doc.querySelectorAll('script,style,head').forEach(el => el.remove());
      // Promote block boundaries to paragraph gaps before chunking.
      const body = doc.querySelector('body') ?? doc;
      const text = cleanText(body.structuredText.replace(/[ \t]*\n[ \t]*/g, '\n\n'));
      if (text) texts.push(text);
    }
    items.push({ id: item.id, href: item.href, title: navTitle ?? heading,
      text: texts.join('\n\n'), ids: group.map(g => g.id), inNav: Boolean(navTitle) });
  }
  return { title, author, items };
}

/** Match sibling files by directory, prefix and extension, then order numerically. */
function splitGroup(item: ManifestItem, manifest: ManifestItem[]) {
  const { name, ext } = posix.parse(item.href), dir = posix.dirname(item.href);
  const pattern = /^(.*)_split_(\d+)$/;
  const split = name.match(pattern);
  if (!split) return [item];
  return manifest.flatMap(part => {
    if (posix.dirname(part.href) !== dir) return [];
    const file = posix.parse(part.href);
    const match = file.name.match(pattern);
    return file.ext === ext && match?.[1] === split[1] ? [{ part, index: Number(match[2]) }] : [];
  }).sort((a, b) => a.index - b.index).map(s => s.part);
}

export function buildCatalogue(book: EpubBook, previewChars: number): string {
  const lines = [`Book: ${book.title}`, `Author: ${book.author}`, `Items: ${book.items.length}`, ''];
  book.items.forEach(({ id, href, title, text, ids }, i) => {
    lines.push(`--- Item ${i + 1} ---`, `ID: ${id}`, `Href: ${href}`);
    if (title) lines.push(`Title: ${title}`);
    lines.push(`Chars: ${text.length}${ids.length > 1 ? ` (merged from ${ids.length} split files)` : ''}`);
    lines.push(`Preview: ${text.slice(0, previewChars).replace(/\n+/g, ' ')}`, '');
  });
  return lines.join('\n');
}
