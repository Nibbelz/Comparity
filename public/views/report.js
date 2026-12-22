// Bericht → Kampf → Spieler.
import { api, esc, fmt, bar, loading, errorBox, playerName, compareStore, recentReports, sortable, scoreColor, CLASS_DE } from '../lib.js';
import { renderRotation, ensureNames } from './rotation-render.js';

let rotationsCache = null;
async function rotations() {
  if (!rotationsCache) rotationsCache = await api('/api/rotations');
  return rotationsCache;
}

// ------------------------------------------------------------------ Start

export async function renderStart(view) {
  view.innerHTML = `
    <h1>Bericht auswerten</h1>
    <p class="muted">Füge einen Link von forever.warcraftlogs.com ein. Ausgewertet werden alle Damage Dealer: Schaden, Aktivzeit, DoT- und Buff-Laufzeiten und der Abgleich jedes Casts mit der WoWSims-Rotation.</p>
    <form id="f" class="row">
      <input id="q" class="grow" placeholder="https://forever.warcraftlogs.com/reports/… oder Berichtscode" autofocus>
      <button class="primary">Laden</button>
    </form>
    <div id="msg"></div>
    <div class="row lib-head">
      <h2 class="grow" style="margin:0">Gespeicherte Berichte <span class="muted small" id="libcount"></span></h2>
      <input id="search" placeholder="Suchen: Titel, Gilde, Uploader, Boss, Datum …" style="min-width:300px">
    </div>
    <div id="lib"></div>
    <div id="guildbox"></div>`;

  const msg = view.querySelector('#msg');
  view.querySelector('#f').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    msg.innerHTML = '';
    const q = view.querySelector('#q').value.trim();
    if (!q) return;
    const m = q.match(/reports\/(?:a:)?([A-Za-z0-9]{16})/) || q.match(/^([A-Za-z0-9]{16})$/);
    const fight = q.match(/fight=(\d+)/);
    if (!m) { msg.innerHTML = errorBox('Das sieht nicht wie ein Warcraft-Logs-Link aus. Zum Suchen in den gespeicherten Berichten das Suchfeld unten nutzen.'); return; }
    location.hash = fight ? `#/r/${m[1]}/${fight[1]}` : `#/r/${m[1]}`;
  });

  const search = view.querySelector('#search');
  const lib = view.querySelector('#lib');
  const guildbox = view.querySelector('#guildbox');
  const row = (r, extra = '') => `<tr class="clickable" data-code="${esc(r.code)}">
      <td><b>${esc(r.title)}</b>${r.bosses?.length ? `<div class="small muted">${esc(r.bosses.slice(0, 6).join(', '))}${r.bosses.length > 6 ? ' …' : ''}</div>` : ''}</td>
      <td>${r.guild ? `&lt;${esc(r.guild)}&gt;` : ''}</td>
      <td class="muted">${r.owner ? esc(r.owner) : ''}</td>
      <td class="muted">${esc(r.zone || '')}</td>
      <td class="muted num">${fmt.date(r.startTime)}</td>
      ${extra}</tr>`;
  const head = (extra = '') => `<thead><tr><th>Bericht</th><th>Gilde</th><th>Uploader</th><th>Zone</th><th class="num">Datum</th>${extra}</tr></thead>`;

  async function drawLib() {
    const q = search.value.trim();
    const d = await api('/api/library?q=' + encodeURIComponent(q));
    view.querySelector('#libcount').textContent = q ? `${d.reports.length} von ${d.total}` : `${d.total}`;
    lib.innerHTML = d.reports.length
      ? `<div class="panel lib-scroll" style="padding:0"><table>${head('<th></th>')}<tbody>${d.reports.map((r) => row(r, `<td class="num"><button class="tiny ghost" data-rm="${esc(r.code)}" title="aus der Liste entfernen">✕</button></td>`)).join('')}</tbody></table></div>`
      : `<p class="empty">${q ? `Kein gespeicherter Bericht passt zu „${esc(q)}“.` : 'Noch keine Berichte gespeichert. Jeder Bericht, den du öffnest, landet hier mit Gilde und Uploader.'}</p>`;
    // Bei Warcraft Logs nach Berichten einer Gilde suchen
    guildbox.innerHTML = q.length >= 2 && !/^[A-Za-z0-9]{16}$/.test(q)
      ? `<div class="row" style="margin-top:10px"><button id="gsearch" class="ghost">Bei Warcraft Logs nach Berichten der Gilde „${esc(q)}“ suchen</button>
         <select id="gregion"><option value="">alle Regionen</option>${['EU', 'US', 'KR', 'TW', 'CN'].map((x) => `<option>${x}</option>`).join('')}</select></div><div id="gout"></div>`
      : '';
    guildbox.querySelector('#gsearch')?.addEventListener('click', () => guildSearch(q, guildbox.querySelector('#gregion').value));
  }

  async function guildSearch(name, region) {
    const out = guildbox.querySelector('#gout');
    out.innerHTML = loading('Suche Gilde …');
    try {
      const d = await api(`/api/library/guild?name=${encodeURIComponent(name)}${region ? '&region=' + region : ''}`);
      if (!d.guilds.length) { out.innerHTML = `<p class="empty">Keine Gilde „${esc(name)}“ auf den Forever-Servern gefunden. Der Name muss genau stimmen.</p>`; return; }
      out.innerHTML = d.guilds.map((g) => `<h3>&lt;${esc(g.name)}&gt; <span class="muted small">${esc(g.server || '')} ${esc(g.region || '')} · ${g.total} Berichte${g.total > g.reports.length ? `, die neuesten ${g.reports.length}` : ''}</span></h3>
        <div class="panel lib-scroll" style="padding:0"><table>${head('<th></th>')}<tbody>${g.reports.map((r) => row(r, `<td>${r.saved ? '<span class="tag ok">gespeichert</span>' : ''}</td>`)).join('')}</tbody></table></div>`).join('');
      out.querySelectorAll('tr[data-code]').forEach(bindOpen);
    } catch (e) { out.innerHTML = errorBox(e); }
  }

  const bindOpen = (tr) => tr.addEventListener('click', (ev) => {
    if (ev.target.closest('[data-rm]')) return;
    location.hash = `#/r/${tr.dataset.code}`;
  });
  lib.addEventListener('click', async (ev) => {
    const rm = ev.target.closest('[data-rm]');
    if (rm) { await api(`/api/library/${rm.dataset.rm}`, { method: 'DELETE' }); drawLib(); return; }
    const tr = ev.target.closest('tr[data-code]');
    if (tr) location.hash = `#/r/${tr.dataset.code}`;
  });
  let t = null;
  search.addEventListener('input', () => { clearTimeout(t); t = setTimeout(drawLib, 200); });

  await drawLib();
  migrateRecent(drawLib);
}

