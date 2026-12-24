import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import type { Definition, Image, ImageReference, Root, RootContent } from 'mdast';
import path from 'node:path';
import matter from 'gray-matter';
import { remark } from 'remark';
import html from 'remark-html';
import gfm from 'remark-gfm';
import { createEpub, detectCover, detectInlineImage, type EpubImage } from './epub-package.js';

const downloads = path.resolve('public/downloads');
const texts = path.resolve('build-txt');
const stat = (file: string) => fs.stat(file).catch(() => null);

export async function* bookFiles() {
  const root = path.resolve('src/content/books');
  for (const slug of await fs.readdir(root)) {
    const bookDir = path.join(root, slug), indexPath = path.join(bookDir, 'index.md');
    if (!(await stat(bookDir))?.isDirectory() || !await stat(indexPath)) continue;
    yield { slug, bookDir, indexPath,
      epubPath: path.join(downloads, `${slug}.epub`), txtPath: path.join(texts, `${slug}.txt`) };
  }
}

function visitNodes(node: Root | RootContent, visit: (node: RootContent) => void): void {
  if (node.type !== 'root') visit(node);
  if ('children' in node) for (const child of node.children) visitNodes(child, visit);
}

async function inlineImages(content: string, bookDir: string) {
  const markdown = remark().use(gfm);
  const definitions = new Map<string, Definition>();
  const figures: (Image | ImageReference)[] = [];
  visitNodes(markdown.parse(content), node => {
    if (node.type === 'definition' && !definitions.has(node.identifier)) definitions.set(node.identifier, node);
    if (node.type === 'image' || node.type === 'imageReference') figures.push(node);
    // Raw HTML is stripped by remark-html; fail rather than silently lose an authored figure.
    if (node.type === 'html' && /<(?:img|svg)\b/i.test(node.value)) {
      throw new Error('Use Markdown image syntax for inline book figures');
    }
  });
  function source(node: Image | ImageReference) {
    if (node.type === 'image') return node;
    const definition = definitions.get(node.identifier);
    if (!definition) throw new Error(`Unresolved image reference: ${node.identifier}`);
    return definition;
  }
  const root = await fs.realpath(bookDir);
  const images: EpubImage[] = [];
  const references = new Map<string, string>();
  for (const url of new Set(figures.map(node => source(node).url))) {
    const decoded = decodeURIComponent(url);
    if (/[\\?#\x00-\x1f]/.test(decoded) || /^[a-z][a-z0-9+.-]*:/i.test(decoded) ||
        decoded.split('/').some(part => !part || part === '..')) {
      throw new Error(`Inline image must be a local path inside its book: ${url}`);
    }
    const file = await fs.realpath(path.resolve(bookDir, decoded));
    if (!file.startsWith(root + path.sep)) throw new Error(`Inline image escapes its book: ${url}`);
    const data = await fs.readFile(file), mediaType = await detectInlineImage(data);
    const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/svg+xml': 'svg' }[mediaType];
    const href = `images/figure-${String(images.length + 1).padStart(3, '0')}.${extension}`;
    images.push({ href, data, mediaType });
    references.set(url, `../${href}`);
  }
  const definitionMarkdown = markdown.stringify({ type: 'root', children: [...definitions.values()] });
  // Render each chapter with the same book-wide references and definitions.
  const renderer = markdown().use(() => (tree: Root) => visitNodes(tree, node => {
    if (node.type !== 'image' && node.type !== 'imageReference') return;
    const image = source(node), url = references.get(image.url);
    if (!url) throw new Error('Inline image was not resolved before EPUB generation');
    Object.assign(node, { type: 'image', title: image.title, url });
  })).use(html);
  const render = async (md: string) => String(await renderer.process(`${md}\n\n${definitionMarkdown}`));
  return { images, render };
}

function extractChapters(content: string, bookTitle: string) {
  const lines = content.split('\n'), first = lines.findIndex(line => line.trim());
  // Only the opening essay may use a level-one heading.
  const starts = lines.flatMap((line, i) =>
    /^#{2,3}\s/.test(line) || (i === first && /^#\s/.test(line)) ? [i] : []);
  if (!starts.length) return [{ title: first < 0 ? bookTitle : 'Introduction', data: content }];
  // Every heading gets a chapter, including adjacent and trailing headings.
  const chapters = starts.map((start, i) => ({
    title: lines[start].replace(/^#{1,3}\s+/, '').trim(),
    data: lines.slice(start + 1, starts[i + 1]).join('\n')
  }));
  if (first < starts[0]) chapters.unshift({ title: 'Introduction', data: lines.slice(0, starts[0]).join('\n') });
  return chapters;
}

async function generate() {
  await Promise.all([downloads, texts].map(dir => fs.mkdir(dir, { recursive: true })));
  const generatorInputs = await Promise.all([import.meta.filename, new URL('./epub-package.ts', import.meta.url)]
    .map(file => fs.readFile(file)));

  for await (const { slug, bookDir, indexPath, epubPath, txtPath } of bookFiles()) {
    const raw = await fs.readFile(indexPath, 'utf8'), { data, content } = matter(raw);
    const coverPath = path.join(bookDir, 'cover.png');
    const cover = await stat(coverPath) ? detectCover(await fs.readFile(coverPath)) : undefined;
    const { images, render } = await inlineImages(content, bookDir);

    // Content hashes detect asset replacement/deletion even when mtimes are preserved.
    const fingerprint = createHash('sha256').update(raw);
    for (const input of generatorInputs) fingerprint.update(input);
    if (cover) fingerprint.update(cover.data);
    for (const image of images) fingerprint.update(image.href).update(image.mediaType).update(image.data);
    const inputHash = fingerprint.digest('hex'), cachePath = path.join(downloads, `${slug}.inputs.sha256`);
    const previousHash = await fs.readFile(cachePath, 'utf8').catch(() => null);
    if (previousHash === inputHash && await stat(epubPath) && await stat(txtPath)) continue;

    console.log(`Generating EPUB for: ${data.title || slug} (${slug}.epub)`);
    const chapters = await Promise.all(extractChapters(content, data.title || slug).map(
      async ({ title, data }) => ({ title, html: await render(data) })
    ));
    const epub = createEpub({
      title: data.title || 'Untitled Book', author: data.author || 'Unknown Author',
      publisher: 'Modernized Books', tocTitle: 'Table of Contents', description: data.description, chapters, cover, images,
      publicationYear: data.yearPublished ? String(data.yearPublished) : undefined,
      modifiedYear: data.yearModernized ? String(data.yearModernized) : undefined
    });

    await fs.writeFile(epubPath, epub);
    await fs.writeFile(txtPath, content);
    await fs.writeFile(cachePath, inputHash);
    console.log(`Generated: ${slug}.epub`);
  }
}

// Node 24.0–24.1 lack import.meta.main.
if (import.meta.main ?? import.meta.filename === process.argv[1]) await generate();
