// Führt die lokal aus WoWSims ausgelesenen Rotationen (maßgeblich für die Prüfung, weil sie genau
// der installierten Sim entsprechen) mit den GitHub-Quellen zusammen (lesbare Namen, Kommentare,
// Notizen, Hinweis wenn GitHub eine neuere Fassung hat).
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { DPS_SPECS } from './specmap.js';
import { parseSiml, simlRowRefs, slugToName, normVar } from './siml.js';
import { idKey, mainAction } from '../public/shared/apl-text.js';

const file = (n) => path.join(config.dataDir, n);

async function readJson(name) {
  try {
    return JSON.parse(await fs.readFile(file(name), 'utf8'));
  } catch {
    return null;
  }
}

export async function saveLocalRotations(payload) {
  await fs.mkdir(config.dataDir, { recursive: true });
  const { simNames, ...rest } = payload;
  await fs.writeFile(file('local-rotations.json'), JSON.stringify(rest, null, 1));
  if (simNames && Object.keys(simNames).length) await fs.writeFile(file('sim-names.json'), JSON.stringify(simNames));
}

/** Alle ActionIDs eines Teilbaums in Reihenfolge. */
export function collectIds(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) { node.forEach((n) => collectIds(n, out)); return out; }
  for (const [k, v] of Object.entries(node)) {
    if ((k === 'spellId' || k === 'auraId' || k === 'conjuredId') && v && typeof v === 'object' && idKey(v)) out.push(v);
    else collectIds(v, out);
  }
  return out;
}

function mainId(action) {
  const { args } = mainAction(action);
  return args.spellId && idKey(args.spellId) ? args.spellId : null;
}

function alignRows(jsonRows, simlRows, names) {
  // jsonRows: [{action}] ; simlRows: [{text, comments, notes}]
  if (!simlRows || simlRows.length !== jsonRows.length) return null;
  const info = [];
  jsonRows.forEach((row, i) => {
    const s = simlRows[i];
    const refs = simlRowRefs(s.text);
    const mid = mainId(row.action);
    const mainRef = refs.find((r) => r.main);
    if (mid && mainRef) names[idKey(mid)] ??= slugToName(mainRef.slug);
    const condIds = collectIds(row.action?.condition);
    const condRefs = refs.filter((r) => !r.main);
    if (condIds.length === condRefs.length) {
      condIds.forEach((id, j) => { names[idKey(id)] ??= slugToName(condRefs[j].slug); });
    }
    info.push({ siml: s.text, comments: s.comments, notes: s.notes });
  });
  return info;
}

function alignVars(jsonVars, simlVars, names) {
  const byName = new Map(simlVars.map((v) => [normVar(v.name), v]));
  const info = {};
  for (const jv of jsonVars || []) {
    const sv = byName.get(normVar(jv.name));
    if (!sv) continue;
    const ids = collectIds(jv.value);
    const refs = simlRowRefs(sv.text).filter((r) => !r.main);
    if (ids.length === refs.length) ids.forEach((id, j) => { names[idKey(id)] ??= slugToName(refs[j].slug); });
    info[jv.name] = { siml: sv.text, comments: sv.comments };
  }
  return info;
}

function tokens(s) {
  return new Set(String(s).toLowerCase().replace(/\.apl|\.siml|\.build|\.json|defaults?/g, ' ').split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1).map((t) => (t.length > 3 ? t.replace(/s$/, '') : t)));
}

/** Rotation in einer JSON-Datei (APL direkt oder Build mit player.rotation). */
function jsonRotation(json) {
  if (json?.priorityList) return json;
  if (json?.player?.rotation?.priorityList) return json.player.rotation;
  if (json?.rotation?.priorityList) return json.rotation;
  return null;
}

/** Löst `use "datei"` auf: eingebundene Variablen und Gruppen werden übernommen, eigene Zeilen haben Vorrang. */
function resolveUses(p, parsed, files, depth = 0) {
  if (!parsed.uses.length || depth > 4) return parsed;
  const out = { ...parsed, vars: [...parsed.vars], groups: [...parsed.groups], priority: parsed.priority, prepull: parsed.prepull };
  for (const u of parsed.uses) {
    const target = path.posix.normalize(path.posix.join(path.posix.dirname(p), u));
    const text = files[target];
    if (!text) continue;
    const inc = resolveUses(target, parseSiml(text), files, depth + 1);
    const own = new Set(out.vars.map((v) => normVar(v.name)));
    out.vars.push(...inc.vars.filter((v) => !own.has(normVar(v.name))));
    const ownG = new Set(out.groups.map((g) => g.name));
    out.groups.push(...inc.groups.filter((g) => !ownG.has(g.name)));
    if (!out.priority.length) out.priority = inc.priority;
    if (!out.prepull.length) out.prepull = inc.prepull;
    out.hasApl = out.hasApl || inc.hasApl;
  }
  return out;
}

function actionSignature(rows) {
  return (rows || []).map((r) => {
    const { type, args } = mainAction(r.action);
    return type + ':' + (idKey(args.spellId) || args.groupName || '');
  }).join('|');
}

