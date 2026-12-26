// Spielersuche: Charakter finden und pro Boss den besten Log zum Analysieren oder Vergleichen holen.
import { api, esc, fmt, loading, errorBox, compareStore, CLASS_DE, CLASS_COLORS } from '../lib.js';
import { resolveAndUse } from './rankings.js';

const REGIONS = ['EU', 'US', 'KR', 'TW', 'CN'];

/** Parse-Farbe wie bei Warcraft Logs (grau, grün, blau, lila, orange, gold). */
function parseColor(p) {
  if (p == null) return 'var(--muted)';
  if (p >= 99.5) return '#e5cc80';
  if (p >= 95) return '#ff8000';
  if (p >= 75) return '#a335ee';
  if (p >= 50) return '#0070ff';
  if (p >= 25) return '#1eff00';
  return '#9d9d9d';
}

const charLine = (c) => `<span style="color:${CLASS_COLORS[c.className] || 'inherit'}">${esc(c.name)}</span>
  <span class="muted small">${esc(CLASS_DE[c.className] || c.className || '')} · ${esc(c.server || '?')} ${esc(c.region || '')}${c.guild ? ` · &lt;${esc(c.guild)}&gt;` : ''}</span>`;

// ------------------------------------------------------------------ Suche

export async function renderPlayerSearch(view, params) {
  const q = params.get('q') || '';
  const region = params.get('region') || '';
  view.innerHTML = `
    <h1>Spielersuche</h1>
    <p class="muted">Charakter suchen, dann pro Boss den besten Log analysieren oder zum Vergleich hinzufügen.
      Neue Spieler findet die Suche nur mit <b>vollständigem Namen</b> (Vor- und Nachname, z. B. „Cherry Flavor“).
      Bei bereits bekannten Spielern reicht ein Teil des Namens. Charakterlink und Charakter-ID gehen auch.</p>
    <form id="f" class="row">
      <input id="q" placeholder="Vor- und Nachname, Link oder ID" value="${esc(q)}" style="min-width:320px" required autofocus>
      <select id="region"><option value="">Alle Regionen</option>${REGIONS.map((r) => `<option ${r === region ? 'selected' : ''}>${r}</option>`).join('')}</select>
      <button class="primary">Suchen</button>
    </form>
    <div id="out"></div>
    <details id="more" class="panel" style="margin-top:24px"><summary>Spieler fehlt? So findet die Suche mehr Charaktere</summary>
      <p class="small muted">Warcraft Logs bietet über die API keine freie Namenssuche. Die App merkt sich deshalb alle Spieler aus
        Berichten und Ranglisten, die du hier öffnest, und aus Gilden, die du übernimmst. Diese findest du auch mit einem Teil des Namens.
        Alle anderen findet sie nur mit vollständigem Namen (dafür ist das Opt-in unter forever.warcraftlogs.com/profile nötig).</p>
      <form id="addrank" class="row"><select id="rankboss" required><option value="">Lade Bosse …</option></select>
        <button class="ghost">Spieler aus Ranglisten laden</button><span id="rankmsg" class="small muted"></span></form>
      <p class="small muted">Lädt bis zu 100 Spieler je Klasse, jeder weitere Klick die nächsten. Kostet etwa 10 der 250 Ranking-Punkte pro Stunde.</p>
      <form id="addrep" class="row"><input id="rep" placeholder="Berichtslink, um dessen Spieler aufzunehmen" style="min-width:420px">
        <button class="ghost">Spieler aufnehmen</button><span id="repmsg" class="small muted"></span></form>
      <p class="small muted" id="stats"></p>
    </details>`;

  view.querySelector('#f').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const p = new URLSearchParams({ q: view.querySelector('#q').value.trim() });
    if (view.querySelector('#region').value) p.set('region', view.querySelector('#region').value);
    if (params.get('boss')) p.set('boss', params.get('boss'));
    location.hash = '#/spieler?' + p;
  });
  view.querySelector('#addrep').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const msg = view.querySelector('#repmsg');
    msg.textContent = 'Lade …';
    try {
      const r = await api(`/api/characters/index-report?q=${encodeURIComponent(view.querySelector('#rep').value)}`, { method: 'POST' });
      msg.textContent = `${r.added} neue Spieler aufgenommen.`;
      showStats(r.stats);
    } catch (e) { msg.textContent = e.message; }
  });
  api('/api/zones').then((z) => {
    // Gleichnamige Zwillingszonen haben keine Ranglisten
    view.querySelector('#rankboss').innerHTML = z.featured.filter((x) => !/\(Zone \d+\)$/.test(x.name))
      .map((x) => `<optgroup label="${esc(x.name)}">${x.encounters.map((e) => `<option value="${e.id}">${esc(e.name)}</option>`).join('')}</optgroup>`).join('');
  }).catch((e) => { const m = view.querySelector('#rankmsg'); if (m) m.textContent = e.message; });
  view.querySelector('#addrank').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const msg = view.querySelector('#rankmsg');
    const btn = ev.target.querySelector('button');
    btn.disabled = true;
    msg.textContent = 'Lade …';
    try {
      const r = await api(`/api/characters/index-rankings?encounter=${encodeURIComponent(view.querySelector('#rankboss').value)}`, { method: 'POST' });
      msg.textContent = `Seite ${r.page}: ${fmt.num(r.loaded)} Spieler geladen, ${fmt.num(r.added)} davon neu.${r.more ? '' : ' Das war die letzte Seite.'}`;
      showStats(r.stats);
    } catch (e) { msg.textContent = e.message; }
    btn.disabled = false;
  });
  const showStats = (s) => { view.querySelector('#stats').textContent = `Bekannte Charaktere: ${fmt.num(s.characters)}`; };
  api('/api/characters/servers').then((d) => showStats(d.stats)).catch(() => {});

  if (!q) return;
  const out = view.querySelector('#out');
  out.innerHTML = loading('Suche …');
  try {
    const d = await api(`/api/characters/search?${new URLSearchParams({ q, ...(region ? { region } : {}) })}`);
    showStats(d.stats);
    const names = d.unresolved || [];
    const unresolved = names.length ? `<p class="small muted">Aus Berichten bekannt, aber ohne Charakterseite bei Warcraft Logs: ${names.slice(0, 10).map(esc).join(', ')}${names.length > 10 ? ` und ${names.length - 10} weitere` : ''}</p>` : '';
    if (!d.results.length) {
      const single = !/[\s\-_]/.test(q);
      out.innerHTML = `<p class="empty">Kein Charakter „${esc(q)}“ gefunden.
        ${single ? '<b>Bitte den vollständigen Namen eingeben</b> (Vor- und Nachname): Warcraft Logs findet neue Spieler nicht über einen Teil des Namens.'
    : 'Neue Spieler findet Warcraft Logs nur, wenn Vor- und Nachname genau stimmen, auch Sonderzeichen wie ø oder é.'}
        ${region ? 'Vielleicht spielt er in einer anderen Region: „Alle Regionen“ wählen.' : ''}
        Ein Charakterlink von Warcraft Logs (…/character/id/12345) geht auch. Unten kannst du Spieler aus Ranglisten oder Berichten aufnehmen.</p>${unresolved}`;
      view.querySelector('#more').open = true;
      return;
    }
    if (d.results.length === 1 && !d.warning && !d.more && !names.length) { location.replace(charHref(d.results[0].id, params.get('boss'))); return; }
    out.innerHTML = `${d.warning ? `<div class="banner">${esc(d.warning)}</div>` : ''}<h2>${d.results.length} Treffer</h2><div class="panel" style="padding:0"><table><tbody>
      ${d.results.map((c) => `<tr class="clickable" data-id="${c.id}"><td>${charLine(c)}</td><td class="num"><a href="${charHref(c.id, params.get('boss'))}">öffnen →</a></td></tr>`).join('')}
      </tbody></table></div>${d.more ? `<p class="small muted">${fmt.num(d.more)} weitere Treffer. Gib mehr vom Namen ein, um sie einzugrenzen.</p>` : ''}${unresolved}`;
    out.querySelectorAll('tr[data-id]').forEach((tr) => tr.addEventListener('click', () => { location.hash = charHref(tr.dataset.id, params.get('boss')); }));
  } catch (e) {
    out.innerHTML = errorBox(e);
  }
}

