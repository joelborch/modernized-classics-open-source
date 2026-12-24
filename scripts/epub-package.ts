import { createHash } from 'node:crypto';
import AdmZip from 'adm-zip';
import { parseStringPromise as parseXml } from 'xml2js';

export const EPUB_LICENSE_URL = 'https://creativecommons.org/licenses/by/4.0/';
export const EPUB_RIGHTS =
  'To the extent Modernized Classics holds copyright or related rights in this modern-English adaptation, those rights are licensed under CC BY 4.0. No rights are claimed in underlying public-domain source text or third-party material.';

export interface EpubChapter { title: string; html: string; includeInToc?: boolean }
export interface EpubCover { data: Buffer; mediaType: 'image/jpeg' | 'image/png' }
export interface EpubImage {
  href: string;
  data: Buffer;
  mediaType: EpubCover['mediaType'] | 'image/svg+xml';
}

export interface EpubPackageOptions {
  title: string;
  author: string;
  chapters: EpubChapter[];
  cover?: EpubCover;
  images?: EpubImage[];
  description?: string;
  language?: string;
  publicationYear?: string;
  modifiedYear?: string;
  publisher?: string;
  tocTitle?: string;
}

const ZIP_TIMESTAMP = new Date(2000, 0, 1, 0, 0, 0);
const XHTML_MEDIA_TYPE = 'application/xhtml+xml';

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function normalizeXhtmlFragment(html: string): string {
  return html.replace(
    /<(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)(\b[^>]*)>/gi,
    (tag, name: string, attributes: string) =>
      attributes.trimEnd().endsWith('/') ? tag : `<${name}${attributes} />`
  );
}

