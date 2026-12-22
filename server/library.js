// Gespeicherte Berichte für den Reiter „Bericht“: jeder geöffnete Log mit Gilde und Uploader,
// durchsuchbar. Dazu die Suche nach Berichten einer Gilde bei Warcraft Logs.
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { gql } from './wcl.js';
import { FOREVER_SERVERS } from './characters.js';

const FILE = path.join(config.dataDir, 'library.json');
let lib = null; // Map code -> Eintrag
let saveTimer = null;

async function load() {
  if (lib) return lib;
  lib = new Map();
  try { for (const r of JSON.parse(await fs.readFile(FILE, 'utf8'))) lib.set(r.code, r); } catch { /* noch leer */ }
  return lib;
}
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    await fs.mkdir(path.dirname(FILE), { recursive: true });
    await fs.writeFile(FILE, JSON.stringify([...lib.values()], null, 1));
  }, 300);
}

/** Bericht in die Liste aufnehmen bzw. „zuletzt geöffnet“ aktualisieren. */
export async function remember(report) {
  const l = await load();
  const old = l.get(report.code);
  const bosses = [...new Set((report.fights || []).filter((f) => f.encounterID > 0).map((f) => f.name))];
  l.set(report.code, {
    code: report.code,
    title: report.title,
    zone: report.zone?.name || null,
    startTime: report.startTime,
    endTime: report.endTime,
    guild: report.guild?.name || null,
    owner: report.owner?.name || null,
    bosses,
    kills: (report.fights || []).filter((f) => f.encounterID > 0 && f.kill).length,
    openedAt: Date.now(),
    opened: (old?.opened || 0) + 1,
    pinned: old?.pinned || false,
  });
  save();
}

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

/** Gespeicherte Berichte, optional gefiltert (Titel, Gilde, Uploader, Zone, Boss, Code, Datum). */
export async function listLibrary(q = '') {
  const l = await load();
  const words = norm(q).split(/\s+/).filter(Boolean);
  const hay = (r) => norm([r.title, r.guild, r.owner, r.zone, r.code, ...(r.bosses || []),
    new Date(r.startTime).toLocaleDateString('de-DE')].join(' '));
  const list = [...l.values()]
    .filter((r) => words.every((w) => hay(r).includes(w)))
    .sort((a, b) => (b.pinned - a.pinned) || b.openedAt - a.openedAt);
  return { reports: list, total: l.size };
}

export async function removeFromLibrary(code) {
  const l = await load();
  l.delete(code);
  save();
  return { ok: true };
}

export async function isKnown(code) {
  return (await load()).has(code);
}

/**
 * Berichte einer Gilde bei Warcraft Logs suchen. Die Gilde wird auf allen Forever-Servern gesucht
 * (bzw. nur in der angegebenen Region). Kostet keine Ranking-Punkte.
 */
export async function searchGuildReports(name, region = null) {
  name = String(name || '').trim();
  if (name.length < 2) return { guilds: [] };
  const servers = FOREVER_SERVERS.filter((s) => !region || s.region === region);
  const g = await gql(`query($n: String!) { guildData { ${servers.map((s, i) => `g${i}: guild(name: $n, serverSlug: "${s.slug}", serverRegion: "${s.region}") { id name server { name region { slug } } }`).join(' ')} } }`, { n: name });
  const guilds = Object.values(g.guildData || {}).filter(Boolean);
  if (!guilds.length) return { guilds: [] };
  const r = await gql(`query { reportData { ${guilds.map((x, i) => `r${i}: reports(guildID: ${x.id}, limit: 25) { total data { code title startTime endTime zone { name } owner { name } guild { name } } }`).join(' ')} } }`);
  const known = await load();
  return {
    guilds: guilds.map((x, i) => ({
      id: x.id, name: x.name, server: x.server?.name, region: x.server?.region?.slug,
      total: r.reportData['r' + i]?.total ?? 0,
      reports: (r.reportData['r' + i]?.data || []).map((rep) => ({
        code: rep.code, title: rep.title, startTime: rep.startTime, endTime: rep.endTime, zone: rep.zone?.name || null,
        owner: rep.owner?.name || null, guild: rep.guild?.name || null, saved: known.has(rep.code),
      })),
    })),
  };
}