const charHref = (id, boss) => `#/spieler/${id}${boss ? `?boss=${boss}` : ''}`;

// ------------------------------------------------------------------ Charakter

/** Boss und Spezialisierung, die gerade verglichen werden (häufigste Einträge der Vergleichsliste). */
function compareContext() {
  const most = (key) => {
    const count = new Map();
    for (const e of compareStore.list()) if (e[key]) count.set(e[key], (count.get(e[key]) || 0) + 1);
    return [...count].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  };
  return { boss: most('fightName'), spec: most('wclSpec') };
}

const SPEC_DE = {
  Affliction: 'Gebrechen', Demonology: 'Dämonologie', Destruction: 'Zerstörung', Arcane: 'Arkan', Fire: 'Feuer', Frost: 'Frost',
  Arms: 'Waffen', Fury: 'Furor', Balance: 'Gleichgewicht', Feral: 'Wildheit', Elemental: 'Elementar', Enhancement: 'Verstärkung',
  Retribution: 'Vergeltung', Shadow: 'Schatten', Assassination: 'Meucheln', Combat: 'Kampf', Subtlety: 'Täuschung',
  BeastMastery: 'Tierherrschaft', Marksmanship: 'Treffsicherheit', Survival: 'Überleben',
};
const specName = (s) => (SPEC_DE[s] ? `${s} (${SPEC_DE[s]})` : s);