/** Früher nur im Browser gemerkte Berichte einmalig in die gespeicherte Liste übernehmen. */
async function migrateRecent(done) {
  const old = recentReports.list();
  if (!old.length) return;
  for (const r of old) { try { await api('/api/report?q=' + r.code); } catch { /* übersprungen */ } }
  localStorage.removeItem('comparity.recent');
  done();
}

// ------------------------------------------------------------------ Kämpfe

export async function renderReport(view, code, refresh = false) {
  view.innerHTML = loading('Lade Bericht …');
  try {
    const r = await api('/api/report?q=' + code + (refresh ? '&refresh=1' : ''));
    const groups = new Map();
    for (const f of r.fights) {
      if (!groups.has(f.name)) groups.set(f.name, []);
      groups.get(f.name).push(f);
    }
    let html = `<div class="row"><h1 class="grow">${esc(r.title)}</h1><button id="refresh" class="ghost tiny" title="Bericht neu von Warcraft Logs holen (z. B. bei einem Live-Log)">Neu laden</button></div><p class="muted">${esc(r.zone?.name || 'Unbekannte Zone')} · ${fmt.date(r.startTime)}${r.guild ? ' · &lt;' + esc(r.guild) + '&gt;' : ''}${r.owner ? ' · hochgeladen von ' + esc(r.owner) : ''}</p>`;
    if (!r.fights.length) html += '<p class="empty">Keine Bosskämpfe in diesem Bericht.</p>';
    for (const [name, fights] of groups) {
      html += `<h2>${esc(name)}</h2><div class="fights">`;
      fights.forEach((f, i) => {
        const res = f.kill ? '<span class="tag kill">Kill</span>' : `<span class="tag wipe">Wipe ${f.fightPercentage != null ? fmt.dec(f.fightPercentage) + ' %' : ''}</span>`;
        html += `<div class="fight" data-id="${f.id}"><div class="row"><span class="name grow">Versuch ${i + 1}</span>${res}</div>
          <div class="muted small">Dauer ${fmt.dur(f.duration)} · Kampf-ID ${f.id}${f.size ? ` · ${f.size} Spieler` : ''}</div></div>`;
      });
      html += '</div>';
    }
    view.innerHTML = html;
    view.querySelectorAll('.fight').forEach((el) => el.addEventListener('click', () => { location.hash = `#/r/${code}/${el.dataset.id}`; }));
    view.querySelector('#refresh').addEventListener('click', () => renderReport(view, code, true));
  } catch (e) {
    view.innerHTML = errorBox(e);
  }
}

