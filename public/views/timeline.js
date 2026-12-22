// Zeitleiste für den Vergleich: wann im Kampf welcher Zauber gedrückt wurde, pro Spieler und Fähigkeit.
import { esc, fmt, CLASS_COLORS } from '../lib.js';

const STATUS = {
  ok: { color: 'var(--ok)', label: 'passt zur Rotation' },
  abweichung: { color: 'var(--bad)', label: 'Abweichung' },
  unklar: { color: 'var(--unclear)', label: 'nicht prüfbar' },
  außerhalb: { color: 'var(--outside)', label: 'nicht in der Rotation' },
};
// Farben für den Modus „nach Fähigkeit“
const PALETTE = ['#6aa5ff', '#e0a040', '#4caf7a', '#c77dff', '#e0605a', '#3fc7eb', '#f48cba', '#aad372', '#fff468', '#ff7c0a', '#8788ee', '#9bc25a'];

// Name ohne Rang-Zusatz (für die Kürzel im gemeinsamen Zeitstrahl)
const plain = (n) => String(n).replace(/\s*\((rank|rang)\s*\d+\)\s*$/i, '');

// Kürzel einer Fähigkeit für den gemeinsamen Zeitstrahl, z. B. „Heroic Strike“ → „HS“
const abbr = (n) => {
  const w = plain(n).split(/[\s-]+/).filter((x) => /^[A-Za-zÄÖÜäöü]/.test(x) && !/^(of|the|der|des|die|das)$/i.test(x));
  return w.length > 1 ? w.slice(0, 3).map((x) => x[0].toUpperCase()).join('') : (w[0] || n).slice(0, 3);
};

const KEY = 'comparity.timeline';
const DEFAULTS = { zoom: 8, group: 'player', color: 'status', onlyApl: false, labelW: 210, hidden: [] };
function loadOpts() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY)) }; } catch { return { ...DEFAULTS }; }
}

/**
 * @param {HTMLElement} el Container
 * @param {Array<{e, d}>} entries erfolgreich geladene Auswertungen (d = Spieler-Auswertung)
 */