function addEntry(zip: AdmZip, name: string, data: Buffer | string, stored = false): void {
  const entry = zip.addFile(name, Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8'));
  entry.header.time = ZIP_TIMESTAMP;
  if (stored) entry.header.method = 0;
}

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');

function stableIdentifier(options: EpubPackageOptions): string {
  // Keep the serialization order independent of the caller's property order.
  const { title, author, chapters, cover, images, description, language,
    publicationYear, modifiedYear, publisher, tocTitle } = options;
  const digest = sha256(JSON.stringify({
    title, author, chapters, coverHash: cover ? sha256(cover.data) : null,
    images: images?.map(({ href, mediaType, data }) => ({ href, mediaType, hash: sha256(data) })),
    description, language, publicationYear, modifiedYear, publisher, tocTitle
  }));
  return `urn:sha256:${digest}`;
}

// Assign paths before filtering, so both navigation formats link to the same spine entries.
function publication(options: EpubPackageOptions) {
  const chapters = options.chapters.map(({ title, html, includeInToc }, i) => ({
    id: `chapter-${i + 1}`, href: `text/chapter-${String(i + 1).padStart(3, '0')}.xhtml`,
    title: escapeXml(title), html, includeInToc
  }));
  return {
    options, chapters, toc: chapters.filter(chapter => chapter.includeInToc !== false),
    identifier: stableIdentifier(options), language: escapeXml(options.language ?? 'en'),
    title: escapeXml(options.title), tocTitle: escapeXml(options.tocTitle ?? 'Table of Contents'),
    coverHref: options.cover?.mediaType === 'image/png' ? 'cover.png' : 'cover.jpg'
  };
}
type Publication = ReturnType<typeof publication>;

function xhtml(language: string, title: string, kind: 'cover' | 'chapter' | 'nav', body: string) {
  const attributes = kind === 'cover' ? ' class="cover-page" epub:type="cover"' : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${language}" xml:lang="${language}">
<head>
  <meta charset="UTF-8" />
  <title>${title}</title>
  <link rel="stylesheet" type="text/css" href="${kind === 'chapter' ? '../' : ''}style.css" />
</head>
<body${attributes}>
${body}
</body>
</html>
`;
}

function navigationDocument({ toc, chapters, tocTitle, language, options }: Publication) {
  const tocItems = toc.map(({ href, title }) => `      <li><a href="${href}">${title}</a></li>`).join('\n');
  const coverLandmark = options.cover ? '      <li><a epub:type="cover" href="cover.xhtml">Cover</a></li>\n' : '';
  return xhtml(language, tocTitle, 'nav', `  <nav epub:type="toc" id="toc">
    <h1>${tocTitle}</h1>
    <ol>
${tocItems}
    </ol>
  </nav>
  <nav epub:type="landmarks" hidden="hidden">
    <ol>
${coverLandmark}      <li><a epub:type="bodymatter" href="${chapters[0].href}">Start reading</a></li>
    </ol>
  </nav>`);
}

function ncxDocument({ toc, language, identifier, title }: Publication) {
  const navPoints = toc.map(({ href, title }, i) => `    <navPoint id="nav-${i + 1}" playOrder="${i + 1}">
      <navLabel><text>${title}</text></navLabel>
      <content src="${href}" />
    </navPoint>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1" xml:lang="${language}">
  <head>
    <meta name="dtb:uid" content="${identifier}" />
    <meta name="dtb:depth" content="1" />
    <meta name="dtb:totalPageCount" content="0" />
    <meta name="dtb:maxPageNumber" content="0" />
  </head>
  <docTitle><text>${title}</text></docTitle>
  <navMap>
${navPoints}
  </navMap>
</ncx>
`;
}

function packageDocument({ options, identifier, title, language, coverHref, chapters }: Publication) {
  const publisher = options.publisher ?? 'Modernized Books';
  const modifiedYear = options.modifiedYear ?? '2025';
  const coverManifest = options.cover
    ? `    <item id="cover-image" href="${coverHref}" media-type="${options.cover.mediaType}" properties="cover-image" />
    <item id="cover-page" href="cover.xhtml" media-type="${XHTML_MEDIA_TYPE}" />\n`
    : '';
  const imageManifest = (options.images ?? []).map((image, index) =>
    `    <item id="image-${index + 1}" href="${escapeXml(image.href)}" media-type="${image.mediaType}" />\n`
  ).join('');
  const chapterManifest = chapters.map(({ id, href }) =>
    `    <item id="${id}" href="${href}" media-type="${XHTML_MEDIA_TYPE}" />`
  ).join('\n');
  const coverSpine = options.cover ? '    <itemref idref="cover-page" linear="no" />\n' : '';
  const chapterSpine = chapters.map(({ id }) => `    <itemref idref="${id}" />`).join('\n');
  const optional = (key: string, value?: string) =>
    value ? `    <dc:${key}>${escapeXml(value)}</dc:${key}>\n` : '';
  const description = optional('description', options.description);
  const publicationYear = optional('date', options.publicationYear);

  return `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id" xml:lang="${language}" prefix="dcterms: http://purl.org/dc/terms/">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="book-id">${identifier}</dc:identifier>
    <dc:title>${title}</dc:title>
    <dc:creator>${escapeXml(options.author)}</dc:creator>
    <dc:language>${language}</dc:language>
    <dc:publisher>${escapeXml(publisher)}</dc:publisher>
${description}${publicationYear}    <meta property="dcterms:modified">${escapeXml(modifiedYear)}-01-01T00:00:00Z</meta>
    <meta property="dcterms:rights">${escapeXml(EPUB_RIGHTS)}</meta>
    <dc:rights>${escapeXml(EPUB_RIGHTS)}</dc:rights>
    <link rel="dcterms:license" href="${EPUB_LICENSE_URL}" />
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="${XHTML_MEDIA_TYPE}" properties="nav" />
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml" />
    <item id="style" href="style.css" media-type="text/css" />
${coverManifest}${imageManifest}${chapterManifest}
  </manifest>
  <spine toc="ncx">
${coverSpine}${chapterSpine}
  </spine>
</package>
`;
}

const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml" />
  </rootfiles>
</container>
`;

const stylesheet = `body { font-family: serif; line-height: 1.5; margin: 5%; }
h1 { break-before: page; font-size: 1.6em; }
nav ol { padding-left: 1.5em; }
img { max-width: 100%; height: auto; }
.cover-page { margin: 0; text-align: center; }
.cover-page img { height: auto; max-height: 100%; max-width: 100%; }
`;

export function detectCover(data: Buffer): EpubCover {
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { data, mediaType: 'image/png' };
  }
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return { data, mediaType: 'image/jpeg' };
  }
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
  if (!document.svg || document.svg.$?.xmlns !== 'http://www.w3.org/2000/svg') {
    throw new Error('Inline SVG requires its SVG namespace');
  }
  const checkCss = (css: string) => {
    if (/\\|@import|@font-face/i.test(css) || [...css.matchAll(/url\s*\(([^)]*)\)/gi)].some(
      match => !/^['"]?#[^'"\s)]+['"]?$/.test(match[1].trim())
    )) throw new Error('External SVG resources are not supported');
  };
  const inspect = (node: unknown): void => {
    if (typeof node !== 'object' || node === null) return;
    if (Array.isArray(node)) { node.forEach(inspect); return; }
    for (const [name, value] of Object.entries(node)) {
      if (/^(?:script|foreignObject|animate|animateMotion|animateTransform|set)$/i.test(name.split(':').at(-1) ?? name)) {
        throw new Error('Active SVG content is not supported');
      }
      if (name === '$') {
        for (const [attribute, content] of Object.entries(value as Record<string, string>)) {
          if (/^(?:.*:)?on/i.test(attribute) || attribute === 'xml:base' || /^(?:.*:)?href$/i.test(attribute) && !content.startsWith('#')) {
            throw new Error('Active or external SVG references are not supported');
          }
          checkCss(content);
        }
      } else if (name.split(':').at(-1)?.toLowerCase() === 'style') {
        for (const style of value as Array<string | { _: string }>) checkCss(typeof style === 'string' ? style : style._ ?? '');
        inspect(value);
      } else inspect(value);
    }
  };
  inspect(document);
  return 'image/svg+xml';
}

