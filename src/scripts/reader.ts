interface SavedPosition { y: number; id?: string; pct: number; at: number }

function loadPosition(slug: string): SavedPosition | undefined {
  try {
    const raw = localStorage.getItem(`mc-pos-${slug}`);
    if (raw) return JSON.parse(raw);
    // The previous site stored just the scroll offset.
    const legacy = localStorage.getItem(`reading-position-${slug}`);
    if (legacy) return { y: parseInt(legacy, 10), pct: 0, at: Date.now() };
  } catch { /* storage unavailable */ }
}

function store(key: string, value: string) {
  try { localStorage.setItem(`mc-${key}`, value); } catch { /* storage unavailable */ }
}

function init() {
  const byId = (id: string) => document.getElementById(id)!;
  const edition = byId('edition');
  if (!edition) return;
  const { slug = '', title = '', readingMinutes = '0' } = edition.dataset;
  const text = byId('edition-text');
  const runningHead = byId('running-head');
  const rhPct = byId('rh-pct');
  const dialog = byId('contents-dialog') as HTMLDialogElement;
  const links = dialog.querySelectorAll('.dialog-list a');

  // Each tick already carries all the chapter metadata, in reading order.
  const ticks = Array.from(byId('rail').querySelectorAll<HTMLElement>('.tick'));
  const headings = ticks.flatMap(({ dataset: { target, chapter, title } }) => {
    const el = document.getElementById(target!);
    if (!el) return [];
    el.dataset.chapter = chapter!;
    return [{ el, title, id: target }];
  });
  const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const first = text.querySelector('h2');
  if (first && !first.dataset.chapter && normalize(first.textContent || '') === normalize(title)) {
    first.setAttribute('data-half-title', '');
  }

  const edgePart = (part = '') => Object.assign(document.createElement('div'), { className: 'edge-rail' + part });
  const edge = edgePart(), edgeProgress = edgePart('-progress'), edgeRibbon = edgePart('-ribbon');
  edge.setAttribute('aria-hidden', 'true');
  edgeRibbon.hidden = true;
  edge.append(edgeProgress, edgeRibbon);
  edition.append(edge);
  const progress = byId('rail-progress'), ribbon = byId('rail-ribbon');
  const saved = loadPosition(slug);
  const readLine = (y: number) => y + runningHead.offsetHeight + Math.min(160, window.innerHeight * 0.25);
  const pageTop = (el: HTMLElement) => el.getBoundingClientRect().top + window.scrollY;
  let textTop: number, height: number, offsets: number[];
  const percent = (y: number) => Math.min(100, Math.max(0, ((y - textTop) / height) * 100));

  function measure() {
    textTop = pageTop(text);
    height = Math.max(1, text.offsetHeight);
    offsets = headings.map(({ el }) => pageTop(el));
    ticks.forEach((tick, i) => {
      const y = Math.min(99.5, Math.max(0.5, percent(offsets[i])));
      tick.style.setProperty('--y', `${y.toFixed(2)}%`);
    });
    if (saved && saved.y >= 240) {
      const pct = saved.pct > 0 ? saved.pct : percent(readLine(saved.y));
      ribbon.style.top = edgeRibbon.style.top = `${pct.toFixed(2)}%`;
      ribbon.hidden = edgeRibbon.hidden = false;
    }
    update();
  }

  function chapterAt(y: number) {
    let lo = 0, hi = offsets.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (offsets[mid] <= y) lo = mid + 1;
      else hi = mid;
    }
    return lo - 1;
  }

  let current = -1, lastPct = -1;
  let saveTimer: number | undefined;
  function update() {
    const y = readLine(window.scrollY);
    const pct = percent(y);
    const rounded = Math.round(pct);
    if (rounded !== lastPct) {
      lastPct = rounded;
      rhPct.textContent = `${rounded}%`;
      const remaining = Math.round(Number(readingMinutes) * (1 - pct / 100));
      rhPct.title = remaining > 0 ? `${remaining} min left` : 'Finished';
      progress.style.transform = edgeProgress.style.transform = `scaleY(${(pct / 100).toFixed(4)})`;
    }
    const idx = chapterAt(y);
    if (idx !== current) {
      current = idx;
      byId('rh-chapter').textContent = headings[idx]?.title ?? '';
      ticks.forEach((tick, i) => {
        tick.classList.toggle('is-past', i < idx);
        tick.classList.toggle('is-current', i === idx);
        links[i].classList.toggle('is-current', i === idx);
      });
    }
    saveTimer ??= window.setTimeout(() => {
      saveTimer = undefined;
      store(`pos-${slug}`, JSON.stringify({
        y: Math.round(window.scrollY), id: headings[idx]?.id,
        pct: Math.round(pct * 10) / 10, at: Date.now(),
      } satisfies SavedPosition));
    }, 1200);
  }

  // The header handles theme buttons in both menus.
  const root = document.documentElement;
  const menu = byId('reader-menu');
  const menuButton = byId('menu-button');
  const focus = byId('focus-toggle') as HTMLInputElement;
  const settings = ['size', 'leading'].flatMap(key =>
    Array.from(menu.querySelectorAll<HTMLElement>(`[data-${key}]`), button => ({
      button, key, value: button.dataset[key]!, attr: `data-reader-${key}`,
      fallback: key === 'size' ? 'medium' : 'normal',
    }))
  );
  function syncPressed() {
    for (const { button, value, attr, fallback } of settings) {
      button.setAttribute('aria-pressed', String(value === (root.getAttribute(attr) || fallback)));
    }
    focus.checked = root.dataset.focus === 'true';
  }
  for (const { button, key, value, attr } of settings) {
    button.addEventListener('click', () => {
      root.setAttribute(attr, value);
      store(key, value);
      syncPressed();
      requestAnimationFrame(measure);
    });
  }
  document.addEventListener('mc:theme', () => requestAnimationFrame(measure));
  focus.addEventListener('change', () => {
    if (focus.checked) root.dataset.focus = 'true';
    else delete root.dataset.focus;
    store('focus', String(focus.checked));
    requestAnimationFrame(measure);
  });

  function openMenu(open: boolean) {
    menu.hidden = !open;
    menuButton.setAttribute('aria-expanded', String(open));
    if (open) syncPressed();
  }
  menuButton.addEventListener('click', () => openMenu(menu.hidden));
  document.addEventListener('click', ({ target }) => {
    if (!menu.hidden && target instanceof Node && !menu.contains(target) && !menuButton.contains(target)) openMenu(false);
  });
  document.addEventListener('keydown', ({ key }) => { if (key === 'Escape' && !menu.hidden) openMenu(false); });
  syncPressed();

  function openContents() {
    dialog.showModal();
    dialog.querySelector('.dialog-list a.is-current')?.scrollIntoView({ block: 'center' });
  }
  byId('rh-title').addEventListener('click', openContents);
  byId('contents-button').addEventListener('click', openContents);
  dialog.addEventListener('click', ({ target }) => {
    if (target === dialog || (target instanceof Element && target.closest('a, #contents-close'))) dialog.close();
  });

  let ticking = false;
  window.addEventListener('scroll', () => {
    if (!ticking) requestAnimationFrame(() => { update(); ticking = false; });
    ticking = true;
  }, { passive: true });
  window.addEventListener('resize', measure);
  if ('ResizeObserver' in window) new ResizeObserver(measure).observe(text);
  document.fonts?.ready.then(measure);
  measure();

  if (saved && saved.y >= 240 && !location.hash) {
    const start = byId('start-reading');
    const resume = byId('resume-reading');
    const chapter = headings.find(h => h.id === saved.id);
    byId('resume-where').textContent = chapter?.title ?? `${Math.round(saved.pct)}%`;
    resume.hidden = false;
    start.classList.remove('action-primary');
    start.textContent = 'Start from the beginning';
    resume.addEventListener('click', event => {
      event.preventDefault();
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      window.scrollTo({ top: saved.y, behavior: reduced ? 'auto' : 'smooth' });
      if (reduced) return;
      ribbon.classList.remove('is-settling');
      void ribbon.offsetWidth;
      ribbon.classList.add('is-settling');
    });
  }
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