// ------------------------------------------------------------------ Kampfübersicht

export async function renderFight(view, code, fightId) {
  view.innerHTML = loading('Lade Kampf und werte alle Damage Dealer aus … (beim ersten Mal kann das etwas dauern)');
  try {
    const d = await api(`/api/report/${code}/fight/${fightId}`);
    const specs = [...new Set(d.players.map((p) => p.spec.label))].sort();
    view.innerHTML = `
      <p class="small"><a href="#/r/${code}">← ${esc(d.report.title)}</a></p>
      <h1>${esc(d.fight.name)} ${d.fight.kill ? '<span class="tag kill">Kill</span>' : '<span class="tag wipe">Wipe</span>'}</h1>
      <p class="muted">Dauer ${fmt.dur(d.fight.duration)} · ${d.players.length} Damage Dealer ausgewertet${d.skipped.length ? ` · ${d.skipped.length} ohne passende Rotation` : ''}</p>
      <div class="row">
        <label class="muted">Spec</label>
        <select id="specf"><option value="">Alle</option>${specs.map((s) => `<option>${esc(s)}</option>`).join('')}</select>
        <span class="grow"></span>
        <button id="addall" class="ghost">Gefilterte zum Vergleich hinzufügen</button>
      </div>
      <div class="spacer"></div>
      <div id="tbl" class="panel" style="padding:0"></div>
      ${d.skipped.length ? `<p class="muted small">Ohne Rotation: ${d.skipped.map((s) => `${esc(s.name)} (${esc(CLASS_DE[s.className] || s.className)}${s.spec ? ' ' + esc(s.spec) : ''})`).join(', ')}</p>` : ''}
    `;
    const tbl = view.querySelector('#tbl');
    const rows = () => {
      const f = view.querySelector('#specf').value;
      return d.players.filter((p) => !f || p.spec.label === f).map((p) => ({
        ...p,
        name: p.player.name,
        firstDot: p.dotUptimes[0]?.uptime ?? null,
        firstDotName: p.dotUptimes[0]?.name ?? null,
        abw: p.counts.abweichung,
      }));
    };
    const draw = () => sortable(tbl, rows(), (list) => `
      <table><thead><tr>
        <th data-sort="name" class="sortable">Spieler</th><th>Spec · Rotation</th>
        <th data-sort="dps" class="sortable num">DPS</th>
        <th data-sort="activeTime" class="sortable">Aktivzeit</th>
        <th data-sort="rotationScore" class="sortable">Rotationstreue</th>
        <th data-sort="abw" class="sortable num">Abweich.</th>
        <th data-sort="firstDot" class="sortable">Haupt-DoT</th>
        <th class="num">Tode</th><th></th>
      </tr></thead><tbody>
      ${list.map((p) => `<tr class="clickable" data-pid="${p.player.id}">
        <td>${playerName(p.player)}</td>
        <td class="small">${esc(p.spec.label)}<br><span class="muted">${esc(p.rotation)}</span></td>
        <td class="num">${fmt.num(p.dps)}</td>
        <td>${bar(p.activeTime)}</td>
        <td>${bar(p.rotationScore)}</td>
        <td class="num" style="color:${p.abw ? 'var(--bad)' : 'var(--muted)'}">${p.abw}</td>
        <td>${p.firstDotName ? `<span class="small muted">${esc(p.firstDotName)}</span>${bar(p.firstDot)}` : '<span class="muted">–</span>'}</td>
        <td class="num">${p.deaths.length || ''}</td>
        <td><button class="tiny ghost" data-add="${p.player.id}" title="Zum Vergleich hinzufügen">+ Vergleich</button></td>
      </tr>`).join('')}
      </tbody></table>`, { key: 'dps', dir: -1 }, (c) => {
      c.querySelectorAll('tr[data-pid]').forEach((tr) => tr.addEventListener('click', (ev) => {
        if (ev.target.closest('button')) return;
        location.hash = `#/r/${code}/${fightId}/${tr.dataset.pid}`;
      }));
      c.querySelectorAll('button[data-add]').forEach((b) => {
        const p = d.players.find((x) => String(x.player.id) === b.dataset.add);
        const entry = compareEntry(code, d, p);
        if (compareStore.has(entry)) { b.textContent = '✓ im Vergleich'; b.disabled = true; }
        b.addEventListener('click', () => { compareStore.add(entry); b.textContent = '✓ im Vergleich'; b.disabled = true; });
      });
    });
    draw();
    view.querySelector('#specf').addEventListener('change', draw);
    view.querySelector('#addall').addEventListener('click', () => {
      rows().forEach((p) => compareStore.add(compareEntry(code, d, p)));
      draw();
    });
  } catch (e) {
    view.innerHTML = errorBox(e);
  }
}

