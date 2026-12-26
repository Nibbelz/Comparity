import path from 'node:path';
import fs from 'node:fs/promises';
// Abfragen an Warcraft Logs und das Zusammensetzen der Analysen.
import { gql } from './wcl.js';
import { config } from './config.js';
import { getRotations } from './rotations.js';
import { specsForWcl } from './specmap.js';
import { buildTimeline } from './analysis/timeline.js';
import { analyzePlayer, estimateCooldowns, pickRotation, detectOffGcd } from './analysis/analyze.js';
import { loadNames, resolveNames } from './names.js';
import { loadSpellData } from './spelldata.js';
import { indexReportActors, indexRankedPlayers } from './characters.js';
import { remember as rememberReport } from './library.js';

const mem = new Map();
async function memo(key, ttlMs, fn) {
  const hit = mem.get(key);
  if (hit && hit.until > Date.now()) return hit.value;
  const value = await fn();
  mem.set(key, { value, until: Date.now() + ttlMs });
  return value;
}

export function parseReportInput(input) {
  const s = String(input || '').trim();
  const m = s.match(/reports\/(?:a:)?([A-Za-z0-9]{16})/) || s.match(/^([A-Za-z0-9]{16})$/);
  if (!m) return null;
  const fight = s.match(/[#&?]fight=(\d+|last)/);
  return { code: m[1], fight: fight ? fight[1] : null };
}

// ---------------------------------------------------------------- Zonen, Rankings

export function getZones() {
  return memo('zones', 6 * 3600e3, async () => {
    // Die WoW-Forever-Zonen hängen an der Erweiterung „Forever“ (ID 3001). Der allgemeine API-Endpunkt
    // listet unter worldData.zones nur Retail-Zonen, daher werden die Forever-Zonen gezielt abgefragt.
    const fields = 'id name frozen expansion { id name } encounters { id name } difficulties { id name sizes }';
    const d = await gql(`query { worldData { zones { ${fields} } expansion(id: 3001) { zones { ${fields} } } } }`);
    const byId = new Map();
    for (const z of [...(d.worldData.expansion?.zones || []), ...(d.worldData.zones || [])]) if (!byId.has(z.id)) byId.set(z.id, z);
    const zones = [...byId.values()];
    const featured = zones
      .filter((z) => z.expansion?.id === 3001 || !d.worldData.expansion)
      .filter((z) => config.featuredZones.some((f) => z.name.toLowerCase().includes(f.toLowerCase())))
      .filter((z) => !/complete raid/i.test(z.name))
      .sort((x, y) => x.id - y.id);
    // Gleichnamige Zonen (z. B. Hyjal Summit 3002 und 3005) unterscheidbar machen
    const seen = new Map();
    for (const z of featured) {
      const n = seen.get(z.name) || 0;
      seen.set(z.name, n + 1);
      if (n) z.name = `${z.name} (Zone ${z.id})`;
    }
    return { featured, all: zones };
  });
}

export function getRankings({ encounterId, className, specName, page = 1, difficulty }) {
  const key = `rank:${encounterId}:${className}:${specName}:${page}:${difficulty || ''}`;
  return memo(key, 30 * 60e3, async () => {
    const d = await gql(
      `query($e: Int!, $c: String, $s: String, $p: Int, $d: Int) { worldData { encounter(id: $e) { id name zone { id name }
        characterRankings(className: $c, specName: $s, metric: dps, page: $p, difficulty: $d) } } }`,
      { e: Number(encounterId), c: className || null, s: specName || null, p: Number(page), d: difficulty ? Number(difficulty) : null },
    );
    const enc = d.worldData.encounter;
    const r = enc?.characterRankings || {};
    const rankings = (r.rankings || []).map((x) => ({
      name: x.name,
      class: x.class,
      spec: x.spec,
      amount: x.amount,
      duration: x.duration,
      server: x.server?.name,
      region: x.server?.region,
      guild: x.guild?.name,
      report: x.report ? { code: x.report.code, fightID: x.report.fightID } : null,
      startTime: x.startTime,
    }));
    await indexRankedPlayers(rankings); // für die Spielersuche merken (ohne zusätzliche Abfrage)
    return {
      encounter: enc ? { id: enc.id, name: enc.name, zone: enc.zone } : null,
      hasMorePages: Boolean(r.hasMorePages),
      rankings,
    };
  });
}

export function getCharacterParses({ name, server, region, encounterId }) {
  const key = `char:${name}:${server}:${region}:${encounterId}`;
  return memo(key, 15 * 60e3, async () => {
    const d = await gql(
      `query($n: String!, $s: String!, $r: String!, $e: Int!) { characterData { character(name: $n, serverSlug: $s, serverRegion: $r) {
        id name classID encounterRankings(encounterID: $e, metric: dps) } } }`,
      { n: name, s: server, r: region, e: Number(encounterId) },
    );
    const ch = d.characterData.character;
    if (!ch) return { character: null, ranks: [] };
    const er = ch.encounterRankings || {};
    return {
      character: { id: ch.id, name: ch.name },
      ranks: (er.ranks || []).map((x) => ({
        amount: x.amount,
        spec: x.spec,
        startTime: x.startTime,
        duration: x.duration,
        rankPercent: x.rankPercent,
        report: x.report ? { code: x.report.code, fightID: x.report.fightID } : null,
      })),
    };
  });
}

// ---------------------------------------------------------------- Berichte

// Abgeschlossene Berichte werden auf der Festplatte gespeichert und beim erneuten Öffnen nicht neu geladen.
const reportFile = (code) => path.join(config.cacheDir, 'reports', `${code}.json`);
const FINISHED_AFTER = 30 * 60e3; // so lange nach dem Ende kann ein Live-Log noch wachsen

export function getReport(code, { refresh = false } = {}) {
  if (refresh) mem.delete('report:' + code);
  return memo('report:' + code, 5 * 60e3, async () => {
    if (!refresh) {
      try {
        const cached = JSON.parse(await fs.readFile(reportFile(code), 'utf8'));
        if (cached?.masterData && cached.guild !== undefined) return cached;
      } catch { /* noch nicht gespeichert */ }
    }
    const d = await gql(
      `query($code: String!) { reportData { report(code: $code) {
        code title startTime endTime zone { id name } owner { name } guild { id name }
        fights { id name encounterID kill difficulty size startTime endTime fightPercentage bossPercentage friendlyPlayers }
        masterData { actors { id name type subType server petOwner gameID } abilities { gameID name icon type } }
      } } }`,
      { code },
    );
    const r = d.reportData.report;
    if (!r) { const e = new Error('Bericht nicht gefunden oder privat.'); e.status = 404; throw e; }
    if (Date.now() - r.endTime > FINISHED_AFTER) {
      await fs.mkdir(path.dirname(reportFile(code)), { recursive: true });
      await fs.writeFile(reportFile(code), JSON.stringify(r));
    }
    return r;
  });
}

async function getPlayerDetails(code, fightId) {
  const d = await gql(
    `query($code: String!, $f: [Int]!) { reportData { report(code: $code) { playerDetails(fightIDs: $f) } } }`,
    { code, f: [fightId] }, { cache: true },
  );
  const pd = d.reportData.report.playerDetails?.data?.playerDetails || d.reportData.report.playerDetails || {};
  return pd;
}

async function getTable(code, fightId, dataType) {
  const d = await gql(
    `query($code: String!, $f: [Int]!, $t: TableDataType!) { reportData { report(code: $code) { table(fightIDs: $f, dataType: $t) } } }`,
    { code, f: [fightId], t: dataType }, { cache: true },
  );
  return d.reportData.report.table?.data || d.reportData.report.table || {};
}

async function getEvents(code, fight, { sourceID, targetID, dataType, hostilityType }) {
  const all = [];
  let start = fight.startTime;
  for (let page = 0; page < 60; page++) {
    const d = await gql(
      `query($code: String!, $f: [Int]!, $s: Float!, $e: Float!, $src: Int, $tgt: Int, $dt: EventDataType, $h: HostilityType) { reportData { report(code: $code) {
        events(fightIDs: $f, startTime: $s, endTime: $e, sourceID: $src, targetID: $tgt, dataType: $dt, hostilityType: $h, includeResources: true, limit: 10000) { data nextPageTimestamp }
      } } }`,
      { code, f: [fight.id], s: start, e: fight.endTime, src: sourceID ?? null, tgt: targetID ?? null, dt: dataType || 'All', h: hostilityType || 'Friendlies' },
      { cache: true },
    );
    const ev = d.reportData.report.events;
    all.push(...(ev.data || []));
    if (!ev.nextPageTimestamp || ev.nextPageTimestamp >= fight.endTime) break;
    start = ev.nextPageTimestamp;
  }
  return all;
}

/** Spieler eines Kampfes mit Rolle und Spec aus playerDetails. */
function playersOfFight(report, details) {
  const actors = new Map(report.masterData.actors.map((a) => [a.id, a]));
  const out = [];
  for (const role of ['dps', 'tanks', 'healers']) {
    for (const p of details[role] || []) {
      const a = actors.get(p.id) || {};
      let spec = p.specs?.[0]?.spec || p.specs?.[0] || null;
      // Fallback: das Symbol heißt z. B. "Druid-Balance"
      if (typeof spec !== 'string' && typeof p.icon === 'string' && p.icon.includes('-')) spec = p.icon.split('-')[1];
      out.push({ id: p.id, name: p.name, server: a.server || p.server || null, className: p.type || a.subType, spec: typeof spec === 'string' ? spec : null, role });
    }
  }
  return out;
}

export async function getReportOverview(code, { refresh = false } = {}) {
  const r = await getReport(code, { refresh });
  rememberReport(r); // in die Berichtsliste (Reiter „Bericht“)
  indexReportActors(r); // Spieler für die Charaktersuche merken (ohne zusätzliche Abfrage)
  const encounters = r.fights.filter((f) => f.encounterID > 0);
  return {
    code: r.code,
    title: r.title,
    startTime: r.startTime,
    zone: r.zone,
    owner: r.owner?.name,
    guild: r.guild?.name || null,
    fights: encounters.map((f) => ({
      id: f.id, name: f.name, encounterID: f.encounterID, kill: f.kill, difficulty: f.difficulty, size: f.size,
      duration: (f.endTime - f.startTime) / 1000, fightPercentage: f.fightPercentage, startTime: f.startTime,
    })),
    trashFights: r.fights.length - encounters.length,
  };
}

/**
 * Zaubernamen eines Berichts, immer mit Rang: Manche Logs schreiben „Shred (Rank 5)“, andere nur „Shred“.
 * Die Spieldaten von Warcraft Logs liefern zur Zauber-ID den Namen mit Rang; sie werden in data/names.json gespeichert.
 */
export function abilityMap(report) {
  return memo('abilities:' + report.code, 6 * 3600e3, async () => {
    const list = report.masterData.abilities.filter((a) => a.gameID > 1);
    const keys = list.filter((a) => !/\((rank|rang) \d+\)/i.test(a.name || '')).map((a) => 's:' + a.gameID);
    let names = await loadNames();
    // Je Abfrage bis zu 150 Namen; abbrechen, wenn es nicht weitergeht (z. B. API nicht erreichbar)
    for (let i = 0; i < 10; i++) {
      const open = keys.filter((k) => !(k in names)).length;
      if (!open) break;
      names = await resolveNames(keys);
      if (keys.filter((k) => !(k in names)).length === open) break;
    }
    return new Map(report.masterData.abilities.map((a) => {
      const full = names['s:' + a.gameID];
      // Nur übernehmen, wenn es derselbe Zauber mit Rang-Zusatz ist
      const withRank = full && /\((rank|rang) \d+\)$/i.test(full) && full.replace(/\s*\((rank|rang) \d+\)$/i, '').toLowerCase() === String(a.name).toLowerCase();
      return [a.gameID, withRank ? full : a.name];
    }));
  });
}

function findFight(report, fightId) {
  const f = report.fights.find((x) => String(x.id) === String(fightId));
  if (!f) { const e = new Error(`Kampf ${fightId} nicht im Bericht.`); e.status = 404; throw e; }
  return f;
}

/** Debuffs auf Gegnern von allen Quellen (z. B. Feenfeuer eines anderen Druiden). */
const enemyDebuffs = (code, fight) => memo('debuffs:' + code + ':' + fight.id, 5 * 60 * 1000, () => getEvents(code, fight, { dataType: 'Debuffs', hostilityType: 'Enemies' }));

async function playerTimeline(code, fight, playerId, abilityNames) {
  const [events, buffEvents, debuffs] = await Promise.all([
    getEvents(code, fight, { sourceID: playerId }),
    getEvents(code, fight, { targetID: playerId, dataType: 'Buffs' }),
    enemyDebuffs(code, fight).catch(() => []),
  ]);
  return buildTimeline({ events, buffEvents, enemyDebuffs: debuffs, fight, playerId, abilityNames });
}

function damageFromTable(table) {
  const m = new Map();
  for (const e of table.entries || []) m.set(e.id, e.total);
  return m;
}

/**
 * Analysiert alle Damage Dealer eines Kampfes (oder nur einen Spieler).
 * @param {object} opts { onlyPlayerId, rotationOverride: {specKey, rotation} , detail }
 */
export async function analyzeFight(code, fightId, opts = {}) {
  const report = await getReport(code);
  const fight = findFight(report, fightId);
  const rotations = await getRotations();
  if (!rotations?.specs?.length) {
    const e = new Error('Es sind noch keine Rotationen geladen. Öffne „Rotationen aktualisieren“ in der App.');
    e.status = 409;
    throw e;
  }
  const globalNames = await loadNames();
  const spellData = await loadSpellData();
  const details = await getPlayerDetails(code, fight.id);
  const players = playersOfFight(report, details).filter((p) => p.role === 'dps');
  const [dmgTable, deathTable] = await Promise.all([getTable(code, fight.id, 'DamageDone'), getTable(code, fight.id, 'Deaths')]);
  const damage = damageFromTable(dmgTable);
  const abilityNames = await abilityMap(report);

  const relevant = players
    .map((p) => ({ ...p, specs: specsForWcl(p.className, p.spec).map(([cn]) => rotations.specs.find((s) => s.className === cn)).filter(Boolean) }))
    .filter((p) => p.specs.length);

  // Zeitleisten für alle relevanten Spieler (für Abklingzeit-Schätzung pro Klasse)
  const timelines = new Map();
  for (const p of relevant) {
    timelines.set(p.id, await playerTimeline(code, fight, p.id, abilityNames));
  }
  const cdByClass = new Map();
  const offGcdByClass = new Map();
  for (const p of relevant) {
    if (cdByClass.has(p.className)) continue;
    const tls = relevant.filter((x) => x.className === p.className).map((x) => timelines.get(x.id));
    cdByClass.set(p.className, estimateCooldowns(tls, p.specs[0].gcd));
    offGcdByClass.set(p.className, detectOffGcd(tls, p.specs[0].gcd));
  }

  const deaths = new Map();
  for (const d of deathTable.entries || []) {
    if (!deaths.has(d.id)) deaths.set(d.id, []);
    deaths.get(d.id).push({ t: (d.timestamp - fight.startTime) / 1000, ability: d.killingBlow?.name || d.ability?.name || null });
  }

  const results = [];
  for (const p of relevant) {
    if (opts.onlyPlayerId && String(p.id) !== String(opts.onlyPlayerId)) continue;
    const tl = timelines.get(p.id);
    let choice;
    if (opts.rotationOverride) {
      const spec = rotations.specs.find((s) => s.key === opts.rotationOverride.specKey);
      const rot = spec?.rotations.find((r) => r.name === opts.rotationOverride.rotation);
      if (spec && rot) choice = { spec, rotation: rot, score: null, manual: true };
    }
    if (!choice) choice = pickRotation(p.specs, tl, p.spec, globalNames);
    if (!choice) continue;
    const a = analyzePlayer({ tl, spec: choice.spec, rotation: choice.rotation, cooldowns: cdByClass.get(p.className), offGcd: offGcdByClass.get(p.className), damageDone: damage.get(p.id), globalNames, deaths: deaths.get(p.id), spellData });
    if (opts.debug) opts.debug(p, { tl, spec: choice.spec, rotation: choice.rotation, cooldowns: cdByClass.get(p.className), offGcd: offGcdByClass.get(p.className) });
    const entry = {
      player: { id: p.id, name: p.name, server: p.server, className: p.className, wclSpec: p.spec },
      deaths: deaths.get(p.id) || [],
      rotationChoice: { specKey: choice.spec.key, rotation: choice.rotation.name, manual: Boolean(choice.manual) },
      availableRotations: p.specs.map((s) => ({ specKey: s.key, label: s.label, rotations: s.rotations.map((r) => r.name) })),
      ...a,
    };
    if (!opts.detail) { delete entry.decisions; delete entry.rowHits; }
    results.push(entry);
  }
  results.sort((a, b) => b.dps - a.dps);

  return {
    report: { code: report.code, title: report.title, zone: report.zone },
    fight: { id: fight.id, name: fight.name, encounterID: fight.encounterID, kill: fight.kill, difficulty: fight.difficulty, duration: (fight.endTime - fight.startTime) / 1000, startTime: fight.startTime },
    players: results,
    skipped: players.filter((p) => !relevant.some((r) => r.id === p.id)).map((p) => ({ name: p.name, className: p.className, spec: p.spec })),
  };
}

/** Findet einen Spieler über den Namen (für Rankings und Spielerverlauf). */
export async function findPlayerInFight(code, fightId, name) {
  const report = await getReport(code);
  const fight = findFight(report, fightId);
  const details = await getPlayerDetails(code, fight.id);
  const p = playersOfFight(report, details).find((x) => x.name.toLowerCase() === String(name).toLowerCase());
  return p ? p.id : null;
}
