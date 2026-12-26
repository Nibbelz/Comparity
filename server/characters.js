// Charaktersuche für WoW Forever.
//
// Die Warcraft-Logs-API hat keine Namenssuche, und die Abfrage per Name + Server klappt nur auf dem
// Forever-Endpunkt (nach dem Opt-in). Deshalb führt die App eine eigene Liste bekannter Charaktere
// (cache/characters.json): jeder Spieler aus geladenen Berichten und die Mitglieder ihrer Gilden.
// Über die Charakter-ID liefert die API dann alle Parses, daraus wird der beste Log pro Boss gewählt.
import fs from 'node:fs/promises';
import path from 'node:path';
import { gql } from './wcl.js';
import { config } from './config.js';

const INDEX_FILE = path.join(config.cacheDir, 'characters.json');

// Klassen-IDs von Warcraft Logs
export const WCL_CLASSES = {
  1: 'DeathKnight', 2: 'Druid', 3: 'Hunter', 4: 'Mage', 5: 'Monk', 6: 'Paladin', 7: 'Priest',
  8: 'Rogue', 9: 'Shaman', 10: 'Warlock', 11: 'Warrior', 12: 'DemonHunter', 13: 'Evoker',
};
const CLASS_IDS = Object.fromEntries(Object.entries(WCL_CLASSES).map(([k, v]) => [v, Number(k)]));

// Forever-Server: je Region pvp, normal, roleplay, roleplay-pvp (IDs 15000–15019)
export const FOREVER_SERVERS = [
  ['EU', 'normal', 'Normal'], ['EU', 'pvp', 'PvP'], ['EU', 'roleplay', 'Roleplay'], ['EU', 'roleplay-pvp', 'Roleplay PvP'],
  ['US', 'normal', 'Normal'], ['US', 'pvp', 'PvP'], ['US', 'roleplay', 'Roleplay'], ['US', 'roleplay-pvp', 'Roleplay PvP'],
  ['KR', 'normal', 'Normal'], ['KR', 'pvp', 'PvP'], ['KR', 'roleplay', 'Roleplay'], ['KR', 'roleplay-pvp', 'Roleplay PvP'],
  ['TW', 'normal', 'Normal'], ['TW', 'pvp', 'PvP'], ['TW', 'roleplay', 'Roleplay'], ['TW', 'roleplay-pvp', 'Roleplay PvP'],
  ['CN', 'normal', 'Normal'], ['CN', 'pvp', 'PvP'], ['CN', 'roleplay', 'Roleplay'], ['CN', 'roleplay-pvp', 'Roleplay PvP'],
].map(([region, slug, name]) => ({ region, slug, name }));

// ------------------------------------------------------------------ Index

let index = null; // Map id -> { id, name, className, server, region, guild }
let saveTimer = null;

async function loadIndex() {
  if (index) return index;
  index = new Map();
  try {
    for (const c of JSON.parse(await fs.readFile(INDEX_FILE, 'utf8'))) index.set(keyOf(c), c);
  } catch { /* noch keine Liste */ }
  return index;
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    await fs.mkdir(path.dirname(INDEX_FILE), { recursive: true });
    await fs.writeFile(INDEX_FILE, JSON.stringify([...index.values()]));
  }, 500);
}

const plainKey = (c) => `n:${String(c.name).toLowerCase()}|${String(c.server || '').toLowerCase()}`;
const nameKey = (c) => plainKey(c) + (c.region ? `|${c.region}` : '');
const keyOf = (c) => (c.id ? c.id : nameKey(c));

async function remember(list) {
  const idx = await loadIndex();
  const known = new Set([...idx.values()].filter((c) => c.id || c.region).map(plainKey));
  let added = 0;
  for (const c of list) {
    if (!c?.name) continue;
    // Berichte nennen keine Region: genauer bekannte Spieler nicht noch einmal ohne Region eintragen
    if (!c.id && !c.region && known.has(plainKey(c))) continue;
    const k = keyOf(c);
    const old = idx.get(k) || idx.get(nameKey(c)) || idx.get(plainKey(c));
    if (c.id || c.region) known.add(plainKey(c));
    for (const other of [nameKey(c), plainKey(c)]) if (other !== k) idx.delete(other); // jetzt genauer bekannt
    if (!old) added++;
    idx.set(k, { ...old, ...Object.fromEntries(Object.entries(c).filter(([, v]) => v != null)) });
  }
  if (added || list.length) scheduleSave();
  return added;
}