export function renderTimeline(el, entries) {
  const opts = loadOpts();

  el.innerHTML = `
    <div class="row tl-controls">
      <span class="grow"></span>
      <label class="small">Gruppieren
        <select data-o="group"><option value="combined">ein Zeitstrahl pro Spieler</option><option value="player">nach Spieler</option><option value="ability">nach Fähigkeit</option></select></label>
      <label class="small">Farbe
        <select data-o="color"><option value="status">nach Bewertung</option><option value="ability">nach Fähigkeit</option></select></label>
      <label class="small"><input type="checkbox" data-o="onlyApl"> nur Rotationszauber</label>
      <label class="small">Zoom <input type="range" min="2" max="40" step="1" data-o="zoom" style="width:140px"></label>
    </div>
    <div class="tl-legend small muted"></div>
    <div class="tl-scroll panel"><div class="tl-inner"></div><div class="tl-cursor" hidden></div><div class="tl-tip" hidden></div></div>
    <p class="small muted">Jeder Strich ist ein Cast, kurze Striche sind Zauber ohne globale Abklingzeit, ✕ markiert einen Tod.
      Klick auf eine Zeile hebt sie hervor; die Namensspalte lässt sich am rechten Rand breiter ziehen.
      Verschieben: mit gedrückter Maustaste ziehen, Mausrad (senkrecht) oder Shift + Mausrad (seitlich).
      Fahre mit der Maus über einen Strich für Details; die senkrechte Linie zeigt dieselbe Kampfzeit bei allen Spielern.</p>`;

  const scroll = el.querySelector('.tl-scroll');
  const inner = el.querySelector('.tl-inner');
  const cursor = el.querySelector('.tl-cursor');
  const tip = el.querySelector('.tl-tip');

  for (const c of el.querySelectorAll('[data-o]')) {
    const k = c.dataset.o;
    if (c.type === 'checkbox') c.checked = opts[k]; else c.value = opts[k];
    c.addEventListener(c.type === 'range' ? 'input' : 'change', () => {
      // Beim Zoomen dieselbe Kampfzeit in der Mitte halten
      const midT = (scroll.scrollLeft + scroll.clientWidth / 2 - opts.labelW) / opts.zoom;
      opts[k] = c.type === 'checkbox' ? c.checked : c.type === 'range' ? Number(c.value) : c.value;
      localStorage.setItem(KEY, JSON.stringify(opts));
      draw();
      if (k === 'zoom') scroll.scrollLeft = Math.max(0, midT * opts.zoom + opts.labelW - scroll.clientWidth / 2);
    });
  }

  const marked = new Set();

  el.querySelector('.tl-legend').addEventListener('click', (ev) => {
    const chip = ev.target.closest('[data-ab]');
    const sel = ev.target.closest('[data-sel]');
    if (!chip && !sel) return;
    const hidden = new Set(opts.hidden);
    if (chip) {
      const a = chip.dataset.ab;
      if (hidden.has(a)) hidden.delete(a); else hidden.add(a);
    } else if (sel.dataset.sel === 'all') {
      hidden.clear();
    } else {
      el.querySelectorAll('.tl-legend [data-ab]').forEach((c) => hidden.add(c.dataset.ab));
    }
    opts.hidden = [...hidden];
    localStorage.setItem(KEY, JSON.stringify(opts));
    marked.clear(); // Zeilennummern ändern sich
    draw();
  });

  function draw() {
    const pxs = opts.zoom;
    const maxDur = Math.max(...entries.map(({ d }) => d.duration));
    const width = Math.ceil(maxDur * pxs) + 20;

    // Casts je Spieler und Fähigkeit (n = Index in d.decisions, für den Tooltip)
    const players = entries.map(({ e, d }, pi) => {
      const byAbility = new Map();
      d.decisions.forEach((c, n) => {
        if (opts.onlyApl && c.status === 'außerhalb') return;
        const name = c.cast; // eine Zeile pro Zauber und Rang
        if (!byAbility.has(name)) byAbility.set(name, []);
        byAbility.get(name).push(n);
      });
      return { pi, e, d, byAbility };
    });

    // Einheitliche Reihenfolge der Fähigkeiten: Rotationszauber zuerst, dann nach Häufigkeit
    const total = new Map();
    const inApl = new Set();
    for (const p of players) {
      for (const [name, list] of p.byAbility) {
        total.set(name, (total.get(name) || 0) + list.length);
        if (list.some((n) => p.d.decisions[n].status !== 'außerhalb')) inApl.add(name);
      }
    }
    const abilities = [...total.keys()].sort((a, b) => (inApl.has(b) - inApl.has(a)) || total.get(b) - total.get(a) || a.localeCompare(b));
    const abilityColor = new Map(abilities.map((a, i) => [a, PALETTE[i % PALETTE.length]]));

    // Abgewählte Fähigkeiten ausblenden (in jeder Ansicht; bei „nach Fähigkeit“ verschwinden ihre Zeilen)
    const hidden = new Set(opts.hidden);
    for (const p of players) for (const a of hidden) p.byAbility.delete(a);
    const shown = abilities.filter((a) => !hidden.has(a));

    const statusLegend = opts.color === 'status'
      ? `<div class="tl-legend-row">${Object.values(STATUS).map((s) => `<span class="tl-key"><i style="background:${s.color}"></i>${s.label}</span>`).join('')}
         ${opts.group === 'combined' ? '<span>· Tipp: Farbe „nach Fähigkeit“ oder Zoom ab der Mitte macht die Fähigkeiten im gemeinsamen Strahl unterscheidbar.</span>' : ''}</div>`
      : '';
    el.querySelector('.tl-legend').innerHTML = `${statusLegend}
      <div class="tl-legend-row">
        <span>Fähigkeiten (${shown.length}/${abilities.length}):</span>
        <button class="tiny ghost" data-sel="all">Alle auswählen</button><button class="tiny ghost" data-sel="none">Nichts auswählen</button>
        ${abilities.map((a) => `<button class="tl-chip${hidden.has(a) ? ' off' : ''}" data-ab="${esc(a)}" title="${hidden.has(a) ? 'einblenden' : 'ausblenden'}"><i style="background:${opts.color === 'ability' ? abilityColor.get(a) : 'var(--muted)'}"></i>${opts.group === 'combined' ? `<b>${esc(abbr(a))}</b> ` : ''}${esc(a)} <span class="muted">${total.get(a)}</span></button>`).join('')}
      </div>`;

    // Zeitachse und Raster
    const step = pxs >= 20 ? 5 : pxs >= 8 ? 15 : pxs >= 4 ? 30 : 60;
    let axis = '';
    let grid = '';
    for (let s = 0; s <= maxDur; s += step) {
      axis += `<span class="tl-tick${s === 0 ? ' first' : ''}" style="left:${s * pxs}px">${fmt.dur(s)}</span>`;
      grid += `<span class="tl-grid" style="left:${s * pxs}px"></span>`;
    }

    const colorOf = (c) => (opts.color === 'status' ? STATUS[c.status]?.color || 'var(--muted)' : abilityColor.get(c.cast));
    const marks = (p, list, withAbbr = false) => {
      const lastEnd = [-1e9, -1e9]; // rechter Rand des letzten Kürzels je Höhe
      return list.map((n) => {
      const c = p.d.decisions[n];
      let label = '';
      if (withAbbr) {
        const x = c.t * pxs;
        const text = abbr(c.cast);
        const half = text.length * 3.3 + 2;
        const lvl = [0, 1].find((l) => x - half > lastEnd[l] + 2);
        if (lvl != null) {
          lastEnd[lvl] = x + half;
          label = `<span class="tl-abbr l${lvl}" style="left:${x}px;color:${colorOf(c)}">${esc(text)}</span>`;
        }
      }
      return `${label}<span class="tl-m${c.offGcd ? ' off' : ''}" style="left:${c.t * pxs}px;background:${colorOf(c)}" data-p="${p.pi}" data-n="${n}"></span>`;
      }).join('');
    };
    const deaths = (p) => (p.d.deaths || []).map((x) => `<span class="tl-death" style="left:${x.t * pxs}px" title="Tod bei ${fmt.time(x.t)}${x.ability ? ' durch ' + esc(x.ability) : ''}">✕</span>`).join('');
    const endMark = (p) => `<span class="tl-end" style="left:${p.d.duration * pxs}px" title="Kampfende ${fmt.dur(p.d.duration)}"></span>`;
    const playerLabel = (p) => `<span style="color:${CLASS_COLORS[p.d.player?.className] || 'inherit'}">${esc(p.d.player?.name || p.e.name)}</span>`;
    const lane = (label, content, cls = '') => `<div class="tl-row ${cls}"><div class="tl-label">${label}</div><div class="tl-track" style="width:${width}px">${grid}${content}</div></div>`;

    let rows = lane('<span class="muted small">Kampfzeit</span><span class="col-resize" title="Breite ziehen"></span>', axis, 'tl-axis');
    if (opts.group === 'combined') {
      // Alle Fähigkeiten eines Spielers auf einem Strahl; ab mittlerem Zoom mit Kürzeln über den Strichen
      const withAbbr = pxs >= 14;
      for (const p of players) {
        const all = [...p.byAbility.values()].flat().sort((a, b) => p.d.decisions[a].t - p.d.decisions[b].t);
        rows += lane(`<span class="tl-name"><b>${playerLabel(p)}</b></span><span class="muted small">${all.length} Casts · ${fmt.num(p.d.dps)} DPS</span>`,
          marks(p, all, withAbbr) + deaths(p) + endMark(p), `tl-combined${withAbbr ? ' abbr' : ''}`);
      }
    } else if (opts.group === 'player') {
      for (const p of players) {
        rows += lane(`<b>${playerLabel(p)}</b> <span class="muted small">${fmt.num(p.d.dps)} DPS</span>`, deaths(p) + endMark(p), 'tl-head');
        for (const a of shown) {
          const list = p.byAbility.get(a);
          if (list) rows += lane(`<span class="tl-name" title="${esc(a)}">${esc(a)}</span><span class="muted small">${list.length}</span>`, marks(p, list) + endMark(p));
        }
      }
    } else {
      for (const a of shown) {
        rows += lane(`<b class="tl-name" title="${esc(a)}">${esc(a)}</b>`, '', 'tl-head');
        for (const p of players) {
          const list = p.byAbility.get(a) || [];
          rows += lane(`<span class="tl-name">${playerLabel(p)}</span><span class="muted small">${list.length}</span>`, marks(p, list) + deaths(p) + endMark(p));
        }
      }
    }
    inner.innerHTML = rows;
    inner.style.width = `${opts.labelW + width}px`;
    scroll.style.setProperty('--tl-label', `${opts.labelW}px`);
    // Hervorgehobene Zeilen nach dem Neuzeichnen wiederherstellen
    inner.querySelectorAll('.tl-row').forEach((r, i) => { r.dataset.i = i; if (marked.has(i)) r.classList.add('hl'); });
  }

  // Senkrechte Linie für die Kampfzeit und Tooltip pro Cast
  scroll.addEventListener('mousemove', (ev) => {
    const r = scroll.getBoundingClientRect();
    const x = ev.clientX - r.left + scroll.scrollLeft;
    const y = ev.clientY - r.top + scroll.scrollTop;
    if (x < opts.labelW + scroll.scrollLeft) { cursor.hidden = true; tip.hidden = true; return; }
    cursor.hidden = false;
    cursor.style.left = `${x}px`;
    cursor.style.height = `${inner.offsetHeight}px`;
    cursor.dataset.t = fmt.time((x - opts.labelW) / opts.zoom);

    const m = ev.target.closest('.tl-m');
    const c = m && entries[m.dataset.p]?.d.decisions[m.dataset.n];
    if (!c) { tip.hidden = true; return; }
    const st = STATUS[c.status];
    tip.innerHTML = `<b>${esc(c.cast)}</b> · ${fmt.time(c.t)}${c.offGcd ? ' · ohne GCD' : ''}
      <br><span style="color:${st?.color}">${esc(st?.label || c.status)}</span>
      ${c.status === 'abweichung' && c.expected ? `<br>erwartet: ${esc(c.expected)}` : ''}
      ${c.held?.length ? `<br>zurückgehalten: ${esc(c.held.join(', '))}` : ''}
      ${c.reason ? `<br><span class="muted">${esc(c.reason)}</span>` : ''}`;
    tip.hidden = false;
    tip.style.left = `${Math.min(x + 12, scroll.scrollLeft + scroll.clientWidth - 270)}px`;
    tip.style.top = `${y + 14}px`;
  });
  scroll.addEventListener('mouseleave', () => { cursor.hidden = true; tip.hidden = true; });

  // Verschieben per Ziehen mit gedrückter Maustaste (ein Klick ohne Bewegung markiert weiterhin die Zeile)
  let dragged = false;
  scroll.addEventListener('mousedown', (ev) => {
    if (ev.button !== 0 || ev.target.closest('.col-resize, .tl-label')) return;
    const x0 = ev.clientX; const y0 = ev.clientY;
    const l0 = scroll.scrollLeft; const t0 = scroll.scrollTop;
    dragged = false;
    const move = (e) => {
      if (!dragged && Math.abs(e.clientX - x0) + Math.abs(e.clientY - y0) < 5) return;
      dragged = true;
      scroll.classList.add('dragging');
      scroll.scrollLeft = l0 - (e.clientX - x0);
      scroll.scrollTop = t0 - (e.clientY - y0);
    };
    const up = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      scroll.classList.remove('dragging');
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  });
  // Shift + Mausrad verschiebt seitlich
  scroll.addEventListener('wheel', (ev) => {
    if (!ev.shiftKey || ev.deltaX) return;
    ev.preventDefault();
    scroll.scrollLeft += ev.deltaY;
  }, { passive: false });

  // Zeile per Klick hervorheben (zweiter Klick nimmt es zurück)
  inner.addEventListener('click', (ev) => {
    if (dragged) { dragged = false; return; }
    if (ev.target.closest('.col-resize')) return;
    const row = ev.target.closest('.tl-row');
    if (!row || row.classList.contains('tl-axis')) return;
    const i = Number(row.dataset.i);
    if (marked.has(i)) marked.delete(i); else marked.add(i);
    row.classList.toggle('hl', marked.has(i));
  });
  // Namensspalte per Ziehen verbreitern
  inner.addEventListener('mousedown', (ev) => {
    if (!ev.target.closest('.col-resize')) return;
    ev.preventDefault();
    const x0 = ev.clientX;
    const w0 = opts.labelW;
    const move = (e) => {
      opts.labelW = Math.max(110, Math.min(520, w0 + e.clientX - x0));
      scroll.style.setProperty('--tl-label', `${opts.labelW}px`);
      inner.style.width = `${opts.labelW + inner.querySelector('.tl-track').offsetWidth}px`;
    };
    const up = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      document.body.classList.remove('resizing');
      localStorage.setItem(KEY, JSON.stringify(opts));
    };
    document.body.classList.add('resizing');
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  });

  draw();
}
