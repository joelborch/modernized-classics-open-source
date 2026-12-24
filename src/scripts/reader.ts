interface SavedPosition { y: number; id?: string; pct: number; at: number }

function loadPosition(slug: string): SavedPosition | undefined {
  try {
    const raw = localStorage.getItem(`mc-pos-${slug}`);
    // The previous site stored just the scroll offset.
    const saved: SavedPosition = raw ? JSON.parse(raw) : {
      y: parseInt(localStorage.getItem(`reading-position-${slug}`) ?? '', 10), pct: 0, at: Date.now(),
    };
    if (saved?.y >= 240) return saved;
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
  const text = byId('edition-text'), runningHead = byId('running-head'), rhPct = byId('rh-pct');
  const dialog = byId('contents-dialog') as HTMLDialogElement, links = dialog.querySelectorAll('.dialog-list a');

  // Each tick already carries all the chapter metadata, in reading order.
  const ticks = Array.from(byId('rail').querySelectorAll<HTMLElement>('.tick'));
  const headings = ticks.flatMap(({ dataset: { target, chapter, title } }) => {
    const el = byId(target!);
    if (!el) return [];
    el.dataset.chapter = chapter!;
    return [{ el, title, id: target }];
  });
  const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const first = text.querySelector('h2');
  if (first && !first.dataset.chapter && normalize(first.textContent) === normalize(title)) first.dataset.halfTitle = '';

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
    if (saved) {
      const pct = saved.pct > 0 ? saved.pct : percent(readLine(saved.y));
      ribbon.style.top = edgeRibbon.style.top = `${pct.toFixed(2)}%`;
      ribbon.hidden = edgeRibbon.hidden = false;
    }
    update();
  }

  let current = -1, lastPct = -1, saveTimer: number | undefined;
  function update() {
    const y = readLine(window.scrollY), pct = percent(y), rounded = Math.round(pct);
    if (rounded !== lastPct) {
      lastPct = rounded;
      rhPct.textContent = `${rounded}%`;
      const remaining = Math.round(Number(readingMinutes) * (1 - pct / 100));
      rhPct.title = remaining > 0 ? `${remaining} min left` : 'Finished';
      progress.style.transform = edgeProgress.style.transform = `scaleY(${(pct / 100).toFixed(4)})`;
    }
    // Start at the current chapter so a normal scroll checks only its boundaries.
    let idx = current;
    while (idx + 1 < offsets.length && offsets[idx + 1] <= y) idx++;
    while (idx >= 0 && offsets[idx] > y) idx--;
    if (idx !== current) {
      current = idx;
      byId('rh-chapter').textContent = headings[idx]?.title ?? '';
      ticks.forEach((tick, i) => {
        tick.classList.toggle('is-past', i < idx);
        for (const el of [tick, links[i]]) el.classList.toggle('is-current', i === idx);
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
  const root = document.documentElement, menu = byId('reader-menu'), menuButton = byId('menu-button');
  const focus = byId('focus-toggle') as HTMLInputElement;
  const settings = menu.querySelectorAll<HTMLButtonElement>('[data-size], [data-leading]');
  const remeasure = () => requestAnimationFrame(measure);
  function syncPressed() {
    const { readerSize, readerLeading } = root.dataset;
    settings.forEach(button => {
      const { size, leading } = button.dataset;
      button.setAttribute('aria-pressed', String(size === (readerSize || 'medium') || leading === (readerLeading || 'normal')));
    });
    focus.checked = root.dataset.focus === 'true';
  }
  settings.forEach(button => button.addEventListener('click', () => {
    const key = button.dataset.size ? 'size' : 'leading', value = button.dataset[key]!;
    root.setAttribute(`data-reader-${key}`, value);
    store(key, value);
    syncPressed();
    remeasure();
  }));
  document.addEventListener('mc:theme', remeasure);
  focus.addEventListener('change', () => {
    if (focus.checked) root.dataset.focus = 'true';
    else delete root.dataset.focus;
    store('focus', String(focus.checked));
    remeasure();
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
  for (const id of ['rh-title', 'contents-button']) byId(id).addEventListener('click', openContents);
  dialog.addEventListener('click', ({ target }) => {
    if (target === dialog || (target instanceof Element && target.closest('a, #contents-close'))) dialog.close();
  });

  let frame: number | undefined;
  window.addEventListener('scroll', () => {
    frame ??= requestAnimationFrame(() => { update(); frame = undefined; });
  }, { passive: true });
  window.addEventListener('resize', measure);
  if ('ResizeObserver' in window) new ResizeObserver(measure).observe(text);
  document.fonts?.ready.then(measure);
  measure();

  if (saved && !location.hash) {
    const start = byId('start-reading'), resume = byId('resume-reading');
    byId('resume-where').textContent = headings.find(h => h.id === saved.id)?.title ?? `${Math.round(saved.pct)}%`;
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
