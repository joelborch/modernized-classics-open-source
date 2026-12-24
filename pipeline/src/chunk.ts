// Balance long chapters and prefer paragraph or sentence boundaries.
export function sliceText(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) return text.trim() ? [text.trim()] : [];
  const count = Math.ceil(text.length / maxChars);
  const limit = Math.min(maxChars, Math.ceil(text.length / count) + Math.floor(maxChars * 0.1));

  const slices: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    const head = rest.slice(0, limit);
    const gap = head.lastIndexOf('\n\n');
    let cut = gap >= 0 ? gap + 2 : limit;
    if (gap < limit / 2) {
      for (const match of head.matchAll(/[.!?]["')\]]?(?=\s)/g)) {
        const end = match.index + match[0].length;
        if (end >= limit / 2) cut = end;
      }
    }
    slices.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest.trim()) slices.push(rest.trim());
  return slices;
}

export interface Chapter {
  /** Stable index in reading order, 1-based. */
  index: number;
  id: string;
  title: string;
  text: string;
}

export interface Chunk {
  /** e.g. "ch03-p02" */
  id: string;
  chapterIndex: number;
  chapterTitle: string;
  part: number;
  partCount: number;
  text: string;
  prevContext: string;
  nextContext: string;
}

export function chunkChapters(
  chapters: Chapter[],
  opts: { chunkChars: number; prevChars: number; nextChars: number },
): Chunk[] {
  return chapters.flatMap(({ text, index, title }, ci) => {
    const slices = sliceText(text, opts.chunkChars);
    return slices.map((partText, pi) => ({
      id: `ch${String(index).padStart(2, '0')}-p${String(pi + 1).padStart(2, '0')}`,
      chapterIndex: index,
      chapterTitle: title,
      part: pi + 1,
      partCount: slices.length,
      text: partText,
      prevContext: (slices[pi - 1] ?? chapters[ci - 1]?.text ?? '').slice(-opts.prevChars),
      nextContext: (slices[pi + 1] ?? chapters[ci + 1]?.text ?? '').slice(0, opts.nextChars),
    }));
  });
}
