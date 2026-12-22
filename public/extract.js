// Läuft im Browser. Lädt die gebauten WoWSims-Module über den Proxy /forever/ und liest
// die Rotations-Presets aller DPS-Specs aus. Die Dateinamen der Module ändern sich mit jedem
// Build, deshalb wird alles dynamisch gesucht.

const DPS = [
  'balance-druid-sim-ui', 'feral-druid-sim-ui', 'hunter-sim-ui', 'mage-sim-ui',
  'retribution-paladin-sim-ui', 'priest-sim-ui', 'rogue-sim-ui', 'elemental-shaman-sim-ui',
  'enhancement-shaman-sim-ui', 'warlock-sim-ui', 'dps-warrior-sim-ui',
];

const logEl = document.getElementById('log');
const log = (msg) => { logEl.textContent += msg + '\n'; };

async function text(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.text();
}

async function crawlChunks() {
  const html = await text('/forever/druid/balance/');
  const entry = html.match(/src="\/forever\/bundle\/([^"]+\.js)"/);
  if (!entry) throw new Error('Einstiegsdatei der Sim nicht gefunden. Läuft WoWSims?');
  const seen = new Map();
  const queue = [entry[1]];
  while (queue.length) {
    const f = queue.shift();
    if (seen.has(f)) continue;
    const t = await text('/forever/bundle/' + f);
    seen.set(f, t);
    for (const m of t.matchAll(/["'`]\.\/([\w\-]+\.(?:chunk|entry)\.js)["'`]/g)) queue.push(m[1]);
  }
  return seen;
}

async function findMessageType(chunks, typeName) {
  for (const [f, t] of chunks) {
    if (!t.includes(typeName)) continue;
    const mod = await import('/forever/bundle/' + f);
    for (const v of Object.values(mod)) {
      if (v && typeof v === 'object' && v.typeName === typeName && typeof v.toJson === 'function') return v;
    }
  }
  return null;
}

async function run() {
  logEl.textContent = '';
  const btn = document.getElementById('run');
  btn.disabled = true;
  try {
    log('Suche Module der Sim …');
    const chunks = await crawlChunks();
    log(`${chunks.size} Module gefunden.`);

    let commit = null;
    let game = null;
    for (const t of chunks.values()) {
      commit ??= t.match(/commit:\s*["'`]([0-9a-f]{7,40})["'`]/)?.[1] ?? null;
      game ??= t.match(/gameVersion:\s*["'`]([\d.]+)["'`]/)?.[1] ?? null;
    }

    const APLRotation = await findMessageType(chunks, 'proto.APLRotation');
    if (!APLRotation) throw new Error('Typ proto.APLRotation nicht gefunden.');

    const specs = [];
    for (const [f, t] of chunks) {
      if (!f.startsWith('spec-') || !t.includes('presets')) continue;
      let cfg;
      try {
        cfg = (await import('/forever/bundle/' + f)).default;
      } catch (e) {
        log(`  ${f}: konnte nicht geladen werden (${e.message})`);
        continue;
      }
      if (!cfg || !cfg.className || !cfg.presets) continue;
      if (!DPS.includes(cfg.className)) {
        log(`  ${cfg.className}: übersprungen (kein Damage Dealer)`);
        continue;
      }
      const rotations = [];
      for (const r of cfg.presets.rotations || []) {
        const msg = r.rotation?.rotation;
        if (!msg) continue;
        const json = APLRotation.toJson(msg);
        if (json.type && json.type !== 'TypeAPL') {
          log(`  ${cfg.className} / ${r.name}: übersprungen (Typ ${json.type}, keine APL)`);
          continue;
        }
        rotations.push({ name: r.name, apl: json });
      }
      const talents = (cfg.presets.talents || []).map((x) => ({ name: x.name, talentsString: x.data?.talentsString || null }));
      const builds = (cfg.presets.builds || []).map((b) => ({ name: b.name }));
      specs.push({ specId: cfg.spec, className: cfg.className, rotations, talents, builds });
      log(`  ${cfg.className}: ${rotations.length} Rotation(en)`);
    }

    log('Lade Namensdatenbank der Sim …');
    const simNames = {};
    try {
      const db = await (await fetch('/forever/assets/database/db.json')).json();
      for (const s of db.spellIcons || []) if (s.name) simNames['s:' + s.id] = s.name;
      for (const i of [...(db.items || []), ...(db.consumables || []), ...(db.itemIcons || [])]) if (i.name) simNames['i:' + i.id] = i.name;
      log(`  ${Object.keys(simNames).length} Namen gefunden.`);
    } catch (e) {
      log('  Datenbank nicht lesbar: ' + e.message);
    }

    log('Speichere …');
    const res = await fetch('/api/rotations/local', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ extractedAt: new Date().toISOString(), commit, game, specs, simNames }),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || 'Speichern fehlgeschlagen');
    log(`Fertig: ${body.rotations} Rotationen gespeichert und mit GitHub zusammengeführt.`);
    if (body.githubError) log('Hinweis GitHub: ' + body.githubError);
  } catch (e) {
    log('FEHLER: ' + e.message);
  } finally {
    btn.disabled = false;
  }
}

document.getElementById('run').addEventListener('click', run);
if (new URLSearchParams(location.search).has('auto')) run();
