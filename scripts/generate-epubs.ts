import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import type { Definition, Root, RootContent } from 'mdast';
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
    const bookDir = path.join(root, slug);
    const indexPath = path.join(bookDir, 'index.md');
    if (!(await stat(bookDir))?.isDirectory() || !await stat(indexPath)) continue;
    yield {
      slug, bookDir, indexPath,
      epubPath: path.join(downloads, `${slug}.epub`),
      txtPath: path.join(texts, `${slug}.txt`)
    };
  }
}

function visitNodes(node: Root | RootContent, visit: (node: RootContent) => void): void {
  if (node.type !== 'root') visit(node);
  if ('children' in node) for (const child of node.children) visitNodes(child, visit);
}

async function inlineImages(content: string, bookDir: string) {
  const markdown = remark().use(gfm);
  const tree = markdown.parse(content);
  const definitions = new Map<string, Definition>();
  visitNodes(tree, node => {
    if (node.type === 'definition' && !definitions.has(node.identifier)) definitions.set(node.identifier, node);
  });
  const urls = new Set<string>();
  visitNodes(tree, node => {
    if (node.type === 'image') urls.add(node.url);
    if (node.type === 'imageReference') {
      const definition = definitions.get(node.identifier);
      if (!definition) throw new Error(`Unresolved image reference: ${node.identifier}`);
      urls.add(definition.url);
    }
    // Raw HTML is stripped by remark-html; fail rather than silently lose an authored figure.
    if (node.type === 'html' && /<(?:img|svg)\b/i.test(node.value)) {
      throw new Error('Use Markdown image syntax for inline book figures');
    }
  });
  const root = await fs.realpath(bookDir);
  const images: EpubImage[] = [];
  const references = new Map<string, string>();
  for (const url of urls) {
    const decoded = decodeURIComponent(url);
    const parts = decoded.split('/');
    if (!decoded || /[\\?#\x00-\x1f]/.test(decoded) || decoded.startsWith('/') ||
      /^[a-z][a-z0-9+.-]*:/i.test(decoded) || parts.some(part => !part || part === '..')) {
      throw new Error(`Inline image must be a local path inside its book: ${url}`);
    }
    const file = await fs.realpath(path.resolve(bookDir, decoded));
    if (!file.startsWith(root + path.sep)) throw new Error(`Inline image escapes its book: ${url}`);
    const data = await fs.readFile(file);
    const mediaType = await detectInlineImage(data);
    const extension = mediaType === 'image/png' ? 'png' : mediaType === 'image/jpeg' ? 'jpg' : 'svg';
    const href = `images/figure-${String(images.length + 1).padStart(3, '0')}.${extension}`;
    images.push({ href, data, mediaType });
    references.set(url, `../${href}`);
  }
  const definitionMarkdown = markdown.stringify({ type: 'root', children: [...definitions.values()] });
  // Render each chapter with the same book-wide references and definitions.
  const renderer = markdown().use(() => (tree: Root) => {
    visitNodes(tree, node => {
      if (node.type !== 'image' && node.type !== 'imageReference') return;
      const source = node.type === 'image' ? node : definitions.get(node.identifier);
      const url = source && references.get(source.url);
      if (!url) throw new Error('Inline image was not resolved before EPUB generation');
      Object.assign(node, { type: 'image', title: source?.title, url });
    });
  }).use(html);
  const render = async (md: string) => String(await renderer.process(`${md}\n\n${definitionMarkdown}`));
  return { images, render };
}

function extractChapters(content: string, bookTitle: string) {
  const chapters: { title: string; data: string }[] = [];
  let title: string | undefined;
  let lines: string[] = [];
  function finish() {
    const data = lines.join('\n');
    // Preserve authored headings even when adjacent or at the end of the book.
    if (title !== undefined || data.trim()) chapters.push({ title: title ?? 'Introduction', data });
    lines = [];
  }

  for (const line of content.split('\n')) {
    // Level one only names an opening essay. Levels two and three always start chapters.
    const heading = /^#{2,3}\s+/.test(line) ||
      (title === undefined && /^#\s+/.test(line) && lines.every(part => !part.trim()));
    if (heading) {
      finish();
      title = line.replace(/^#{1,3}\s+/, '').trim();
    } else lines.push(line);
  }
  finish();
  return chapters.length ? chapters : [{ title: bookTitle, data: content }];
}

async function generate() {
  await fs.mkdir(downloads, { recursive: true });
  await fs.mkdir(texts, { recursive: true });
  const generatorInputs = await Promise.all([
    fs.readFile(import.meta.filename), fs.readFile(new URL('./epub-package.ts', import.meta.url))
  ]);

  for await (const { slug, bookDir, indexPath, epubPath, txtPath } of bookFiles()) {
    const raw = await fs.readFile(indexPath, 'utf8');
    const { data, content } = matter(raw);
    const coverPath = path.join(bookDir, 'cover.png');
    const cover = await stat(coverPath) ? detectCover(await fs.readFile(coverPath)) : undefined;
    const { images, render } = await inlineImages(content, bookDir);

    // Content hashes detect asset replacement/deletion even when mtimes are preserved.
    const fingerprint = createHash('sha256').update(raw);
    for (const input of generatorInputs) fingerprint.update(input);
    if (cover) fingerprint.update(cover.data);
    for (const image of images) fingerprint.update(image.href).update(image.mediaType).update(image.data);
    const inputHash = fingerprint.digest('hex');
    const cachePath = path.join(downloads, `${slug}.inputs.sha256`);
    const previousHash = await fs.readFile(cachePath, 'utf8').catch(() => null);
    if (previousHash === inputHash && await stat(epubPath) && await stat(txtPath)) continue;

    console.log(`Generating EPUB for: ${data.title || slug} (${slug}.epub)`);
    const chapters = await Promise.all(extractChapters(content, data.title || slug).map(
      async ({ title, data }) => ({ title, html: await render(data) })
    ));
    const epub = createEpub({
      title: data.title || 'Untitled Book',
      author: data.author || 'Unknown Author',
      publisher: 'Modernized Books',
      chapters,
      tocTitle: 'Table of Contents',
      cover,
      images,
      description: data.description,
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
