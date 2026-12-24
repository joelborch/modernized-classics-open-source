// Detect model commentary, stitched repeats, and out-of-order chapters.
export interface BookTextProblem {
  kind: 'leftover' | 'duplicate' | 'numbering';
  line: number;
  detail: string;
}

export interface BookTextAllowance {
  kind: BookTextProblem['kind'];
  /** The offending line must start with this text (after trimming). */
  startsWith: string;
  /** Why this is acceptable. Required so every exception is explained. */
  reason: string;
}

const LEFTOVER_PATTERNS: RegExp[] = [
  /\b(I'm|I am) (only |just )?a language model\b/i,
  /\bas an AI\b/i,
  /\bI'm (unable|not able) to (help|assist)\b/i,
  /\bI can't (help|assist) (you )?with that\b/i,
  /\bI'm designed solely to process\b/i,
  /^The (rest of the )?provided (text|passage|excerpt|section|chunk)\b/i,
  /\b(project guidelines|Mission Objective)\b/,
  /\bno rewrite of this (footnote )?material\b/i,
  /^(Okay|Sure|Certainly),? (I'm|I am|I'll|here is|here's) (ready|the (rewritten|modernized|simplified))/i,
  /\bI'm ready to (simplify|rewrite|modernize)\b/i,
  /\b(this|the) (chunk|submission) (you|provided)\b/i,
  /^Here is the (continued|final|rest of the)? ?(simplified |modernized )?rewrite\b/i,
  /\bsimplified rewrite\b/i,
  /\boriginal prompt\b/i,
  /\bThe original text (implies|refers to|provides|does not)\b/i,
  /\b(which were in the original text but are summarized here|based on the author's (textual )?description)\b/i,
  /^(Okay|Alright),? let's continue\b/i,
];

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
};

const ROMAN: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };
function parseNumber(token: string): number | null {
  if (/^\d+$/.test(token)) return Number(token);
  const lower = token.toLowerCase();
  if (!/^[ivxlcdm]+$/.test(lower)) return NUMBER_WORDS[lower] ?? null;
  let total = 0;
  for (let i = 0; i < lower.length; i++) {
    const value = ROMAN[lower[i]];
    total += value < ROMAN[lower[i + 1]] ? -value : value;
  }
  return total;
}

// Keep original line numbers when skipping frontmatter and blanks.
function* bodyLines(markdown: string) {
  const lines = markdown.split(/\r?\n/);
  const start = lines[0].trim() === '---' ? lines.findIndex((l, i) => i > 0 && l.trim() === '---') + 1 : 0;
  for (let i = start; i < lines.length; i++) {
    const text = lines[i].trimStart();
    if (text) yield { text, line: i + 1 };
  }
}

const SEQUENCE_HEADING = /^(#{1,4})\s+\**(Book|Chapter|Lecture|Part|Essay)\s+([0-9]+|[A-Za-z]+)\b/i;

export function checkBookText(markdown: string, allowances: BookTextAllowance[] = []): BookTextProblem[] {
  const problems: BookTextProblem[] = [];
  const seen = new Map<string, number>();
  const lastNumber = new Map<string, { n: number; line: number }>();

  for (const { text, line } of bodyLines(markdown)) {
    const trimmed = text.trimEnd();
    function report(kind: BookTextProblem['kind'], detail: string) {
      if (!allowances.some(a => a.kind === kind && trimmed.startsWith(a.startsWith))) {
        problems.push({ kind, line, detail });
      }
    }
    if (LEFTOVER_PATTERNS.some(pattern => pattern.test(trimmed))) report('leftover', trimmed.slice(0, 120));
    const norm = trimmed.toLowerCase().replace(/[^a-z ]/g, '').replace(/ +/g, ' ').trim();
    if (norm.length >= 160) {
      const key = norm.slice(0, 120);
      const first = seen.get(key);
      if (first) report('duplicate', `repeats line ${first}: ${trimmed.slice(0, 100)}`);
      else seen.set(key, line);
    }

    const level = /^(#{1,6})\s/.exec(trimmed)?.[1].length;
    if (!level) continue;
    const heading = SEQUENCE_HEADING.exec(trimmed);
    const kind = heading?.[2].toLowerCase();
    // Every heading resets deeper levels. Parts also restart books, and both restart chapters.
    for (const series of lastNumber.keys()) {
      const [marks, previous] = series.split(' ');
      if (marks.length > level || (kind === 'part' && previous !== 'part')
        || (kind === 'book' && previous !== 'book' && previous !== 'part')) lastNumber.delete(series);
    }
    if (!heading) continue;
    const [, marks, label, token] = heading;
    const n = parseNumber(token);
    if (n === null) continue;
    const series = `${marks} ${kind}`;
    const prev = lastNumber.get(series);
    if (prev && n <= prev.n) report('numbering', `${label} ${token} follows ${label} ${prev.n} at line ${prev.line}`);
    lastNumber.set(series, { n, line });
  }
  return problems;
}

/** Older pipeline runs sometimes turned prose into bulleted outlines. */
export const MAX_BULLET_SHARE = 0.06;
export function bulletShare(markdown: string) {
  let bullets = 0;
  let blocks = 0;
  for (const { text } of bodyLines(markdown)) {
    if (/^(?:[#|>]|---)/.test(text)) continue;
    blocks++;
    if (/^[*+-]\s/.test(text)) bullets++;
  }
  return { bullets, blocks, share: blocks ? bullets / blocks : 0 };
}
