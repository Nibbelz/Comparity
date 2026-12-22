// Gemeinsame Helfer für die Oberfläche.

export async function api(path, opts) {
  const r = await fetch(path, opts);
  let j;
  try { j = await r.json(); } catch { j = { error: `Ungültige Antwort (HTTP ${r.status})` }; }
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const nf0 = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
export const fmt = {
  num: (n) => (n == null || Number.isNaN(n) ? '–' : nf0.format(n)),
  dec: (n) => (n == null || Number.isNaN(n) ? '–' : nf1.format(n)),
  pct: (x) => (x == null || Number.isNaN(x) ? '–' : nf0.format(x * 100) + ' %'),
  time: (s) => {
    if (s == null) return '–';
    const m = Math.floor(s / 60);
    const r = s - m * 60;
    return `${m}:${r < 10 ? '0' : ''}${r.toFixed(1)}`;
  },
  dur: (s) => {
    if (s == null) return '–';
    const m = Math.floor(s / 60);
    const r = Math.round(s - m * 60);
    return `${m}:${r < 10 ? '0' : ''}${r}`;
  },
  date: (ms) => (ms ? new Date(ms).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }) : '–'),
};

export const CLASS_COLORS = {
  Druid: '#FF7C0A', Hunter: '#AAD372', Mage: '#3FC7EB', Paladin: '#F48CBA', Priest: '#FFFFFF',
  Rogue: '#FFF468', Shaman: '#0070DD', Warlock: '#8788EE', Warrior: '#C69B6D',
};
export const CLASS_DE = {
  Druid: 'Druide', Hunter: 'Jäger', Mage: 'Magier', Paladin: 'Paladin', Priest: 'Priester',
  Rogue: 'Schurke', Shaman: 'Schamane', Warlock: 'Hexenmeister', Warrior: 'Krieger',
};

export function playerName(p) {
  const c = CLASS_COLORS[p.className] || 'var(--text)';
  return `<span style="color:${c}">${esc(p.name)}</span>`;
}

/** Farbe für einen Anteil 0..1 (rot → gelb → grün). */
export function scoreColor(x) {
  if (x == null) return 'var(--muted)';
  if (x >= 0.9) return 'var(--ok)';
  if (x >= 0.75) return '#9bc25a';
  if (x >= 0.6) return '#e0a040';
  return 'var(--bad)';
}

export function bar(x, color) {
  const w = x == null ? 0 : Math.max(0, Math.min(1, x)) * 100;
  return `<div class="barcell"><div class="bar"><span style="width:${w}%;background:${color || scoreColor(x)}"></span></div><span class="v">${fmt.pct(x)}</span></div>`;
}

export const loading = (text = 'Lade …') => `<div class="loading">${esc(text)}</div>`;
export const errorBox = (e) => `<div class="error">${esc(e.message || e)}</div>`;

// ------------------------------------------------------------- Vergleichsliste

const KEY = 'comparity.compare';
export const compareStore = {
  list() {
    try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; }
  },
  save(list) {
    localStorage.setItem(KEY, JSON.stringify(list));
    window.dispatchEvent(new Event('compare-changed'));
  },
  id: (e) => `${e.code}:${e.fight}:${e.playerId}`,
  has(e) { return this.list().some((x) => this.id(x) === this.id(e)); },
  add(e) {
    const list = this.list();
    if (!list.some((x) => this.id(x) === this.id(e))) list.push(e);
    this.save(list);
  },
  remove(e) { this.save(this.list().filter((x) => this.id(x) !== this.id(e))); },
  clear() { this.save([]); },
};

const RECENT = 'comparity.recent';
export const recentReports = {
  list() { try { return JSON.parse(localStorage.getItem(RECENT)) || []; } catch { return []; } },
  add(r) {
    const list = this.list().filter((x) => x.code !== r.code);
    list.unshift(r);
    localStorage.setItem(RECENT, JSON.stringify(list.slice(0, 12)));
  },
};

/** Sortierbare Tabelle: Klick auf <th data-sort="key"> sortiert rows neu. */
export function sortable(container, rows, render, initial, after) {
  let key = initial?.key;
  let dir = initial?.dir || -1;
  const draw = () => {
    const sorted = key ? [...rows].sort((a, b) => {
      const va = a[key]; const vb = b[key];
      if (va == null) return 1;
      if (vb == null) return -1;
      return (va > vb ? 1 : va < vb ? -1 : 0) * dir;
    }) : rows;
    container.innerHTML = render(sorted, key, dir);
    container.querySelectorAll('th[data-sort]').forEach((th) => th.addEventListener('click', () => {
      const k = th.dataset.sort;
      dir = key === k ? -dir : -1;
      key = k;
      draw();
    }));
    if (after) after(container);
  };
  draw();
}