const indexedReports = new Set();
const indexedGuilds = new Set();

/**
 * Spieler eines Berichts merken. Nutzt nur die Teilnehmerliste (masterData), die beim Öffnen ohnehin geladen wird:
 * Ranking-Felder kosten „Datenbank-Punkte“, von denen Warcraft Logs nur 250 pro Stunde erlaubt.
 * Die Charakter-ID wird erst bei der Suche per Name nachgeschlagen.
 */
export async function indexReportActors(report) {
  if (!report?.code || indexedReports.has(report.code)) return 0;
  indexedReports.add(report.code);
  const players = (report.masterData?.actors || []).filter((a) => a.type === 'Player' && a.name);
  return remember(players.map((a) => ({ name: a.name, className: a.subType, server: a.server || undefined })));
}

export async function indexReport(code) {
  const { getReport } = await import('./reports.js');
  return indexReportActors(await getReport(code));
}

// ---- Spieler aus Ranglisten: eine Seite je Klasse, nur auf Knopfdruck (kostet etwa 10 der 250 Datenbank-Punkte pro Stunde)

const DPS_CLASSES = ['Druid', 'Hunter', 'Mage', 'Paladin', 'Priest', 'Rogue', 'Shaman', 'Warlock', 'Warrior'];
const PAGES_FILE = path.join(config.cacheDir, 'ranking-pages.json');

/** Spieler einer Ranglistenseite merken. Einträge: { name, class, server, region, guild } */
export function indexRankedPlayers(list) {
  return remember(list.filter((x) => x.name && x.name !== 'Anonymous' && x.server && x.region)
    .map((x) => ({ name: x.name, className: x.class, server: x.server, region: String(x.region).toUpperCase(), guild: x.guild })));
}

/** Nächste Ranglistenseite aller Klassen für einen Boss aufnehmen. */
export async function indexRankings(encounterId) {
  const enc = Number(encounterId);
  if (!Number.isInteger(enc) || enc <= 0) throw Object.assign(new Error('Bitte einen Boss wählen.'), { status: 400 });
  let pages = {};
  try { pages = JSON.parse(await fs.readFile(PAGES_FILE, 'utf8')); } catch { /* noch nichts geladen */ }
  const page = pages[enc] || 1;
  const d = await gql(
    `query($e: Int!, $p: Int!) { worldData { encounter(id: $e) { ${DPS_CLASSES.map((c) => `${c}: characterRankings(className: "${c}", metric: dps, page: $p)`).join(' ')} } } }`,
    { e: enc, p: page },
  );
  const lists = Object.values(d.worldData.encounter || {}).filter(Boolean);
  if (!lists.some((l) => l.rankings)) throw Object.assign(new Error('Für diesen Boss gibt es keine Ranglisten.'), { status: 404 });
  const players = lists.flatMap((l) => l.rankings || [])
    .map((x) => ({ name: x.name, class: x.class, server: x.server?.name, region: x.server?.region, guild: x.guild?.name }));
  const added = await indexRankedPlayers(players);
  const more = lists.some((l) => l.hasMorePages);
  pages[enc] = more ? page + 1 : 1; // am Ende wieder von vorn, Ranglisten ändern sich
  await fs.mkdir(config.cacheDir, { recursive: true });
  await fs.writeFile(PAGES_FILE, JSON.stringify(pages));
  return { added, loaded: players.length, page, more, stats: await indexStats() };
}

/** Gildenmitglieder eines Charakters in die Liste aufnehmen (bis 500 Mitglieder). */
async function indexGuildsOf(characterId) {
  const d = await gql(`query($id: Int!) { characterData { character(id: $id) { guilds { id name } } } }`, { id: characterId });
  let added = 0;
  for (const g of d.characterData.character?.guilds || []) {
    if (indexedGuilds.has(g.id)) continue;
    indexedGuilds.add(g.id);
    for (let page = 1; page <= 5; page++) {
      const m = await gql(
        `query($g: Int!, $p: Int!) { guildData { guild(id: $g) { members(limit: 100, page: $p) { has_more_pages data { id name classID server { name region { slug } } } } } } }`,
        { g: g.id, p: page },
      );
      const members = m.guildData.guild?.members;
      added += await remember((members?.data || []).map((x) => ({
        id: x.id, name: x.name, className: WCL_CLASSES[x.classID], server: x.server?.name, region: x.server?.region?.slug, guild: g.name,
      })));
      if (!members?.has_more_pages) break;
    }
  }
  return added;
}

