// Vergleich beliebiger Spieler aus beliebigen Berichten nebeneinander.
import { api, esc, fmt, loading, errorBox, compareStore, playerName, scoreColor } from '../lib.js';
import { renderTimeline } from './timeline.js';
import { renderCastList } from './castlist.js';

function detailUrl(e) {
  const qs = e.spec && e.rotation ? `?spec=${encodeURIComponent(e.spec)}&rotation=${encodeURIComponent(e.rotation)}` : '';
  return `/api/report/${e.code}/fight/${e.fight}/player/${e.playerId}${qs}`;
}

export async function renderCompare(view) {
  const list = compareStore.list();
  if (!list.length) {
    view.innerHTML = `<h1>Vergleich</h1><p class="empty">Noch niemand in der Vergleichsliste. Füge Spieler über „+ Vergleich“ in einer Kampfübersicht, bei den Top-Rankings oder über die <a href="#/spieler">Spielersuche</a> hinzu (dort holt „Besten Log zum Vergleich“ den besten Kill eines Spielers auf einem Boss).</p>`;
    return;
  }
  view.innerHTML = `<h1>Vergleich</h1>${loading(`Lade ${list.length} Auswertungen …`)}`;
  const results = await Promise.all(list.map((e) => api(detailUrl(e)).then((d) => ({ e, d })).catch((err) => ({ e, err }))));
  const ok = results.filter((r) => r.d);

  // Gemischte Spezialisierungen auf demselben Boss (z. B. Destruction gegen Affliction) markieren
  const specOf = (r) => (r.d?.player?.wclSpec || r.e.wclSpec) ? `${r.d?.player?.className || r.e.className || ''} ${r.d?.player?.wclSpec || r.e.wclSpec}`.trim() : r.d?.spec?.label || null;
  const mismatch = new Set();
  const warnings = [];
  for (const boss of new Set(results.map((r) => r.e.fightName))) {
    const group = results.filter((r) => r.e.fightName === boss && specOf(r));
    const bySpec = new Map();
    for (const r of group) bySpec.set(specOf(r), [...(bySpec.get(specOf(r)) || []), r]);
    if (bySpec.size < 2) continue;
    const main = [...bySpec].sort((a, b) => b[1].length - a[1].length)[0][0];
    for (const [sp, list] of bySpec) if (sp !== main) list.forEach((r) => mismatch.add(r));
    warnings.push(`${esc(boss || 'Kampf')}: ${[...bySpec].map(([sp, list]) => `${list.map((r) => esc(r.d?.player?.name || r.e.name)).join(', ')} (${esc(sp)})`).join(' · ')}`);
  }

  const cols = results.map((res) => {
    const { e, d, err } = res;
    const head = d ? playerName(d.player) : esc(e.name);
    const sub = `${esc(e.fightName || '')}${e.kill === false ? ' (Wipe)' : ''}<br><span class="muted small">${fmt.date(e.startTime)}</span>`;
    return `<th class="rz${mismatch.has(res) ? ' spec-mismatch' : ''}" ${mismatch.has(res) ? 'title="andere Spezialisierung als die übrigen Spieler auf diesem Boss"' : ''}>${head}<div class="small" style="font-weight:400">${sub}</div>
      <div class="row small" style="gap:6px;margin-top:4px">${d ? `<a href="#/r/${e.code}/${e.fight}/${e.playerId}">Details</a>` : ''}<button class="tiny ghost" data-rm="${esc(compareStore.id(e))}">entfernen</button></div>
      ${err ? `<div class="error small">${esc(err.message)}</div>` : ''}<span class="col-resize" title="Breite ziehen"></span></th>`;
  });

  // Zeilen: [Bezeichnung, Werte, Formatierung, höher ist besser?]
  const rows = [];
  const metric = (label, get, format, better = 1) => rows.push({ label, vals: results.map((r) => (r.d ? get(r.d) : null)), format, better });
  metric('Spec · Rotation', (d) => `${d.spec.label}${d.player?.wclSpec && !d.spec.label.includes('–') ? ` (${d.player.wclSpec})` : ''} · ${d.rotation}`, esc, 0);
  metric('DPS', (d) => d.dps, fmt.num);
  metric('Kampfdauer', (d) => d.duration, fmt.dur, 0);
  metric('Aktivzeit', (d) => d.activeTime, fmt.pct);
  metric('Rotationstreue', (d) => d.rotationScore, fmt.pct);
  metric('Abweichungen pro Minute', (d) => d.counts.abweichung / (d.duration / 60), fmt.dec, -1);
  metric('Nicht prüfbar (Anteil)', (d) => {
    const n = d.counts.ok + d.counts.abweichung + d.counts.unklar;
    return n ? d.counts.unklar / n : null;
  }, fmt.pct, 0);
  metric('Tode', (d) => d.deaths.length, (v) => String(v), -1);

  // Gleiche Zauber mit gleichem Rang stehen in einer Zeile; verschiedene Ränge eines Zaubers direkt untereinander
  const rankRe = /\s*\((?:rank|rang)\s*(\d+)\)\s*$/i;
  const union = (pick) => {
    const names = [];
    ok.forEach(({ d }) => pick(d).forEach((x) => { if (!names.includes(x.name)) names.push(x.name); }));
    const base = (n) => n.replace(rankRe, '');
    const rank = (n) => Number(n.match(rankRe)?.[1] || 0);
    const firstPos = new Map();
    names.forEach((n, i) => { if (!firstPos.has(base(n))) firstPos.set(base(n), i); });
    return names.sort((x, y) => firstPos.get(base(x)) - firstPos.get(base(y)) || rank(x) - rank(y));
  };
  const dotNames = union((d) => d.dotUptimes);
  const auraNames = union((d) => d.auraUptimes);
  const castNames = union((d) => d.casts.filter((c) => c.inRotation));
  const sections = [];
  if (dotNames.length) sections.push({ title: 'DoT-Laufzeit auf dem Hauptziel', names: dotNames, get: (d, n) => d.dotUptimes.find((x) => x.name === n)?.uptime ?? null, format: fmt.pct, better: 1 });
  if (auraNames.length) sections.push({ title: 'Buff-Laufzeit', names: auraNames, get: (d, n) => d.auraUptimes.find((x) => x.name === n)?.uptime ?? null, format: fmt.pct, better: 0 });
  if (castNames.length) sections.push({ title: 'Casts pro Minute (Rotationszauber)', names: castNames, get: (d, n) => d.casts.find((x) => x.name === n)?.cpm ?? null, format: fmt.dec, better: 0 });

  const cell = (vals, i, format, better) => {
    const v = vals[i];
    if (v == null) return '<td class="num muted">–</td>';
    const nums = vals.filter((x) => typeof x === 'number');
    const best = better && nums.length > 1 && typeof v === 'number' && v === (better > 0 ? Math.max(...nums) : Math.min(...nums));
    return `<td class="num ${best ? 'best' : ''}">${format(v)}</td>`;
  };
  const folded = loadFold();
  const tr = (label, vals, format, better, sec) => `<tr data-sec="${sec}" ${folded.has('sec:' + sec) ? 'hidden' : ''}><td>${esc(label)}</td>${vals.map((_, i) => cell(vals, i, format, better)).join('')}</tr>`;
  const secHead = (key, title, n) => `<tr class="sec-head${folded.has('sec:' + key) ? ' folded' : ''}" data-head="${key}"><td colspan="${results.length + 1}"><h3><span class="caret">▾</span> ${esc(title)} <span class="muted small">${n}</span></h3></td></tr>`;

  let body = secHead('main', 'Übersicht', rows.length) + rows.map((r) => tr(r.label, r.vals, r.format, r.better, 'main')).join('');
  sections.forEach((s, si) => {
    body += secHead(si, s.title, s.names.length);
    for (const n of s.names) body += tr(n, results.map((r) => (r.d ? s.get(r.d, n) : null)), s.format, s.better, si);
  });
  const fold = (key, title, inner) => `<section class="fold${folded.has(key) ? ' folded' : ''}" data-fold="${key}">
    <h2 class="fold-head"><span class="caret">▾</span> ${title}</h2><div class="fold-body">${inner}</div></section>`;

  view.innerHTML = `
    <div class="row"><h1 class="grow">Vergleich</h1><button id="foldall" class="ghost">Alles einklappen</button><button id="openall" class="ghost">Alles ausklappen</button><a class="button ghost" href="#/spieler">+ Spieler suchen</a><button id="clear" class="ghost">Liste leeren</button></div>
    <p class="muted">Grün = bester Wert in der Zeile. Klick auf eine Zeile hebt sie hervor, Spalten lassen sich am Rand der Kopfzeile breiter oder schmaler ziehen. Spieler verschiedener Specs lassen sich vergleichen, sinnvoll sind aber vor allem gleiche Specs auf demselben Boss.</p>
    ${warnings.length ? `<div class="banner"><b>Unterschiedliche Spezialisierungen auf demselben Boss</b> – Werte und Rotationen sind so nur bedingt vergleichbar:<br>${warnings.join('<br>')}</div>` : ''}
    ${fold('table', 'Werte', `<div class="panel" style="overflow-x:auto;padding:0"><table class="cmp-table"><thead><tr><th class="rz">Wert<span class="col-resize" title="Breite ziehen"></span></th>${cols.join('')}</tr></thead><tbody>${body}</tbody></table></div>`)}
    ${fold('timeline', 'Zeitleiste', '<div id="timeline"></div>')}
    ${fold('casts', 'Alle Casts', '<div id="castlist"></div>')}`;
  enableFolding(view, folded);
  enableTableTools(view.querySelector('.cmp-table'));
  if (ok.length) renderTimeline(view.querySelector('#timeline'), ok);
  if (ok.length) renderCastList(view.querySelector('#castlist'), ok);
  view.querySelector('#clear').addEventListener('click', () => { compareStore.clear(); renderCompare(view); });
  view.querySelectorAll('[data-rm]').forEach((b) => b.addEventListener('click', () => {
    const e = list.find((x) => compareStore.id(x) === b.dataset.rm);
    compareStore.remove(e);
    renderCompare(view);
  }));
  void scoreColor;
}

