// Warcraft Logs API v2 (GraphQL) mit Client-Credentials und Festplatten-Cache.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { config, hasWclCredentials } from './config.js';

let token = null; // { value, expiresAt }
export const rateLimit = { pointsSpentThisHour: null, limitPerHour: null, pointsResetIn: null, databaseLimitPerHour: null, databasePointsSpentThisHour: null };

// Der Forever-Endpunkt verlangt ein Opt-in im Profil. Bis dahin liefert der allgemeine
// Endpunkt dieselben Forever-Berichte und -Rankings; die App weicht dann automatisch aus.
const FALLBACK_API = 'https://www.warcraftlogs.com';
export const apiInfo = { base: config.wclSiteUrl, fallback: false, reason: null };

async function getToken() {
  if (token && token.expiresAt > Date.now() + 60_000) return token.value;
  if (!hasWclCredentials()) {
    const e = new Error('Keine Warcraft-Logs-Zugangsdaten. Trage WCL_CLIENT_ID und WCL_CLIENT_SECRET in die Datei .env ein und starte die App neu.');
    e.status = 400;
    throw e;
  }
  const basic = Buffer.from(`${config.wclClientId}:${config.wclClientSecret}`).toString('base64');
  const r = await fetch(config.wclTokenUrl, {
    method: 'POST',
    headers: { authorization: `Basic ${basic}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
  });
  if (!r.ok) {
    const e = new Error(`Anmeldung bei Warcraft Logs fehlgeschlagen (HTTP ${r.status}). Stimmen Client ID und Secret?`);
    e.status = 502;
    throw e;
  }
  const j = await r.json();
  token = { value: j.access_token, expiresAt: Date.now() + (j.expires_in || 3600) * 1000 };
  return token.value;
}

function cacheFile(query, variables) {
  const h = crypto.createHash('sha1').update(query).update(JSON.stringify(variables || {})).digest('hex');
  return path.join(config.cacheDir, 'wcl', h.slice(0, 2), h + '.json');
}

/**
 * Führt eine GraphQL-Abfrage aus. Mit cache=true wird das Ergebnis dauerhaft gespeichert
 * (für Berichtsdaten, die sich nicht mehr ändern).
 */
export async function gql(query, variables = {}, { cache = false, partial = false } = {}) {
  const cf = cacheFile(query, variables);
  if (cache) {
    try {
      return JSON.parse(await fs.readFile(cf, 'utf8'));
    } catch { /* nicht im Cache */ }
  }
  const t = await getToken();
  const fullQuery = query.includes('rateLimitData') ? query : query.replace(/\}\s*$/, ' rateLimitData { pointsSpentThisHour limitPerHour pointsResetIn databaseLimitPerHour databasePointsSpentThisHour } }');
  const r = await fetch(`${apiInfo.base}/api/v2/client`, {
    method: 'POST',
    headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ query: fullQuery, variables }),
  });
  const text = await r.text();
  let j;
  try { j = JSON.parse(text); } catch {
    const e = new Error(`Warcraft Logs antwortet nicht mit JSON (HTTP ${r.status}).`);
    e.status = 502;
    throw e;
  }
  if (r.status === 429) {
    const e = new Error('Warcraft-Logs-Limit für diese Stunde erreicht. Bitte später erneut versuchen.');
    e.status = 429;
    throw e;
  }
  if (!r.ok && !j.errors?.length) {
    const msg = j.error || j.message || `HTTP ${r.status}`;
    if (/opted into/i.test(msg) && apiInfo.base !== FALLBACK_API) {
      apiInfo.base = FALLBACK_API;
      apiInfo.fallback = true;
      apiInfo.reason = `Der Forever-API-Zugang ist noch nicht freigeschaltet (Opt-in unter ${config.wclSiteUrl}/profile). Die App nutzt solange ${FALLBACK_API}.`;
      console.warn('[wcl] ' + apiInfo.reason);
      return gql(query, variables, { cache, partial });
    }
    const e = new Error(/opted into/i.test(msg)
      ? `Warcraft Logs: Dein API-Client ist für WoW Forever noch nicht freigeschaltet. Öffne ${config.wclSiteUrl}/profile, stimme dort den neuen API-Limits zu (Opt-in) und versuche es erneut.`
      : `Warcraft Logs: ${msg}`);
    e.status = r.status === 401 ? 403 : r.status;
    throw e;
  }
  // partial: Teilantwort behalten, wenn nur einzelne Felder fehlschlagen (z. B. Zone ohne Rankings)
  if (j.data?.rateLimitData) Object.assign(rateLimit, j.data.rateLimitData);
  // Nur „keine Rankings für diese Zone“ ist bei Teilantworten harmlos, alles andere ist ein echter Fehler
  const harmless = (m) => /unable to load rankings data/i.test(m);
  if (j.errors?.length && !(partial && j.data && j.errors.every((x) => harmless(x.message)))) {
    const msgs = j.errors.map((x) => x.message);
    if (msgs.some((m) => /database points remaining/i.test(m))) {
      const min = rateLimit.pointsResetIn != null ? Math.max(1, Math.ceil(rateLimit.pointsResetIn / 60)) : null;
      const e = new Error(`Warcraft Logs: Das stündliche Kontingent für Ranking-Abfragen ist aufgebraucht (${rateLimit.databaseLimitPerHour || 250} Datenbank-Punkte pro Stunde).`
        + (min ? ` Wieder verfügbar in etwa ${min} Minute${min === 1 ? '' : 'n'}.` : ' Bitte später erneut versuchen.')
        + ' Bereits geladene Ergebnisse bleiben im Zwischenspeicher.');
      e.status = 429;
      throw e;
    }
    const e = new Error('Warcraft Logs: ' + msgs.join('; '));
    e.status = r.status >= 400 ? r.status : 502;
    throw e;
  }
  const data = j.data;
  if (data) delete data.rateLimitData;
  if (cache && data) {
    await fs.mkdir(path.dirname(cf), { recursive: true });
    await fs.writeFile(cf, JSON.stringify(data));
  }
  return data;
}