// ------------------------------------------------------------------ Suche

const LETTERS = { ø: 'o', æ: 'ae', œ: 'oe', ß: 'ss', đ: 'd', ð: 'd', ł: 'l', þ: 'th' };
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[øæœßđðłþ]/g, (c) => LETTERS[c]).replace(/[^\p{L}\p{N}]/gu, '');

const SERVER_WORDS = new Set(['normal', 'pvp', 'roleplay', 'rp']);
const REGION_WORDS = new Set(['eu', 'us', 'kr', 'tw', 'cn']);

/**
 * Mögliche Schreibweisen einer Eingabe. Forever-Namen bestehen aus Vor- und Nachname mit Leerzeichen:
 * „Cherry-Flavor“, „CherryFlavor“ und „Cherry Flavor-Normal“ werden zu „Cherry Flavor“.
 */
export function nameVariants(q) {
  const raw = String(q || '').normalize('NFC').trim();
  const words = raw.split(/[^\p{L}\p{N}']+/u).filter(Boolean);
  const isSuffix = (w) => SERVER_WORDS.has(w.toLowerCase()) || REGION_WORDS.has(w.toLowerCase());
  const build = (list) => {
    const name = [...list];
    const tail = [];
    // Server und Region nur abtrennen, wenn davor noch Vor- und Nachname stehen
    while (name.length > 2 && isSuffix(name.at(-1))) tail.unshift(name.pop().toLowerCase());
    const srv = tail.filter((w) => SERVER_WORDS.has(w)).map((w) => (w === 'rp' ? 'roleplay' : w));
    return {
      name: name.join(' '),
      server: srv.length ? [...new Set(srv)].sort().reverse().join('-') : null,
      region: tail.find((w) => REGION_WORDS.has(w))?.toUpperCase() || null,
    };
  };
  const camel = words.flatMap((w) => (isSuffix(w) ? [w] : w.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').split(' ')));
  const out = [];
  for (const v of [build(words), build(camel)]) if (v.name && !out.some((x) => x.name === v.name)) out.push(v);
  return out;
}

/** Wie gut passt ein bekannter Charakter? 3 = genau, 2 = Wortanfang, 1 = enthalten, 0 = nicht. Unbekannte Region zählt als passend. */
export function matchScore(c, { name, region, server }) {
  const n = norm(name);
  if (!n) return 0;
  if (region && c.region && c.region !== region) return 0;
  if (server && norm(c.server) !== norm(server)) return 0;
  const cn = norm(c.name);
  if (cn === n) return 3;
  if (cn.startsWith(n) || String(c.name).split(' ').some((w) => norm(w).startsWith(n))) return 2;
  return cn.includes(n) ? 1 : 0;
}

/** WCL-Charakterlink erkennen: …/character/id/123 oder …/character/eu/normal/name */
function parseCharacterUrl(q) {
  let m = q.match(/character\/id\/(\d+)/i);
  if (m) return { id: Number(m[1]) };
  m = q.match(/character\/([a-z]{2})\/([^/?#]+)\/([^/?#]+)/i);
  if (m) return { region: m[1].toUpperCase(), server: decodeURIComponent(m[2]), name: decodeURIComponent(m[3]).replace(/-/g, ' ') };
  if (/^\d{5,}$/.test(q.trim())) return { id: Number(q.trim()) };
  return null;
}

async function characterById(id) {
  const d = await gql(`query($id: Int!) { characterData { character(id: $id) { id name classID server { name slug region { slug } } } } }`, { id });
  const c = d.characterData.character;
  if (!c) return null;
  const entry = { id: c.id, name: c.name, className: WCL_CLASSES[c.classID], server: c.server?.name, region: c.server?.region?.slug };
  await remember([entry]);
  return entry;
}

/**
 * Charaktere per vollständigem Namen abfragen, gebündelt für mehrere Namen. Ohne Region/Server auf allen Forever-Servern.
 * Rückgabe: je Eintrag eine Liste gefundener Charaktere. Fehler werden weitergegeben, damit ein Limit nicht wie „nicht gefunden“ aussieht.
 */
async function lookupNames(items) {
  const jobs = items.flatMap((it, i) => FOREVER_SERVERS
    .filter((s) => (!it.region || s.region === it.region) && (!it.server || norm(s.slug) === norm(it.server)))
    .map((s) => ({ i, name: it.name, s })));
  const found = items.map(() => []);
  const chunks = [];
  for (let k = 0; k < jobs.length; k += 200) chunks.push(jobs.slice(k, k + 200));
  await Promise.all(chunks.map(async (chunk) => {
    const names = [...new Set(chunk.map((j) => j.name))];
    const d = await gql(
      `query(${names.map((_, k) => `$n${k}: String!`).join(', ')}) { characterData { ${chunk.map((j, k) => `c${k}: character(name: $n${names.indexOf(j.name)}, serverSlug: "${j.s.slug}", serverRegion: "${j.s.region}") { id name classID server { name region { slug } } }`).join(' ')} } }`,
      Object.fromEntries(names.map((n, k) => ['n' + k, n])),
    );
    chunk.forEach((j, k) => {
      const c = d.characterData?.['c' + k];
      if (c) found[j.i].push({ id: c.id, name: c.name, className: WCL_CLASSES[c.classID], server: c.server?.name, region: c.server?.region?.slug });
    });
  }));
  await remember(found.flat());
  return found;
}

export async function indexStats() {
  const idx = await loadIndex();
  return { characters: idx.size, reports: indexedReports.size, guilds: indexedGuilds.size };
}

const MAX_RESULTS = 50;

/**
 * Sucht Charaktere. q = Name (auch Teil), Charakter-ID oder WCL-Charakterlink.
 * Rückgabe: { results, more, unresolved, warning, stats }
 *   more: weitere Treffer über der Anzeigegrenze · unresolved: nur aus Berichten bekannte Namen ohne Charakterseite
 *   warning: Warcraft Logs war nicht abfragbar, die Liste ist evtl. unvollständig
 */
export async function searchCharacters({ q, region, server }) {
  q = String(q || '').trim();
  const empty = async (results = []) => ({ results, more: 0, unresolved: [], warning: null, stats: await indexStats() });
  if (!q) return empty();
  const url = parseCharacterUrl(q);
  if (url?.id) {
    const c = await characterById(url.id);
    return empty(c ? [c] : []);
  }
  const variants = (url ? [{ name: url.name, region: url.region, server: url.server }] : nameVariants(q))
    .map((v) => ({ name: v.name, region: v.region || region || null, server: v.server || server || null }));
  if (!variants.length) return empty();

  const idx = await loadIndex();
  const hits = [...idx.values()].map((c) => [Math.max(...variants.map((v) => matchScore(c, v))), c]).filter(([s]) => s > 0)
    .sort((a, b) => b[0] - a[0] || a[1].name.localeCompare(b[1].name));
  const shown = hits.slice(0, MAX_RESULTS).map(([, c]) => c);
  const pending = shown.filter((c) => !c.id);

  // Vollständige Namen immer auch direkt bei Warcraft Logs abfragen; Treffer ohne ID dort nachschlagen
  const direct = variants.filter((v) => v.name.includes(' '));
  let found = null;
  let error = null;
  try {
    found = await lookupNames([...direct, ...pending.map((c) => ({ name: c.name, server: c.server, region: c.region || variants[0].region }))]);
  } catch (e) { error = e; }

  const out = new Map();
  const add = (c) => { if (!out.has(c.id)) out.set(c.id, c); };
  const unresolved = [];
  found?.slice(0, direct.length).flat().forEach(add);
  for (const c of shown) {
    if (c.id) { add(c); continue; }
    if (!found) continue;
    const list = found[direct.length + pending.indexOf(c)];
    if (list.length) list.forEach(add); else if (!unresolved.includes(c.name)) unresolved.push(c.name);
  }
  if (error) {
    const msg = error.status ? error.message : 'Warcraft Logs ist gerade nicht erreichbar. Bitte Internetverbindung prüfen und erneut versuchen.';
    if (!out.size) throw Object.assign(new Error(msg), { status: error.status || 502 });
    error = `${msg} Angezeigt werden nur bereits bekannte Spieler.`;
  }
  return { results: [...out.values()], more: hits.length - shown.length, unresolved, warning: error, stats: await indexStats() };
}

/** Gilde(n) eines Charakters indizieren (für die Schaltfläche „Gilde übernehmen“). */
export async function indexGuild(characterId) {
  const added = await indexGuildsOf(Number(characterId));
  return { added, stats: await indexStats() };
}

// ------------------------------------------------------------------ Beste Logs
//
// Ranking-Felder kosten bei Warcraft Logs „Datenbank-Punkte“ (250 pro Stunde). Deshalb:
// eine Abfrage pro Charakter, Ergebnis 30 Minuten im Speicher und auf der Festplatte; ist das Kontingent
// aufgebraucht, wird der zuletzt gespeicherte Stand gezeigt.

const BEST_TTL = 30 * 60e3;
const bestMem = new Map();
const bestFile = (id) => path.join(config.cacheDir, 'best', `${id}.json`);

/**
 * Bester Log pro Boss und Spezialisierung für einen Charakter.
 * @param {number} id Charakter-ID
 * @param {Array} zones [{ id, name, encounters: [{ id, name }] }]
 * @param {{ refresh?: boolean }} opts
 */
export async function bestLogs(id, zones, { refresh = false } = {}) {
  id = Number(id);
  const hit = bestMem.get(id);
  if (!refresh && hit && Date.now() - hit.at < BEST_TTL) return hit.value;
  try {
    const value = await fetchBestLogs(id, zones);
    bestMem.set(id, { at: Date.now(), value });
    await fs.mkdir(path.dirname(bestFile(id)), { recursive: true });
    await fs.writeFile(bestFile(id), JSON.stringify(value));
    return value;
  } catch (e) {
    if (e.status !== 429) throw e;
    // Kontingent leer: letzten gespeicherten Stand zeigen, falls vorhanden
    try {
      const old = JSON.parse(await fs.readFile(bestFile(id), 'utf8'));
      return { ...old, stale: e.message };
    } catch { throw e; }
  }
}

async function fetchBestLogs(id, zones) {
  // Gleichnamige Zwillingszonen (z. B. „Hyjal Summit (Zone 3005)“) haben keine Rankings
  zones = zones.filter((z) => !/\(Zone \d+\)$/.test(z.name));
  const encounters = zones.flatMap((z) => z.encounters.map((e) => ({ zone: z, ...e })));
  const d = await gql(
    `query($id: Int!) { characterData { character(id: $id) { id name classID server { name region { slug } } guilds { name }
      ${encounters.map((e) => `e${e.id}: encounterRankings(encounterID: ${e.id}, metric: dps)`).join(' ')} } } }`,
    { id }, { partial: true },
  );
  const ch = d.characterData.character;
  if (!ch) { const e = new Error('Charakter nicht gefunden.'); e.status = 404; throw e; }
  const character = {
    id: ch.id, name: ch.name, className: WCL_CLASSES[ch.classID], server: ch.server?.name, region: ch.server?.region?.slug,
    guild: ch.guilds?.[0]?.name || null,
  };
  await remember([character]);

  const bosses = [];
  const specCount = new Map();
  for (const enc of encounters) {
    const er = ch['e' + enc.id];
    const ranks = (er?.ranks || []).filter((r) => r.report).map((r) => ({
      amount: r.amount, spec: r.spec || r.bestSpec || null, rankPercent: r.rankPercent, startTime: r.startTime, duration: r.duration,
      report: { code: r.report.code, fightID: r.report.fightID },
    }));
    if (!ranks.length) continue;
    // Bester Log je Spezialisierung, damit z. B. Destruction nicht mit Affliction verglichen wird
    const bySpec = new Map();
    for (const r of ranks) {
      const k = r.spec || 'Unbekannt';
      specCount.set(k, (specCount.get(k) || 0) + 1);
      const b = bySpec.get(k);
      if (!b || r.amount > b.amount) bySpec.set(k, r);
    }
    bosses.push({
      zone: { id: enc.zone.id, name: enc.zone.name },
      encounter: { id: enc.id, name: enc.name },
      kills: ranks.length,
      best: ranks.reduce((b, r) => (!b || r.amount > b.amount ? r : b), null),
      bestBySpec: Object.fromEntries(bySpec),
      ranks: ranks.sort((a, b) => b.startTime - a.startTime),
    });
  }
  const specs = [...specCount].sort((a, b) => b[1] - a[1]).map(([spec, logs]) => ({ spec, logs }));
  return { character, specs, bosses, fetchedAt: Date.now() };
}

export { CLASS_IDS };