// Spaltenbreite per Ziehen ändern und Zeilen per Klick hervorheben
const WIDTHS = 'comparity.compareWidths';
function enableTableTools(table) {
  const ths = [...table.querySelectorAll('thead th')];
  const freeze = () => {
    if (table.classList.contains('fixed')) return;
    ths.forEach((th) => { th.style.width = `${th.offsetWidth}px`; });
    table.style.width = `${ths.reduce((n, th) => n + th.offsetWidth, 0)}px`;
    table.classList.add('fixed');
  };
  const applyWidths = (w) => {
    ths.forEach((th, i) => { th.style.width = `${w[i] ?? th.offsetWidth}px`; });
    table.style.width = `${ths.reduce((n, th) => n + parseFloat(th.style.width), 0)}px`;
    table.classList.add('fixed');
  };
  try {
    const saved = JSON.parse(localStorage.getItem(WIDTHS));
    if (saved?.length === ths.length) applyWidths(saved);
  } catch { /* nichts gespeichert */ }

  ths.forEach((th) => th.querySelector('.col-resize')?.addEventListener('mousedown', (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    freeze();
    const x0 = ev.clientX;
    const w0 = th.offsetWidth;
    const t0 = table.offsetWidth;
    const move = (e) => {
      const w = Math.max(70, w0 + e.clientX - x0);
      th.style.width = `${w}px`;
      table.style.width = `${t0 + w - w0}px`;
    };
    const up = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      document.body.classList.remove('resizing');
      localStorage.setItem(WIDTHS, JSON.stringify(ths.map((x) => x.offsetWidth)));
    };
    document.body.classList.add('resizing');
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  }));
  // Doppelklick auf einen Rand: Breiten zurücksetzen
  table.querySelectorAll('.col-resize').forEach((h) => h.addEventListener('dblclick', () => {
    localStorage.removeItem(WIDTHS);
    ths.forEach((th) => { th.style.width = ''; });
    table.style.width = '';
    table.classList.remove('fixed');
  }));

  table.querySelector('tbody').addEventListener('click', (ev) => {
    const tr = ev.target.closest('tr');
    if (!tr || tr.querySelector('h3') || ev.target.closest('a,button')) return;
    tr.classList.toggle('hl');
  });
}