export function createEpub(options: EpubPackageOptions): Buffer {
  if (options.chapters.length === 0) throw new Error('An EPUB requires at least one chapter');

  const imagePaths = new Set<string>();
  for (const image of options.images ?? []) {
    if (!/^images\/[a-zA-Z0-9_-]+\.(?:png|jpg|svg)$/.test(image.href) || imagePaths.has(image.href)) {
      throw new Error('Unsafe or duplicate EPUB image path');
    }
    imagePaths.add(image.href);
  }
  const book = publication(options);
  const { language, coverHref, chapters } = book;
  const zip = new AdmZip(undefined, { noSort: true });
  addEntry(zip, 'mimetype', 'application/epub+zip', true);
  addEntry(zip, 'META-INF/container.xml', containerXml);
  addEntry(zip, 'OEBPS/content.opf', packageDocument(book));
  addEntry(zip, 'OEBPS/nav.xhtml', navigationDocument(book));
  addEntry(zip, 'OEBPS/toc.ncx', ncxDocument(book));
  addEntry(zip, 'OEBPS/style.css', stylesheet);

  if (options.cover) {
    addEntry(zip, `OEBPS/${coverHref}`, options.cover.data);
    const image = `  <img src="${coverHref}" alt="Cover for ${book.title}" />`;
    addEntry(zip, 'OEBPS/cover.xhtml', xhtml(language, 'Cover', 'cover', image));
  }
  for (const image of options.images ?? []) addEntry(zip, `OEBPS/${image.href}`, image.data);
  for (const { href, title, html } of chapters) {
    const body = `  <section epub:type="chapter">
    <h1>${title}</h1>
${normalizeXhtmlFragment(html)}
  </section>`;
    addEntry(zip, `OEBPS/${href}`, xhtml(language, title, 'chapter', body));
  }
  return zip.toBuffer();
}
