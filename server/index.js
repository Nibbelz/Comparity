// Comparity – lokaler Server ohne externe Abhängigkeiten.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config, hasWclCredentials } from './config.js';
import { rateLimit, apiInfo } from './wcl.js';
import { listLibrary, removeFromLibrary, searchGuildReports } from './library.js';
import { searchCharacters, bestLogs, indexGuild, indexReport, indexRankings, indexStats, FOREVER_SERVERS } from './characters.js';
import { saveLocalRotations, buildMergedRotations, getRotations } from './rotations.js';
import { fetchGithubSources } from './github.js';
import { resolveNames } from './names.js';
import {
  parseReportInput, getReportOverview, analyzeFight, getZones, getRankings, getCharacterParses, findPlayerInFight,
} from './reports.js';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
};

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

async function readBody(req, limit = 20e6) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error('Anfrage zu groß'), { status: 413 });
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

async function serveStatic(res, urlPath) {
  const rel = decodeURIComponent(urlPath === '/' ? '/index.html' : urlPath);
  const full = path.normalize(path.join(config.publicDir, rel));
  if (!full.startsWith(config.publicDir)) return send(res, 403, { error: 'verboten' });
  try {
    const data = await fs.readFile(full);
    send(res, 200, data, MIME[path.extname(full)] || 'application/octet-stream');
  } catch {
    send(res, 404, { error: 'nicht gefunden' });
  }
}

/** Reicht /forever/* an die lokale WoWSims-Instanz weiter (nur GET). */
async function proxyWowsims(req, res, urlPath, search) {
  try {
    const r = await fetch(config.wowsimsUrl + urlPath + search);
    const buf = Buffer.from(await r.arrayBuffer());
    res.writeHead(r.status, { 'content-type': r.headers.get('content-type') || 'application/octet-stream' });
    res.end(buf);
  } catch {
    send(res, 502, { error: `WoWSims unter ${config.wowsimsUrl} ist nicht erreichbar. Läuft die Sim?` });
  }
}

const routes = [];
const route = (method, pattern, handler) => routes.push({ method, re: new RegExp('^' + pattern + '$'), handler });

route('GET', '/api/status', async () => {
  const rot = await getRotations();
  let wowsims = false;
  try { wowsims = (await fetch(config.wowsimsUrl + '/forever/', { signal: AbortSignal.timeout(1500) })).ok; } catch { /* aus */ }
  return {
    credentials: hasWclCredentials(),
    wclSite: config.wclSiteUrl,
    wowsims: { url: config.wowsimsUrl, reachable: wowsims },
    rotations: rot ? { specs: rot.specs.length, count: rot.specs.reduce((n, s) => n + s.rotations.length, 0), meta: rot.meta, builtAt: rot.builtAt } : null,
    rateLimit,
    wclApi: apiInfo,
  };
});

route('GET', '/api/rotations', async () => (await getRotations()) || { specs: [] });

route('POST', '/api/rotations/local', async (req) => {
  const body = await readBody(req);
  if (!Array.isArray(body.specs)) throw Object.assign(new Error('Ungültige Daten'), { status: 400 });
  await saveLocalRotations(body);
  let githubError = null;
  try { await fetchGithubSources(); } catch (e) { githubError = e.message; }
  const merged = await buildMergedRotations();
  return { rotations: merged.specs.reduce((n, s) => n + s.rotations.length, 0), githubError };
});

route('POST', '/api/rotations/github', async () => {
  const src = await fetchGithubSources();
  const merged = await buildMergedRotations();
  return { files: Object.keys(src.files).length, commit: src.commit, rotations: merged.specs.reduce((n, s) => n + s.rotations.length, 0) };
});

route('GET', '/api/names', async (req, url) => {
  const keys = (url.searchParams.get('keys') || '').split(',').filter(Boolean);
  const n = await resolveNames(keys);
  return Object.fromEntries(keys.map((k) => [k, n[k] ?? null]));
});

route('GET', '/api/zones', async () => getZones());

