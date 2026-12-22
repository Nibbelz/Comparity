// Einstieg und Hash-Router.
import { api, esc, compareStore } from './lib.js';
import { renderStart, renderReport, renderFight, renderPlayer } from './views/report.js';
import { renderCompare } from './views/compare.js';
import { renderRankings } from './views/rankings.js';
import { renderPlayerSearch, renderCharacter } from './views/players.js';
import { renderRotations } from './views/rotations.js';

const view = document.getElementById('view');

function navActive(name) {
  document.querySelectorAll('nav a').forEach((a) => a.classList.toggle('active', a.dataset.nav === name));
}

function route() {
  const hash = location.hash.slice(1) || '/';
  const [pathPart, query = ''] = hash.split('?');
  const parts = pathPart.split('/').filter(Boolean);
  const params = new URLSearchParams(query);
  window.scrollTo(0, 0);

  if (parts[0] === 'r' && parts[1]) {
    navActive('bericht');
    if (parts[3]) return renderPlayer(view, parts[1], parts[2], parts[3], params);
    if (parts[2]) return renderFight(view, parts[1], parts[2]);
    return renderReport(view, parts[1]);
  }
  switch (parts[0]) {
    case 'vergleich': navActive('vergleich'); return renderCompare(view);
    case 'rankings': navActive('rankings'); return renderRankings(view, params);
    case 'spieler': navActive('spieler'); return parts[1] ? renderCharacter(view, parts[1], params) : renderPlayerSearch(view, params);
    case 'rotationen': navActive('rotationen'); return renderRotations(view, params);
    default: navActive('bericht'); return renderStart(view);
  }
}

function updateCompareCount() {
  const n = compareStore.list().length;
  const el = document.getElementById('cmp-count');
  el.hidden = !n;
  el.textContent = n;
}

const DISMISS_KEY = 'comparity.hideWclFallback';

async function status() {
  const dot = document.getElementById('status-dot');
  const banner = document.getElementById('banner');
  try {
    const s = await api('/api/status');
    const msgs = [];
    if (!s.credentials) msgs.push('Noch keine Warcraft-Logs-Zugangsdaten: Kopiere <code>.env.example</code> nach <code>.env</code>, trage <code>WCL_CLIENT_ID</code> und <code>WCL_CLIENT_SECRET</code> ein und starte die App neu.');
    // Wegklickbarer Hinweis: bleibt ausgeblendet, bis der Browser-Speicher gelöscht wird.
    const dismissable = [];
    if (s.wclApi?.fallback && localStorage.getItem(DISMISS_KEY) !== '1') dismissable.push(`Hinweis: ${esc(s.wclApi.reason)}`);
    if (!s.rotations || !s.rotations.count) {
      msgs.push(s.wowsims.reachable
        ? 'Es sind noch keine Rotationen geladen. <a href="/extract.html?auto">Jetzt aus der lokalen Sim auslesen</a>.'
        : `Es sind noch keine Rotationen geladen, und WoWSims ist unter <code>${esc(s.wowsims.url)}</code> nicht erreichbar. Starte die Sim und öffne dann <a href="/extract.html?auto">Rotationen auslesen</a>.`);
    }
    banner.innerHTML = msgs.map((m) => `<div class="banner">${m}</div>`).join('')
      + dismissable.map((m) => `<div class="banner dismissable"><span>${m}</span><button class="banner-close" title="Hinweis ausblenden" aria-label="Hinweis ausblenden">×</button></div>`).join('');
    banner.querySelectorAll('.banner-close').forEach((b) => b.addEventListener('click', () => {
      localStorage.setItem(DISMISS_KEY, '1');
      b.closest('.banner').remove();
    }));
    dot.className = 'status-dot ' + (msgs.length ? 'warn' : 'ok');
    const rl = s.rateLimit?.limitPerHour ? ` · API-Punkte diese Stunde: ${Math.round(s.rateLimit.pointsSpentThisHour)} von ${s.rateLimit.limitPerHour}` : '';
    dot.title = `Warcraft Logs: ${s.credentials ? (s.wclApi?.fallback ? 'eingerichtet (über www.warcraftlogs.com, Forever-Opt-in fehlt)' : 'eingerichtet') : 'fehlt'} · Rotationen: ${s.rotations?.count || 0} · WoWSims: ${s.wowsims.reachable ? 'erreichbar' : 'nicht erreichbar'}${rl}`;
  } catch {
    dot.className = 'status-dot warn';
    banner.innerHTML = '<div class="banner">Der Comparity-Server antwortet nicht. Läuft <code>npm start</code>?</div>';
  }
}

window.addEventListener('hashchange', route);
window.addEventListener('compare-changed', updateCompareCount);
window.addEventListener('storage', updateCompareCount);
updateCompareCount();
status();
route();