// Einklappen: ganze Blöcke (Werte, Zeitleiste) und einzelne Abschnitte der Tabelle; Zustand bleibt gespeichert
const FOLD = 'comparity.compareFold';
function loadFold() {
  try { return new Set(JSON.parse(localStorage.getItem(FOLD)) || []); } catch { return new Set(); }
}
function enableFolding(view, folded) {
  const save = () => localStorage.setItem(FOLD, JSON.stringify([...folded]));
  const setBlock = (sec, closed) => {
    sec.classList.toggle('folded', closed);
    if (closed) folded.add(sec.dataset.fold); else folded.delete(sec.dataset.fold);
  };
  const setSection = (head, closed) => {
    const key = head.dataset.head;
    head.classList.toggle('folded', closed);
    view.querySelectorAll(`tr[data-sec="${key}"]`).forEach((r) => { r.hidden = closed; });
    if (closed) folded.add('sec:' + key); else folded.delete('sec:' + key);
  };
  view.querySelectorAll('.fold-head').forEach((h) => h.addEventListener('click', () => {
    const sec = h.closest('.fold');
    setBlock(sec, !sec.classList.contains('folded'));
    save();
  }));
  view.querySelectorAll('tr.sec-head').forEach((h) => h.addEventListener('click', (ev) => {
    ev.stopPropagation();
    setSection(h, !h.classList.contains('folded'));
    save();
  }));
  const all = (closed) => {
    view.querySelectorAll('.fold').forEach((x) => setBlock(x, closed));
    view.querySelectorAll('tr.sec-head').forEach((x) => setSection(x, closed));
    save();
  };
  view.querySelector('#foldall').addEventListener('click', () => all(true));
  view.querySelector('#openall').addEventListener('click', () => all(false));
}