export function compareEntry(code, d, p) {
  return {
    code, fight: d.fight.id, playerId: p.player.id, name: p.player.name, className: p.player.className,
    fightName: d.fight.name, kill: d.fight.kill, startTime: d.fight.startTime,
    spec: p.rotationChoice?.specKey, rotation: p.rotationChoice?.manual ? p.rotationChoice.rotation : null,
  };
}

// ------------------------------------------------------------------ Spielerdetail

function timelineSvg(p) {
  const W = 1000; const H = 64;
  const colors = { ok: 'var(--ok)', abweichung: 'var(--bad)', unklar: 'var(--unclear)', außerhalb: 'var(--outside)' };
  const y = { abweichung: 6, ok: 22, unklar: 38, außerhalb: 50 };
  const h = { abweichung: 14, ok: 14, unklar: 10, außerhalb: 8 };
  const marks = p.decisions.map((d) => {
    const x = (d.t / p.duration) * W;
    return `<rect x="${x.toFixed(1)}" y="${y[d.status]}" width="2.2" height="${h[d.status]}" fill="${colors[d.status]}"><title>${fmt.time(d.t)} ${esc(d.cast)}${d.expected && d.status !== 'ok' ? ' – erwartet: ' + esc(d.expected) : ''}</title></rect>`;
  }).join('');
  const ticks = [];
  for (let s = 0; s <= p.duration; s += 30) ticks.push(`<line x1="${(s / p.duration) * W}" x2="${(s / p.duration) * W}" y1="0" y2="${H}" stroke="#2a3040" stroke-width="1"/>`);
  return `<svg class="timeline" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${ticks.join('')}${marks}</svg>
    <div class="legend"><span><i style="background:var(--ok)"></i>wie Rotation</span><span><i style="background:var(--bad)"></i>Abweichung</span><span><i style="background:var(--unclear)"></i>nicht prüfbar</span><span><i style="background:var(--outside)"></i>außerhalb der Rotation</span><span class="grow"></span><span>Striche alle 30 s</span></div>`;
}

