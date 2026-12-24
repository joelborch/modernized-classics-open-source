import { hash } from 'node:crypto';
import AdmZip from 'adm-zip';
import { parseStringPromise as parseXml } from 'xml2js';

export const EPUB_LICENSE_URL = 'https://creativecommons.org/licenses/by/4.0/';
export const EPUB_RIGHTS =
  'To the extent Modernized Classics holds copyright or related rights in this modern-English adaptation, those rights are licensed under CC BY 4.0. No rights are claimed in underlying public-domain source text or third-party material.';

export interface EpubChapter { title: string; html: string; includeInToc?: boolean }
export interface EpubCover { data: Buffer; mediaType: 'image/jpeg' | 'image/png' }
export interface EpubImage { href: string; data: Buffer; mediaType: EpubCover['mediaType'] | 'image/svg+xml' }
export interface EpubPackageOptions {
  title: string; author: string; chapters: EpubChapter[];
  cover?: EpubCover; images?: EpubImage[];
  description?: string; language?: string; publisher?: string; tocTitle?: string;
  publicationYear?: string; modifiedYear?: string;
}

const xml = (body: string) => `<?xml version="1.0" encoding="UTF-8"?>\n${body}\n`;
const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
const escapeXml = (value: string) => value.replace(/[&<>"']/g, char => entities[char]);
const voidTag = /<(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)\b[^>]*>/gi;
const normalizeXhtmlFragment = (html: string) =>
  html.replace(voidTag, tag => /\/\s*>$/.test(tag) ? tag : tag.slice(0, -1) + ' />');
const sha256 = (data: Buffer | string) => hash('sha256', data);

function publication(options: EpubPackageOptions) {
  // Keep the serialization order independent of the caller's property order.
  const { title, author, chapters, cover, images, description, language, publicationYear, modifiedYear, publisher, tocTitle } = options;
  const digest = sha256(JSON.stringify({
    title, author, chapters, coverHash: cover ? sha256(cover.data) : null,
    images: images?.map(({ href, mediaType, data }) => ({ href, mediaType, hash: sha256(data) })),
    description, language, publicationYear, modifiedYear, publisher, tocTitle
  }));
  // Assign spine paths before filtering the table of contents.
  const spine = chapters.map((chapter, i) => ({
    id: `chapter-${i + 1}`, href: `text/chapter-${String(i + 1).padStart(3, '0')}.xhtml`,
    title: escapeXml(chapter.title), html: chapter.html, includeInToc: chapter.includeInToc
  }));
  return {
    options, chapters: spine, toc: spine.filter(chapter => chapter.includeInToc !== false),
    identifier: `urn:sha256:${digest}`, language: escapeXml(language ?? 'en'),
    title: escapeXml(title), tocTitle: escapeXml(tocTitle ?? 'Table of Contents')
  };
}
type Publication = ReturnType<typeof publication>;

function xhtml(language: string, title: string, kind: 'cover' | 'chapter' | 'nav', body: string) {
  const attributes = kind === 'cover' ? ' class="cover-page" epub:type="cover"' : '';
  return xml(`<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${language}" xml:lang="${language}">
<head>
  <meta charset="UTF-8" />
  <title>${title}</title>
  <link rel="stylesheet" type="text/css" href="${kind === 'chapter' ? '../' : ''}style.css" />
</head>
<body${attributes}>\n${body}\n</body>
</html>`);
}

function navigationDocument({ toc, chapters, tocTitle, language, options }: Publication) {
  const tocItems = toc.map(({ href, title }) => `      <li><a href="${href}">${title}</a></li>`).join('\n');
  const coverLandmark = options.cover ? '      <li><a epub:type="cover" href="cover.xhtml">Cover</a></li>\n' : '';
  return xhtml(language, tocTitle, 'nav', `  <nav epub:type="toc" id="toc">
    <h1>${tocTitle}</h1>
    <ol>\n${tocItems}\n    </ol>
  </nav>
  <nav epub:type="landmarks" hidden="hidden">
    <ol>\n${coverLandmark}      <li><a epub:type="bodymatter" href="${chapters[0].href}">Start reading</a></li>
    </ol>
  </nav>`);
}

function ncxDocument({ toc, language, identifier, title }: Publication) {
  const navPoints = toc.map(({ href, title }, i) => `    <navPoint id="nav-${i + 1}" playOrder="${i + 1}">
      <navLabel><text>${title}</text></navLabel>
      <content src="${href}" />
    </navPoint>`).join('\n');
  return xml(`<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1" xml:lang="${language}">
  <head>
    <meta name="dtb:uid" content="${identifier}" />
    <meta name="dtb:depth" content="1" />
    <meta name="dtb:totalPageCount" content="0" />
    <meta name="dtb:maxPageNumber" content="0" />
  </head>
  <docTitle><text>${title}</text></docTitle>
  <navMap>\n${navPoints}\n  </navMap>
</ncx>`);
}

function packageDocument({ options, identifier, title, language, chapters }: Publication, manifest: string[]) {
  const coverSpine = options.cover ? '    <itemref idref="cover-page" linear="no" />\n' : '';
  const chapterSpine = chapters.map(({ id }) => `    <itemref idref="${id}" />`).join('\n');
  const optional = (key: string, value?: string) => value ? `    <dc:${key}>${escapeXml(value)}</dc:${key}>\n` : '';
  const extra = optional('description', options.description) + optional('date', options.publicationYear);
  const modified = escapeXml(options.modifiedYear ?? '2025');
  return xml(`<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id" xml:lang="${language}" prefix="dcterms: http://purl.org/dc/terms/">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="book-id">${identifier}</dc:identifier>
    <dc:title>${title}</dc:title>
    <dc:creator>${escapeXml(options.author)}</dc:creator>
    <dc:language>${language}</dc:language>
    <dc:publisher>${escapeXml(options.publisher ?? 'Modernized Books')}</dc:publisher>
${extra}    <meta property="dcterms:modified">${modified}-01-01T00:00:00Z</meta>
    <meta property="dcterms:rights">${escapeXml(EPUB_RIGHTS)}</meta>
    <dc:rights>${escapeXml(EPUB_RIGHTS)}</dc:rights>
    <link rel="dcterms:license" href="${EPUB_LICENSE_URL}" />
  </metadata>
  <manifest>\n${manifest.join('\n')}\n  </manifest>
  <spine toc="ncx">\n${coverSpine}${chapterSpine}\n  </spine>
</package>`);
}

const containerXml = xml(`<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml" />
  </rootfiles>
</container>`);

const stylesheet = `body { font-family: serif; line-height: 1.5; margin: 5%; }
h1 { break-before: page; font-size: 1.6em; }
nav ol { padding-left: 1.5em; }
img { max-width: 100%; height: auto; }
.cover-page { margin: 0; text-align: center; }
.cover-page img { height: auto; max-height: 100%; max-width: 100%; }
`;

export function detectCover(data: Buffer): EpubCover {
  if (data.toString('hex', 0, 8) === '89504e470d0a1a0a') return { data, mediaType: 'image/png' };
  if (data.toString('hex', 0, 3) === 'ffd8ff') return { data, mediaType: 'image/jpeg' };
  throw new Error('Unsupported cover image type; expected PNG or JPEG data');
}

/** Only self-contained SVGs are accepted; original bytes are never transformed. */
export async function detectInlineImage(data: Buffer): Promise<EpubImage['mediaType']> {
  try { return detectCover(data).mediaType; } catch { /* Check the remaining supported format. */ }
  const text = data.toString('utf8');
  if (!/<svg[\s>]/i.test(text) || /<!DOCTYPE|<!ENTITY|<\?(?!xml\s)/i.test(text)) {
    throw new Error('Unsupported inline image; expected PNG, JPEG, or self-contained SVG');
  }
  const document = await parseXml(text, { explicitChildren: false });
  if (document.svg?.$?.xmlns !== 'http://www.w3.org/2000/svg') throw new Error('Inline SVG requires its SVG namespace');
  const checkCss = (css: string) => {
    if (/\\|@import|@font-face/i.test(css) || [...css.matchAll(/url\s*\(([^)]*)\)/gi)].some(
      match => !/^['"]?#[^'"\s)]+['"]?$/.test(match[1].trim())
    )) throw new Error('External SVG resources are not supported');
  };
  const inspect = (node: unknown): void => {
    if (typeof node !== 'object' || node === null) return;
    for (const [name, value] of Object.entries(node)) {
      const localName = name.split(':').at(-1) ?? name;
      if (/^(?:script|foreignObject|animate|animateMotion|animateTransform|set)$/i.test(localName)) {
        throw new Error('Active SVG content is not supported');
      }
      if (name === '$') {
        for (const [attribute, content] of Object.entries(value as Record<string, string>)) {
          if (/^(?:.*:)?on/i.test(attribute) || attribute === 'xml:base' || /^(?:.*:)?href$/i.test(attribute) && !content.startsWith('#')) {
            throw new Error('Active or external SVG references are not supported');
          }
          checkCss(content);
        }
        continue;
      }
      if (localName.toLowerCase() === 'style') {
        for (const style of value as Array<string | { _: string }>) checkCss(typeof style === 'string' ? style : style._ ?? '');
      }
      inspect(value);
    }
  };
  inspect(document);
  return 'image/svg+xml';
}

export function createEpub(options: EpubPackageOptions): Buffer {
  if (options.chapters.length === 0) throw new Error('An EPUB requires at least one chapter');
  const book = publication(options), { cover } = options;
  const zip = new AdmZip(undefined, { noSort: true });
  zip.addFile('mimetype', Buffer.from('application/epub+zip')).header.method = 0;
  zip.addFile('META-INF/container.xml', Buffer.from(containerXml));
  // Reserve the OPF position, then build its manifest as we add the files.
  const opf = zip.addFile('OEBPS/content.opf', Buffer.alloc(0));
  const manifest: string[] = [];
  function add(id: string, href: string, data: Buffer | string, mediaType = 'application/xhtml+xml', property = '') {
    const attrs = property ? ` properties="${property}"` : '';
    manifest.push(`    <item id="${id}" href="${escapeXml(href)}" media-type="${mediaType}"${attrs} />`);
    zip.addFile(`OEBPS/${href}`, typeof data === 'string' ? Buffer.from(data) : data);
  }
  add('nav', 'nav.xhtml', navigationDocument(book), 'application/xhtml+xml', 'nav');
  add('ncx', 'toc.ncx', ncxDocument(book), 'application/x-dtbncx+xml');
  add('style', 'style.css', stylesheet, 'text/css');
  if (cover) {
    const href = cover.mediaType === 'image/png' ? 'cover.png' : 'cover.jpg';
    add('cover-image', href, cover.data, cover.mediaType, 'cover-image');
    const image = `  <img src="${href}" alt="Cover for ${book.title}" />`;
    add('cover-page', 'cover.xhtml', xhtml(book.language, 'Cover', 'cover', image));
  }
  for (const [i, { href, data, mediaType }] of (options.images ?? []).entries()) {
    if (!/^images\/[a-zA-Z0-9_-]+\.(?:png|jpg|svg)$/.test(href) || zip.getEntry(`OEBPS/${href}`)) {
      throw new Error('Unsafe or duplicate EPUB image path');
    }
    add(`image-${i + 1}`, href, data, mediaType);
  }
  for (const { id, href, title, html } of book.chapters) {
    add(id, href, xhtml(book.language, title, 'chapter', `  <section epub:type="chapter">
    <h1>${title}</h1>
${normalizeXhtmlFragment(html)}
  </section>`));
  }
  opf.setData(Buffer.from(packageDocument(book, manifest)));
  for (const entry of zip.getEntries()) entry.header.time = new Date(2000, 0, 1);
  return zip.toBuffer();
}