function scoreCandidate(rot, cand) {
  let score = 0;
  const pl = rot.apl.priorityList || [];
  if (cand.kind === 'json') {
    const sig = actionSignature(cand.json.priorityList);
    if (sig === actionSignature(pl)) score += 50;
    else if ((cand.json.priorityList || []).length === pl.length) score += 5;
  } else {
    if (cand.parsed.priority.length === pl.length && pl.length) score += 10;
    const jsonGroups = new Set((rot.apl.groups || []).map((g) => g.name));
    score += cand.parsed.groups.filter((g) => jsonGroups.has(g.name)).length * 2;
    const jsonVars = new Set((rot.apl.valueVariables || []).map((v) => normVar(v.name)));
    score += cand.parsed.vars.filter((v) => jsonVars.has(normVar(v.name))).length;
  }
  const a = tokens(rot.name);
  const b = tokens(path.basename(cand.path));
  for (const t of a) if (b.has(t)) score += 4;
  if (/^(default|simple)$/i.test(rot.name) && /default/.test(cand.path)) score += 1;
  // Build-Dateien in siml binden die eigentliche APL nur ein; die APL-Datei selbst ist lesbarer.
  if (cand.kind === 'siml' && cand.path.includes('/builds/')) score -= 6;
  return score;
}

export async function buildMergedRotations() {
  const local = await readJson('local-rotations.json');
  const gh = await readJson('github-sources.json');
  const simNames = (await readJson('sim-names.json')) || {};
  const specs = [];
  if (!local) {
    const empty = { builtAt: new Date().toISOString(), meta: { local: null, github: gh ? { commit: gh.commit, fetchedAt: gh.fetchedAt } : null }, specs };
    await fs.writeFile(file('rotations.json'), JSON.stringify(empty, null, 1));
    return empty;
  }

  for (const s of local.specs) {
    const meta = DPS_SPECS[s.className];
    if (!meta) continue;
    const candidates = [];
    if (gh) {
      for (const [p, text] of Object.entries(gh.files)) {
        if (!p.startsWith(meta.github + '/')) continue;
        if (p.endsWith('.json')) {
          try {
            const json = jsonRotation(JSON.parse(text));
            if (json) candidates.push({ path: p, kind: 'json', text: JSON.stringify(json, null, 2), json });
          } catch { /* ignorieren */ }
        } else {
          const parsed = resolveUses(p, parseSiml(text), gh.files);
          if (parsed.hasApl || parsed.uses.length) candidates.push({ path: p, kind: 'siml', text, parsed });
        }
      }
    }

    const rotations = s.rotations.map((rot) => {
      const names = {};
      let best = null;
      let bestScore = 0;
      for (const c of candidates) {
        const sc = scoreCandidate(rot, c);
        if (sc > bestScore) { best = c; bestScore = sc; }
      }
      let github = null;
      if (best) {
        github = { file: best.path, kind: best.kind, text: best.text, score: bestScore };
        if (best.kind === 'siml') {
          github.priority = alignRows(rot.apl.priorityList || [], best.parsed.priority, names);
          github.prepull = alignRows(rot.apl.prepullActions || [], best.parsed.prepull, names);
          github.groups = {};
          for (const g of rot.apl.groups || []) {
            const sg = best.parsed.groups.find((x) => x.name === g.name);
            if (sg) github.groups[g.name] = alignRows(g.actions || [], sg.rows, names);
          }
          github.vars = alignVars(rot.apl.valueVariables, best.parsed.vars, names);
          github.uses = best.parsed.uses;
          github.aligned = Boolean(github.priority);
        } else {
          github.differs = actionSignature(best.json.priorityList) !== actionSignature(rot.apl.priorityList);
          github.aligned = !github.differs;
        }
      }
      // Echte Spielnamen aus der Sim-Datenbank haben Vorrang vor den siml-Bezeichnern.
      for (const id of collectIds(rot.apl)) {
        const k = idKey(id);
        if (simNames[k]) names[k] = simNames[k];
      }
      return { name: rot.name, apl: rot.apl, names, github };
    });

    specs.push({
      className: s.className,
      specId: s.specId,
      key: meta.key,
      label: meta.label,
      wclClass: meta.wclClass,
      wclSpecs: meta.wclSpecs,
      gcd: meta.gcd,
      rotationHints: meta.rotationHints || null,
      talents: s.talents,
      rotations,
    });
  }

  specs.sort((a, b) => a.label.localeCompare(b.label, 'de'));
  const merged = {
    builtAt: new Date().toISOString(),
    meta: {
      local: { commit: local.commit, game: local.game, extractedAt: local.extractedAt },
      github: gh ? { commit: gh.commit, commitDate: gh.commitDate, fetchedAt: gh.fetchedAt } : null,
    },
    specs,
  };
  await fs.writeFile(file('rotations.json'), JSON.stringify(merged, null, 1));
  invalidate();
  return merged;
}

let cached = null;
function invalidate() { cached = null; }

export async function getRotations() {
  if (!cached) cached = await readJson('rotations.json');
  return cached;
}