export async function renderPlayer(view, code, fightId, playerId, params) {
  view.innerHTML = loading('Werte Spieler aus …');
  try {
    const qs = params.get('spec') && params.get('rotation') ? `?spec=${encodeURIComponent(params.get('spec'))}&rotation=${encodeURIComponent(params.get('rotation'))}` : '';
    const [p, rots] = await Promise.all([api(`/api/report/${code}/fight/${fightId}/player/${playerId}${qs}`), rotations()]);
    const spec = rots.specs.find((s) => s.key === p.rotationChoice.specKey);
    const rot = spec?.rotations.find((r) => r.name === p.rotationChoice.rotation);
    const entry = compareEntry(code, p, p);
    const options = p.availableRotations.flatMap((s) => s.rotations.map((r) => {
      const sel = s.specKey === p.rotationChoice.specKey && r === p.rotationChoice.rotation;
      return `<option value="${esc(s.specKey)}|${esc(r)}" ${sel ? 'selected' : ''}>${esc(s.label)} – ${esc(r)}</option>`;
    })).join('');

    view.innerHTML = `
      <p class="small"><a href="#/r/${code}/${fightId}">← ${esc(p.fight.name)} (${esc(p.report.title)})</a></p>
      <div class="row"><h1 class="grow">${playerName(p.player)} <span class="muted" style="font-size:15px">${esc(p.player.server || '')}</span></h1>
        <button id="cmp" class="ghost">${compareStore.has(entry) ? '✓ im Vergleich' : '+ Vergleich'}</button></div>
      <div class="row small"><span class="muted">Geprüft gegen</span>
        <select id="rotsel">${options}</select>
        <span class="muted">${p.rotationChoice.manual ? '(manuell gewählt)' : '(automatisch nach benutzten Zaubern gewählt)'}</span></div>
      <div class="spacer"></div>
      <div class="cards">
        <div class="card"><div class="label">DPS</div><div class="value">${fmt.num(p.dps)}</div><div class="sub">${fmt.num(p.damage)} Schaden</div></div>
        <div class="card"><div class="label">Aktivzeit</div><div class="value" style="color:${scoreColor(p.activeTime)}">${fmt.pct(p.activeTime)}</div><div class="sub">${p.deaths.length ? `der ${fmt.dur(p.aliveTime)} am Leben` : 'Anteil des Kampfes'} mit Cast oder GCD</div></div>
        <div class="card"><div class="label">Rotationstreue</div><div class="value" style="color:${scoreColor(p.rotationScore)}">${fmt.pct(p.rotationScore)}</div><div class="sub">${p.counts.ok} richtig · ${p.counts.abweichung} abweichend</div></div>
        <div class="card"><div class="label">Nicht prüfbar</div><div class="value">${p.counts.unklar}</div><div class="sub">Log reicht nicht oder Rotation hätte gewartet</div></div>
        <div class="card"><div class="label">Kampfdauer</div><div class="value">${fmt.dur(p.duration)}</div><div class="sub">${p.deaths.length ? `gestorben bei ${p.deaths.map((x) => fmt.dur(x.t)).join(', ')}` : 'nicht gestorben'}</div></div>
      </div>
      <h2>Zeitleiste</h2>
      ${timelineSvg(p)}
      <div class="tabs" id="tabs">
        <button data-tab="abw" class="active">Abweichungen</button>
        <button data-tab="all">Alle Casts</button>
        <button data-tab="abil">Fähigkeiten</button>
        <button data-tab="up">Laufzeiten</button>
        <button data-tab="rot">Rotation</button>
        <button data-tab="hint">Hinweise</button>
      </div>
      <div id="tab"></div>`;

    view.querySelector('#rotsel').addEventListener('change', (ev) => {
      const [s, r] = ev.target.value.split('|');
      location.hash = `#/r/${code}/${fightId}/${playerId}?spec=${encodeURIComponent(s)}&rotation=${encodeURIComponent(r)}`;
    });
    view.querySelector('#cmp').addEventListener('click', (ev) => {
      if (p.rotationChoice.manual) entry.rotation = p.rotationChoice.rotation;
      compareStore.add(entry);
      ev.target.textContent = '✓ im Vergleich';
    });

    const tab = view.querySelector('#tab');
    const nameOfRow = (i) => (i == null ? '' : `Zeile ${i + 1}`);
    const decisionTable = (list) => (list.length ? `<table class="decisions"><thead><tr><th class="num">Zeit</th><th>Gewirkt</th><th>Laut Rotation</th><th>Status</th><th>Zeile</th></tr></thead><tbody>
      ${list.map((d) => `<tr><td class="num">${fmt.time(d.t)}</td><td>${esc(d.cast)}${d.rankNote ? ` <span class="tag">${esc(d.rankNote)}</span>` : ''}</td>
        <td>${d.status === 'ok' || d.status === 'außerhalb' ? '<span class="muted">–</span>' : d.expected ? esc(d.expected) : `<span class="muted small">${d.status === 'abweichung' ? esc(d.reason || 'Bedingung nicht erfüllt') : esc(d.reason || '?')}</span>`}</td>
        <td class="st-${d.status}">${{ ok: 'richtig', abweichung: 'Abweichung', unklar: 'nicht prüfbar', außerhalb: 'außerhalb' }[d.status]}${d.status === 'ok' && d.unsure ? ' <span class="muted small">(vermutlich)</span>' : ''}</td>
        <td class="muted small">${nameOfRow(d.row)}${d.offGcd ? ' · ohne GCD' : ''}${d.held?.length ? ` · ${esc(d.held.join(', '))} zurückgehalten` : ''}</td></tr>`).join('')}</tbody></table>` : '<p class="empty">Keine Einträge.</p>');

    const tabs = {
      abw: () => {
        const list = p.decisions.filter((d) => d.status === 'abweichung');
        const summary = new Map();
        for (const d of list) {
          const k = d.expected ? `${d.cast} statt ${d.expected}` : `${d.cast}: ${d.reason || 'Bedingung nicht erfüllt'}`;
          summary.set(k, (summary.get(k) || 0) + 1);
        }
        const top = [...summary.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
        const lost = (title, rows, note) => (rows?.length ? `<h3>${title}</h3><table><tbody>${rows.map((x) => `<tr><td>${esc(x.name)}</td><td class="num">${fmt.dur(x.seconds)}</td><td class="num muted small">${x.episodes}×</td></tr>`).join('')}</tbody></table><p class="muted small">${note}</p>` : '');
        return `${lost('Große Abklingzeiten zurückgehalten', p.heldCooldowns, 'Zeit, in der die Abklingzeit laut Rotation bereit war, aber nicht benutzt wurde. Das zählt nicht bei jedem Cast als Abweichung, sondern steht hier gesammelt.')}
          ${lost('Versäumte Zauber', p.missedSpells, 'Zauber, die laut Rotation fällig waren (z. B. DoT erneuern, Totem setzen): Zeit, bis sie nachgeholt wurden. Ein Versäumnis zählt nur einmal als Abweichung.')}
          ${top.length ? `<h3>Häufigste Abweichungen</h3><table><tbody>${top.map(([k, n]) => `<tr><td>${esc(k)}</td><td class="num">${n}×</td></tr>`).join('')}</tbody></table>` : ''}
          <h3>Alle Abweichungen</h3>${decisionTable(list)}`;
      },
      all: () => `<div class="row small"><label><input type="checkbox" id="showout"> auch Zauber außerhalb der Rotation zeigen</label></div>${decisionTable(p.decisions.filter((d) => d.status !== 'außerhalb'))}`,
      abil: () => `<table><thead><tr><th>Fähigkeit</th><th class="num">Casts</th><th class="num">pro Minute</th><th>In Rotation</th></tr></thead><tbody>
        ${p.casts.map((c) => `<tr><td>${esc(c.name)}</td><td class="num">${c.count}</td><td class="num">${fmt.dec(c.cpm)}</td><td>${c.inRotation ? '<span class="tag ok">ja</span>' : '<span class="tag">nein</span>'}</td></tr>`).join('')}
        </tbody></table>`,
      up: () => `<h3>DoTs auf dem Hauptziel</h3>${p.dotUptimes.length ? `<table><tbody>${p.dotUptimes.map((d) => `<tr><td>${esc(d.name)}</td><td style="width:50%">${bar(d.uptime)}</td></tr>`).join('')}</tbody></table>` : '<p class="empty">Die Rotation nutzt keine DoTs, oder es wurden keine gewirkt.</p>'}
        <h3>Buffs aus der Rotation</h3>${p.auraUptimes.length ? `<table><tbody>${p.auraUptimes.map((d) => `<tr><td>${esc(d.name)}</td><td class="num muted small">${d.applications}× erhalten</td><td style="width:50%">${bar(d.uptime, 'var(--accent)')}</td></tr>`).join('')}</tbody></table>` : '<p class="empty">Keine Buffs aus der Rotation im Log gefunden.</p>'}`,
      rot: () => (rot ? renderRotation(rot, { rowHits: p.rowHits }) : '<p class="empty">Rotation nicht gefunden.</p>'),
      hint: () => `
        <h3>Nie benutzte Zauber aus der Rotation</h3>
        ${p.neverUsed.length ? `<p>${p.neverUsed.map((n) => `<span class="tag bad">${esc(n)}</span>`).join(' ')}</p><p class="muted small">Entweder nicht geskillt bzw. nicht gelernt, oder im Kampf vergessen. Zeilen mit diesen Zaubern zählen als „nicht prüfbar“.</p>` : '<p class="muted">Alle Zauber der Rotation wurden benutzt.</p>'}
        <h3>Verbrauchsgüter</h3>
        ${p.consumables.length ? `<table><tbody>${p.consumables.map((c) => `<tr><td>${esc(c.name)}</td><td class="num">${c.count}×</td></tr>`).join('')}</tbody></table>` : '<p class="muted">Keine Tränke, Runen oder Ähnliches im Log.</p>'}
        <h3>So wird geprüft</h3>
        <p class="muted small">Für jeden Cast wird die Prioritätsliste der Rotation von oben durchgegangen, mit dem Zustand aus dem Log zu diesem Zeitpunkt: Mana, Buffs und Stapel, DoTs auf dem Ziel, Zielanzahl, Restzeit des Kampfes, Talente und Abklingzeiten aus den Spieldaten. Die erste Zeile, die zutrifft, ist die „richtige“ Wahl. Bedingungen, die im Log nicht sichtbar sind (z. B. Treffer-Cap, Abstand zum Ziel, Ausweichen des Gegners), werden nicht als Fehler gewertet: Steht davor eine solche Zeile, gilt der Cast als „nicht prüfbar“. Tränke, Runen und Gegenstände sind nicht Teil des GCD-Abgleichs.</p>
        <p class="muted small">Fähigkeiten ohne globale Abklingzeit (z. B. Heroischer Stoß, Spalten, Richturteil) werden getrennt geprüft: nur ob ihre eigene Bedingung zutraf. Große Abklingzeiten, die bereit waren, und Zauber, die schon einmal versäumt wurden, werden nicht bei jedem weiteren Cast erneut als Fehler gezählt. Sim-Einstellungen, die das Log nicht kennt, werden angenommen: kein Waffenwechsel, Nahkampfabstand, hinter dem Ziel, zugewiesener Fluch = der meistgewirkte Fluch.</p>`,
    };
    const show = (name) => {
      view.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
      tab.innerHTML = tabs[name]();
      if (name === 'rot' && rot) ensureNames(rot).then((changed) => { if (changed) tab.innerHTML = tabs.rot(); });
      const cb = tab.querySelector('#showout');
      if (cb) cb.addEventListener('change', () => {
        const list = cb.checked ? p.decisions : p.decisions.filter((d) => d.status !== 'außerhalb');
        cb.closest('.row').nextElementSibling.outerHTML = decisionTable(list);
      });
    };
    view.querySelectorAll('#tabs button').forEach((b) => b.addEventListener('click', () => show(b.dataset.tab)));
    show('abw');
  } catch (e) {
    view.innerHTML = errorBox(e);
  }
}
