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

const nameKey = (c) => `n:${String(c.name).toLowerCase()}|${String(c.server || '').toLowerCase()}`;
const keyOf = (c) => (c.id ? c.id : nameKey(c));

async function remember(list) {
  const idx = await loadIndex();
  let added = 0;
  for (const c of list) {
    if (!c?.name) continue;
    const k = keyOf(c);
    const byName = idx.get(nameKey(c));
    const old = idx.get(k) || (c.id ? byName : undefined);
    if (c.id && byName) idx.delete(nameKey(c)); // jetzt mit ID bekannt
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

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');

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

/** Direkte Abfrage per Name auf allen Forever-Servern (klappt nur auf dem Forever-Endpunkt). */
async function lookupByName(name, region, serverSlug) {
  const servers = FOREVER_SERVERS.filter((s) => (!region || s.region === region) && (!serverSlug || s.slug === serverSlug));
  if (!servers.length) return [];
  const fields = 'id name classID server { name region { slug } }';
  const q = `query($n: String!) { characterData { ${servers.map((s, i) => `c${i}: character(name: $n, serverSlug: "${s.slug}", serverRegion: "${s.region}") { ${fields} }`).join(' ')} } }`;
  try {
    const d = await gql(q, { n: name });
    const found = Object.values(d.characterData || {}).filter(Boolean)
      .map((c) => ({ id: c.id, name: c.name, className: WCL_CLASSES[c.classID], server: c.server?.name, region: c.server?.region?.slug }));
    await remember(found);
    return found;
  } catch {
    return [];
  }
}

export async function indexStats() {
  const idx = await loadIndex();
  return { characters: idx.size, reports: indexedReports.size, guilds: indexedGuilds.size };
}

/**
 * Sucht Charaktere. q = Name (auch Teil), Charakter-ID oder WCL-Charakterlink.
 * Rückgabe: { results: [...], stats }
 */
export async function searchCharacters({ q, region, server }) {
  q = String(q || '').trim();
  if (!q) return { results: [], stats: await indexStats() };
  const url = parseCharacterUrl(q);
  if (url?.id) {
    const c = await characterById(url.id);
    return { results: c ? [c] : [], stats: await indexStats() };
  }
  const name = url?.name || q;
  region = url?.region || region || null;
  server = url?.server || server || null;

  const idx = await loadIndex();
  const n = norm(name);
  const match = (c) => {
    if (region && c.region !== region) return 0;
    if (server && norm(c.server) !== norm(server)) return 0;
    const cn = norm(c.name);
    if (cn === n) return 3;
    if (cn.startsWith(n)) return 2;
    if (cn.includes(n)) return 1;
    return 0;
  };
  let results = [...idx.values()].map((c) => [match(c), c]).filter(([s]) => s > 0);

  // Nichts exakt gefunden: direkt bei Warcraft Logs nachfragen
  if (!results.some(([s]) => s === 3) && name.length >= 3) {
    const serverSlug = server ? FOREVER_SERVERS.find((s) => norm(s.name) === norm(server) || s.slug === server)?.slug : null;
    for (const c of await lookupByName(name, region, serverSlug)) {
      if (!results.some(([, x]) => x.id === c.id)) results.push([3, c]);
    }
  }
  results.sort((a, b) => b[0] - a[0] || a[1].name.localeCompare(b[1].name));
  results = results.slice(0, 50);

  // Treffer aus Berichten kennen nur Name und Server: Charakter-ID nachschlagen (die ersten 8)
  const out = [];
  let resolved = 0;
  for (const [, c] of results) {
    if (c.id) { out.push(c); continue; }
    if (resolved++ >= 8) continue;
    const slug = FOREVER_SERVERS.find((x) => norm(x.name) === norm(c.server))?.slug;
    for (const f of await lookupByName(c.name, null, slug)) if (!out.some((x) => x.id === f.id)) out.push(f);
  }
  return { results: out, stats: await indexStats() };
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