export async function renderCharacter(view, id, params, refresh = false) {
  view.innerHTML = loading('Lade beste Logs …');
  try {
    const d = await api(`/api/characters/${id}/best${refresh ? '?refresh=1' : ''}`);
    const c = d.character;
    const ctx = compareContext();
    const specs = d.specs || [];
    let spec = (specs.find((s) => s.spec === params.get('spec')) || specs.find((s) => s.spec === ctx.spec) || specs[0])?.spec || null;

    view.innerHTML = `
      <p class="small"><a href="#/spieler">← Spielersuche</a></p>
      <div class="row"><h1 class="grow">${charLine(c)}</h1>
        <a class="small" href="https://forever.warcraftlogs.com/character/id/${c.id}" target="_blank" rel="noopener">auf Warcraft Logs ↗</a>
        <button id="reload" class="ghost tiny" title="Rankings neu von Warcraft Logs holen">Neu laden</button>
        ${c.guild ? '<button id="guild" class="ghost tiny">Gilde in Suche übernehmen</button>' : ''}</div>
      ${d.stale ? `<div class="banner">${esc(d.stale)} Angezeigt wird der Stand vom ${fmt.date(d.fetchedAt)}.</div>` : ''}
      ${specs.length > 1 ? `<div class="row spec-tabs">${specs.map((s) => `<button class="${s.spec === spec ? 'primary' : 'ghost'}" data-spec="${esc(s.spec)}">${esc(specName(s.spec))} <span class="small">${s.logs} Logs</span></button>`).join('')}
        <span class="small muted">Beste Logs werden pro Spezialisierung getrennt, damit nur gleiche Specs verglichen werden.</span></div>` : ''}
      <div id="body"></div>`;

    view.querySelector('#reload').addEventListener('click', () => renderCharacter(view, id, params, true));
    view.querySelector('#guild')?.addEventListener('click', async (ev) => {
      ev.target.disabled = true;
      ev.target.textContent = 'Lade Gilde …';
      try {
        const r = await api(`/api/characters/${id}/guild`, { method: 'POST' });
        ev.target.textContent = `${r.added} Gildenmitglieder übernommen`;
      } catch (e) { ev.target.textContent = e.message; }
    });
    view.querySelectorAll('[data-spec]').forEach((b) => b.addEventListener('click', () => {
      spec = b.dataset.spec;
      view.querySelectorAll('[data-spec]').forEach((x) => { x.className = x.dataset.spec === spec ? 'primary' : 'ghost'; });
      history.replaceState(null, '', `#/spieler/${id}?spec=${encodeURIComponent(spec)}`);
      drawBody();
    }));

    function drawBody() {
      const body = view.querySelector('#body');
      if (!d.bosses.length) {
        body.innerHTML = '<p class="empty">Keine geloggten Kills mit Rankings in Hyjal Summit oder Barrow Deeps gefunden.</p>';
        return;
      }
      // Pro Boss der beste Log der gewählten Spezialisierung
      const rows = d.bosses.map((b) => {
        const best = spec ? b.bestBySpec?.[spec] || null : b.best;
        const ranks = b.ranks.filter((r) => !spec || (r.spec || 'Unbekannt') === spec);
        const other = Object.keys(b.bestBySpec || {}).filter((s) => s !== spec);
        return { ...b, best, ranks, other };
      });
      const usable = rows.filter((b) => b.best);
      const bossParam = params.get('boss');
      const preset = usable.find((b) => String(b.encounter.id) === bossParam) || usable.find((b) => b.encounter.name === ctx.boss) || usable[0];
      const zones = [...new Map(rows.map((b) => [b.zone.id, b.zone])).values()];
      const asRanking = (r) => ({ ...r, name: c.name, class: c.className });
      const byId = (eid) => rows.find((b) => String(b.encounter.id) === String(eid));

      body.innerHTML = `
        ${usable.length ? `<div class="panel row" style="align-items:center">
          <span>Boss zum Vergleichen:</span>
          <select id="boss">${zones.map((z) => `<optgroup label="${esc(z.name)}">${usable.filter((b) => b.zone.id === z.id).map((b) => `<option value="${b.encounter.id}" ${b === preset ? 'selected' : ''}>${esc(b.encounter.name)}</option>`).join('')}</optgroup>`).join('')}</select>
          <span id="bossinfo" class="grow small muted"></span>
          <button id="addbest" class="primary">Besten Log zum Vergleich</button>
          <button id="openbest" class="ghost">Besten Log analysieren</button>
        </div>` : `<p class="empty">Keine Logs als ${esc(spec)}.</p>`}
        ${ctx.spec && spec && ctx.spec !== spec ? `<div class="banner">In der Vergleichsliste stehen vor allem ${esc(specName(ctx.spec))}-Logs, hier ist ${esc(specName(spec))} gewählt.</div>` : ''}
        ${zones.map((z) => `
        <h2>${esc(z.name)}</h2>
        <div class="panel" style="padding:0"><table><thead><tr><th>Boss</th><th class="num">Kills</th><th class="num">Beste DPS</th><th class="num">Parse</th><th>Datum</th><th></th></tr></thead><tbody>
        ${rows.filter((b) => b.zone.id === z.id).map((b) => `
          <tr><td>${esc(b.encounter.name)}${b.other.length ? `<div class="small muted">auch als ${b.other.map(esc).join(', ')}</div>` : ''}</td>
            <td class="num">${b.ranks.length}</td>
            <td class="num">${b.best ? fmt.num(b.best.amount) : '–'}</td>
            <td class="num" style="color:${parseColor(b.best?.rankPercent)}">${b.best?.rankPercent != null ? Math.floor(b.best.rankPercent) : '–'}</td>
            <td class="small muted">${b.best ? fmt.date(b.best.startTime) : ''}</td>
            <td class="row" style="gap:4px;flex-wrap:nowrap">${b.best ? `<button class="tiny" data-open="${b.encounter.id}">Analysieren</button><button class="tiny ghost" data-add="${b.encounter.id}">+ Vergleich</button>` : ''}
              ${b.ranks.length > 1 ? `<button class="tiny ghost" data-all="${b.encounter.id}">alle ${b.ranks.length} Logs</button>` : ''}</td></tr>
          <tr class="sub" id="all-${b.encounter.id}" hidden><td colspan="6"></td></tr>`).join('')}
        </tbody></table></div>`).join('')}`;

      const sel = body.querySelector('#boss');
      if (sel) {
        const info = () => {
          const b = byId(sel.value);
          body.querySelector('#bossinfo').innerHTML = `bester Log als ${esc(spec || b.best.spec || '')}: <b>${fmt.num(b.best.amount)} DPS</b> am ${fmt.date(b.best.startTime)} · ${b.ranks.length} Kill${b.ranks.length === 1 ? '' : 's'}`;
          body.querySelector('#addbest').textContent = 'Besten Log zum Vergleich';
          body.querySelector('#addbest').disabled = false;
        };
        sel.addEventListener('change', info);
        info();
        body.querySelector('#addbest').addEventListener('click', (ev) => { const b = byId(sel.value); resolveAndUse(asRanking(b.best), b.encounter.name, 'add', ev.target); });
        body.querySelector('#openbest').addEventListener('click', (ev) => { const b = byId(sel.value); resolveAndUse(asRanking(b.best), b.encounter.name, 'open', ev.target); });
      }
      body.querySelectorAll('[data-open]').forEach((btn) => btn.addEventListener('click', () => { const b = byId(btn.dataset.open); resolveAndUse(asRanking(b.best), b.encounter.name, 'open', btn); }));
      body.querySelectorAll('[data-add]').forEach((btn) => btn.addEventListener('click', () => { const b = byId(btn.dataset.add); resolveAndUse(asRanking(b.best), b.encounter.name, 'add', btn); }));
      body.querySelectorAll('[data-all]').forEach((btn) => btn.addEventListener('click', () => {
        const b = byId(btn.dataset.all);
        const row = body.querySelector(`#all-${b.encounter.id}`);
        row.hidden = !row.hidden;
        if (row.hidden) return;
        row.firstElementChild.innerHTML = `<table><tbody>${b.ranks.map((r, i) => `<tr><td class="small">${fmt.date(r.startTime)}</td><td class="small">${esc(r.spec || '')}</td>
          <td class="num">${fmt.num(r.amount)} DPS</td><td class="num" style="color:${parseColor(r.rankPercent)}">${r.rankPercent != null ? Math.floor(r.rankPercent) : '–'}</td>
          <td class="num small">${fmt.dur((r.duration || 0) / 1000)}</td>
          <td class="row" style="gap:4px;flex-wrap:nowrap"><button class="tiny" data-ro="${i}">Analysieren</button><button class="tiny ghost" data-ra="${i}">+ Vergleich</button></td></tr>`).join('')}</tbody></table>`;
        row.querySelectorAll('[data-ro]').forEach((x) => x.addEventListener('click', () => resolveAndUse(asRanking(b.ranks[x.dataset.ro]), b.encounter.name, 'open', x)));
        row.querySelectorAll('[data-ra]').forEach((x) => x.addEventListener('click', () => resolveAndUse(asRanking(b.ranks[x.dataset.ra]), b.encounter.name, 'add', x)));
      }));
    }
    drawBody();
  } catch (e) {
    view.innerHTML = errorBox(e);
  }
}