route('GET', '/api/report', async (req, url) => {
  const p = parseReportInput(url.searchParams.get('q'));
  if (!p) throw Object.assign(new Error('Bitte einen Warcraft-Logs-Link oder einen 16-stelligen Berichtscode eingeben.'), { status: 400 });
  const overview = await getReportOverview(p.code, { refresh: url.searchParams.get('refresh') === '1' });
  return { ...overview, requestedFight: p.fight };
});

route('GET', '/api/report/([A-Za-z0-9]{16})/fight/(\\d+)', async (req, url, m) => analyzeFight(m[1], m[2]));

route('GET', '/api/report/([A-Za-z0-9]{16})/fight/(\\d+)/player/(\\d+)', async (req, url, m) => {
  const specKey = url.searchParams.get('spec');
  const rotation = url.searchParams.get('rotation');
  const r = await analyzeFight(m[1], m[2], {
    onlyPlayerId: m[3], detail: true, rotationOverride: specKey && rotation ? { specKey, rotation } : null,
  });
  if (!r.players.length) throw Object.assign(new Error('Spieler ist kein auswertbarer Damage Dealer in diesem Kampf.'), { status: 404 });
  return { report: r.report, fight: r.fight, ...r.players[0] };
});

route('GET', '/api/report/([A-Za-z0-9]{16})/fight/(\\d+)/find', async (req, url, m) => {
  const id = await findPlayerInFight(m[1], m[2], url.searchParams.get('name'));
  if (!id) throw Object.assign(new Error('Spieler nicht in diesem Kampf gefunden.'), { status: 404 });
  return { playerId: id };
});

route('GET', '/api/rankings', async (req, url) => getRankings({
  encounterId: url.searchParams.get('encounter'),
  className: url.searchParams.get('class'),
  specName: url.searchParams.get('spec'),
  page: url.searchParams.get('page') || 1,
  difficulty: url.searchParams.get('difficulty'),
}));

route('GET', '/api/character', async (req, url) => getCharacterParses({
  name: url.searchParams.get('name'),
  server: url.searchParams.get('server'),
  region: url.searchParams.get('region') || 'EU',
  encounterId: url.searchParams.get('encounter'),
}));

route('GET', '/api/characters/search', async (req, url) => searchCharacters({
  q: url.searchParams.get('q'),
  region: url.searchParams.get('region') || null,
  server: url.searchParams.get('server') || null,
}));
route('GET', '/api/characters/servers', async () => ({ servers: FOREVER_SERVERS, stats: await indexStats() }));
route('GET', '/api/characters/(\\d+)/best', async (req, url, m) => bestLogs(m[1], (await getZones()).featured, { refresh: url.searchParams.get('refresh') === '1' }));
route('POST', '/api/characters/(\\d+)/guild', async (req, url, m) => indexGuild(m[1]));
route('POST', '/api/characters/index-report', async (req, url) => {
  const p = parseReportInput(url.searchParams.get('q') || '');
  if (!p) { const e = new Error('Kein gültiger Berichtslink.'); e.status = 400; throw e; }
  return { added: await indexReport(p.code), stats: await indexStats() };
});

route('POST', '/api/characters/index-rankings', async (req, url) => indexRankings(url.searchParams.get('encounter')));

route('GET', '/api/library', async (req, url) => listLibrary(url.searchParams.get('q') || ''));
route('DELETE', '/api/library/([A-Za-z0-9]{16})', async (req, url, m) => removeFromLibrary(m[1]));
route('GET', '/api/library/guild', async (req, url) => searchGuildReports(url.searchParams.get('name'), url.searchParams.get('region') || null));

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/forever/')) return await proxyWowsims(req, res, url.pathname, url.search);
    if (url.pathname.startsWith('/api/')) {
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = url.pathname.match(r.re);
        if (m) return send(res, 200, await r.handler(req, url, m));
      }
      return send(res, 404, { error: 'Unbekannte API-Adresse' });
    }
    return await serveStatic(res, url.pathname);
  } catch (e) {
    if (!e.status) console.error(e);
    send(res, e.status || 500, { error: e.message || 'Unbekannter Fehler' });
  }
});

server.listen(config.port, '127.0.0.1', () => {
  console.log(`Comparity läuft auf http://localhost:${config.port}`);
  if (!hasWclCredentials()) console.log('Hinweis: Noch keine Warcraft-Logs-Zugangsdaten in .env eingetragen.');
});
