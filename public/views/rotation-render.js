// Stellt eine Rotation lesbar dar: Zeilen mit Namen, Notizen (aus der Sim), Kommentaren und
// siml-Text (aus GitHub) und optional, wie oft eine Zeile im Kampf getroffen wurde.
import { actionToText, valueToText, idKey } from '../shared/apl-text.js';
import { api, esc, fmt } from '../lib.js';

const nameCache = {};

function collectKeys(node, out) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) { node.forEach((n) => collectKeys(n, out)); return out; }
  for (const [k, v] of Object.entries(node)) {
    if ((k === 'spellId' || k === 'auraId' || k === 'conjuredId') && v && typeof v === 'object') {
      const key = idKey(v);
      if (key) out.add(key);
    } else collectKeys(v, out);
  }
  return out;
}

/** Lädt fehlende Namen über den Server (Warcraft-Logs-Spieldaten) nach. */
export async function ensureNames(rot) {
  const keys = [...collectKeys(rot.apl, new Set())].filter((k) => !rot.names[k] && !(k in nameCache) && !k.startsWith('o:'));
  if (!keys.length) return false;
  try {
    const res = await api('/api/names?keys=' + encodeURIComponent(keys.join(',')));
    Object.assign(nameCache, res);
    return Object.values(res).some(Boolean);
  } catch {
    keys.forEach((k) => { nameCache[k] = null; });
    return false;
  }
}

export function nameResolver(rot, extra = {}) {
  return (id) => {
    const k = idKey(id);
    return extra[k] || rot.names[k] || nameCache[k] || null;
  };
}

function rowHtml(i, row, info, nameOf, hits, total) {
  const notes = row.notes ? `<div class="note">${esc(row.notes)}</div>` : '';
  const comments = info?.comments?.length ? `<div class="comment">${info.comments.map(esc).join('<br>')}</div>` : '';
  const siml = info?.siml ? `<div class="siml"><code>${esc(info.siml)}</code></div>` : '';
  const hitCell = hits == null ? '' : `${fmt.num(hits)}${total ? ` <span class="small">(${fmt.pct(hits / total)})</span>` : ''}`;
  return `<div class="apl-row"><div class="idx">${i}</div><div>${comments}${notes}<div>${esc(actionToText(row.action, nameOf))}</div>${siml}</div><div class="hits">${hitCell}</div></div>`;
}

export function renderRotation(rot, { rowHits = null, extraNames = {} } = {}) {
  const nameOf = nameResolver(rot, extraNames);
  const gh = rot.github || {};
  const total = rowHits ? rowHits.reduce((a, b) => a + b, 0) : 0;
  let html = '';

  const pre = rot.apl.prepullActions || [];
  if (pre.length) {
    html += '<h3>Vor dem Pull</h3>';
    pre.forEach((row, i) => {
      const at = row.doAtValue ? ` <span class="muted small">(bei ${esc(valueToText(row.doAtValue, nameOf))})</span>` : '';
      html += rowHtml(i + 1, row, gh.prepull?.[i], nameOf, null, 0).replace('</div><div class="hits">', `${at}</div><div class="hits">`);
    });
  }

  html += `<h3>Priorität im Kampf${rowHits ? ' <span class="muted small" style="text-transform:none">– rechts: wie oft die Zeile richtig gewählt wurde</span>' : ''}</h3>`;
  (rot.apl.priorityList || []).forEach((row, i) => {
    html += rowHtml(i + 1, row, gh.priority?.[i], nameOf, rowHits ? rowHits[i] : null, total);
  });

  for (const g of rot.apl.groups || []) {
    html += `<div class="apl-group">Gruppe „${esc(g.name)}“</div>`;
    (g.actions || []).forEach((row, i) => { html += rowHtml(i + 1, row, gh.groups?.[g.name]?.[i], nameOf, null, 0); });
  }

  const vars = rot.apl.valueVariables || [];
  if (vars.length) {
    html += `<details><summary>Variablen (${vars.length})</summary>`;
    for (const v of vars) {
      const info = gh.vars?.[v.name];
      const c = info?.comments?.length ? `<div class="comment">${info.comments.map(esc).join('<br>')}</div>` : '';
      html += `<div class="apl-row"><div class="idx">$</div><div>${c}<div><b>${esc(v.name)}</b> = ${esc(valueToText(v.value, nameOf))}</div>${info?.siml ? `<div class="siml"><code>${esc(info.siml)}</code></div>` : ''}</div><div></div></div>`;
    }
    html += '</details>';
  }

  if (gh.file) {
    const note = gh.differs ? ' – <span style="color:#e0a040">weicht von der lokalen Sim ab (GitHub ist evtl. neuer)</span>' : '';
    html += `<details><summary>GitHub-Quelle: <code>${esc(gh.file)}</code>${note}</summary><pre class="source">${esc(gh.text)}</pre></details>`;
  } else {
    html += '<p class="muted small">Keine passende GitHub-Datei gefunden.</p>';
  }
  return html;
}
