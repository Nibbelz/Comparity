// Top-Rankings eines Bosses (Warcraft Logs).
import { api, esc, fmt, loading, errorBox, compareStore, CLASS_DE, CLASS_COLORS } from '../lib.js';

let zonesCache = null;
let rotationsCache = null;
async function zones() { if (!zonesCache) zonesCache = await api('/api/zones'); return zonesCache; }
async function rotations() { if (!rotationsCache) rotationsCache = await api('/api/rotations'); return rotationsCache; }

function encounterOptions(z, selected) {
  const zonesList = z.featured.length ? z.featured : z.all;
  return zonesList.map((zone) => `<optgroup label="${esc(zone.name)}">${zone.encounters.map((e) => `<option value="${e.id}" ${String(e.id) === String(selected) ? 'selected' : ''}>${esc(e.name)}</option>`).join('')}</optgroup>`).join('');
}

/** Spieler im Kampf suchen und dann öffnen oder zum Vergleich hinzufügen. */
export async function resolveAndUse(r, encounterName, mode, btn) {
  btn.disabled = true;
  const old = btn.textContent;
  btn.textContent = '…';
  try {
    const { playerId } = await api(`/api/report/${r.report.code}/fight/${r.report.fightID}/find?name=${encodeURIComponent(r.name)}`);
    if (mode === 'open') { location.hash = `#/r/${r.report.code}/${r.report.fightID}/${playerId}`; return; }
    compareStore.add({ code: r.report.code, fight: r.report.fightID, playerId, name: r.name, className: r.class, fightName: encounterName, kill: true, startTime: r.startTime, wclSpec: r.spec || null });
    btn.textContent = '✓ im Vergleich';
  } catch (e) {
    btn.textContent = old;
    btn.disabled = false;
    alert(e.message);
  }
}

export async function renderRankings(view, params) {
  view.innerHTML = loading('Lade Raids …');
  try {
    const [z, rots] = await Promise.all([zones(), rotations()]);
    const classes = [...new Set(rots.specs.map((s) => s.wclClass))].sort();
    const enc = params.get('encounter') || (z.featured[0] || z.all[0])?.encounters[0]?.id;
    const cls = params.get('class') || classes[0];
    const specsOf = (c) => [...new Set(rots.specs.filter((s) => s.wclClass === c).flatMap((s) => s.wclSpecs))];
    const spec = params.get('spec') || '';
    view.innerHTML = `
      <h1>Top-Rankings</h1>
      <p class="muted">Die besten Parses eines Bosses von Warcraft Logs. Jeden Eintrag kannst du mit derselben Rotationsprüfung auswerten oder zum Vergleich hinzufügen.</p>
      <form id="f" class="row">
        <select id="enc">${encounterOptions(z, enc)}</select>
        <select id="cls">${classes.map((c) => `<option value="${c}" ${c === cls ? 'selected' : ''}>${esc(CLASS_DE[c] || c)}</option>`).join('')}</select>
        <select id="spec"></select>
        <button class="primary">Anzeigen</button>
      </form>
      <div id="out"></div>`;
    const fillSpecs = () => {
      const c = view.querySelector('#cls').value;
      view.querySelector('#spec').innerHTML = `<option value="">Alle Specs</option>${specsOf(c).map((s) => `<option ${s === spec ? 'selected' : ''}>${esc(s)}</option>`).join('')}`;
    };
    fillSpecs();
    view.querySelector('#cls').addEventListener('change', fillSpecs);
    view.querySelector('#f').addEventListener('submit', (ev) => {
      ev.preventDefault();
      const q = new URLSearchParams({ encounter: view.querySelector('#enc').value, class: view.querySelector('#cls').value, spec: view.querySelector('#spec').value });
      location.hash = '#/rankings?' + q;
    });
    if (!params.get('encounter')) return;

    const out = view.querySelector('#out');
    out.innerHTML = loading('Lade Rankings …');
    const page = Number(params.get('page') || 1);
    const d = await api(`/api/rankings?encounter=${enc}&class=${encodeURIComponent(cls)}&spec=${encodeURIComponent(spec)}&page=${page}`);
    if (!d.rankings.length) { out.innerHTML = '<p class="empty">Keine Rankings gefunden.</p>'; return; }
    out.innerHTML = `
      <h2>${esc(d.encounter?.name || '')} – ${esc(CLASS_DE[cls] || cls)} ${esc(spec)}</h2>
      <div class="panel" style="padding:0"><table><thead><tr><th class="num">#</th><th>Spieler</th><th>Spec</th><th>Server</th><th class="num">DPS</th><th class="num">Dauer</th><th>Datum</th><th></th></tr></thead><tbody>
      ${d.rankings.map((r, i) => `<tr><td class="num muted">${(page - 1) * 100 + i + 1}</td>
        <td style="color:${CLASS_COLORS[r.class] || 'inherit'}">${esc(r.name)}</td><td class="small">${esc(r.spec || '')}</td>
        <td class="small muted">${esc(r.server || '')} ${esc(r.region || '')}</td><td class="num">${fmt.num(r.amount)}</td>
        <td class="num">${fmt.dur((r.duration || 0) / 1000)}</td><td class="small muted">${fmt.date(r.startTime)}</td>
        <td class="row" style="gap:4px;flex-wrap:nowrap">${r.report ? `<button class="tiny" data-open="${i}">Analysieren</button><button class="tiny ghost" data-add="${i}">+ Vergleich</button>` : ''}</td></tr>`).join('')}
      </tbody></table></div>
      <div class="row" style="margin-top:12px">${page > 1 ? `<a href="#/rankings?${new URLSearchParams({ encounter: enc, class: cls, spec, page: page - 1 })}">← vorherige Seite</a>` : ''}<span class="grow"></span>${d.hasMorePages ? `<a href="#/rankings?${new URLSearchParams({ encounter: enc, class: cls, spec, page: page + 1 })}">nächste Seite →</a>` : ''}</div>`;
    out.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => resolveAndUse(d.rankings[b.dataset.open], d.encounter?.name, 'open', b)));
    out.querySelectorAll('[data-add]').forEach((b) => b.addEventListener('click', () => resolveAndUse(d.rankings[b.dataset.add], d.encounter?.name, 'add', b)));
  } catch (e) {
    view.innerHTML += errorBox(e);
  }
}
