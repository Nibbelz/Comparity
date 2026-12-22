// Spieldaten aus WoWSims Forever (MIT): Abklingzeiten, GCD, Laufzeiten, Kosten und Talente der Klassenzauber.
// Liegt kompakt in data/spell-data.json; neu laden mit „npm run github“.
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { config } from './config.js';

const file = path.join(config.dataDir, 'spell-data.json');
export const SPELL_STORE_PATH = 'assets/db_inputs/spell_store_inputs.json'; // gzip trotz Endung .json

const AURA_ADD_FLAT = 107;
const AURA_ADD_PCT = 108;
const MOD_COOLDOWN = 11;
const ATTR_ONLY_STEALTHED = 0x20000;

/** Verdichtet den Zauberspeicher der Sim auf das, was die Auswertung braucht. */
export function buildSpellData(store, source = {}) {
  const talents = {};
  const cdMods = []; // Talente, die Abklingzeiten verändern
  for (const n of store.TraitNodes) {
    (talents[n.Class] ||= {})[n.DefinitionID] = [n.SpellID, n.MaxRanks];
    for (const e of store.Effects[n.SpellID] || []) {
      if (![AURA_ADD_FLAT, AURA_ADD_PCT].includes(e.Aura) || e.Misc !== MOD_COOLDOWN) continue;
      const points = store.TraitPoints[n.DefinitionID]?.[e.Index];
      const ranks = Array.from({ length: n.MaxRanks }, (_, i) => points?.[i + 1] ?? e.BasePoints);
      cdMods.push({ cls: n.Class, talent: n.SpellID, mask: e.ClassFlags.Mask, type: e.Aura === AURA_ADD_PCT ? 'pct' : 'flat', ranks });
    }
  }
  const spells = {};
  for (const [cls, ids] of Object.entries(store.SpellDataGroupRoots)) {
    for (const id of ids || []) {
      const cd = store.Cooldowns[id] || {};
      const s = { gcd: (cd.GCDMs || 0) / 1000 };
      if (cd.CooldownMs) s.cd = cd.CooldownMs / 1000;
      if (cd.CategoryCooldownMs) { s.shared = cd.CategoryCooldownMs / 1000; s.cat = store.Categories[id]?.Category || 0; }
      if (((store.Misc[id]?.Attr?.[0] || 0) & ATTR_ONLY_STEALTHED) !== 0) s.stealth = true;
      const dur = store.Misc[id]?.DurationMs;
      if (dur > 0) s.dur = dur / 1000;
      const p = (store.Powers[id] || [])[0];
      if (p?.Cost) s.cost = [p.Type, p.Type === 1 ? p.Cost / 10 : p.Cost]; // Wut steht in Zehnteln
      const mask = store.ClassOptions[id]?.Mask;
      if (mask && (s.cd || s.shared)) {
        const mods = cdMods.filter((m) => m.cls === cls && m.mask.some((x, i) => ((x & mask[i]) >>> 0) !== 0));
        if (mods.length) s.mods = mods.map((m) => [m.talent, m.type, m.ranks]);
      }
      spells[id] = s;
    }
  }
  return { ...source, build: store.Builds?.shared || null, spells, talents };
}

export async function saveSpellData(gz, source) {
  const data = buildSpellData(JSON.parse(zlib.gunzipSync(gz)), source);
  await fs.mkdir(config.dataDir, { recursive: true });
  await fs.writeFile(file, JSON.stringify(data));
  cached = data;
  return data;
}

let cached = null;
/** Spieldaten oder null, wenn die Datei fehlt (dann schätzt die Auswertung wie früher aus dem Log). */
export async function loadSpellData() {
  if (cached) return cached;
  try { cached = JSON.parse(await fs.readFile(file, 'utf8')); } catch { return null; }
  return cached;
}

/*
 * Warcraft Logs nennt Talente mit einer anderen ID als die Sim. Der Abstand ist fest: 4801, bei später
 * ergänzten Talenten 4754; einzelne Nachzügler stehen in der Tabelle. Geprüft an 496 Spielerkämpfen:
 * kein Rang über dem Maximum.
 */
const LATE_TALENTS = {
  133482: 138268, 137214: 141974, 140697: 145370, 141188: 145859, 141191: 145863,
  141289: 145958, 141292: 145961, 141295: 145964, 141297: 145965, 141298: 145966,
};

/**
 * Talente eines Spielers aus dem combatantinfo-Event.
 * @returns {{ ranks: Map<number, number>, classTalents: Set<number>, complete: boolean } | null}
 */
export function readTalents(talentTree, className, data) {
  const defs = data?.talents?.[String(className || '').toLowerCase()];
  if (!defs || !talentTree?.length) return null;
  const ranks = new Map();
  let complete = true;
  for (const t of talentTree) {
    const candidates = [t.id + 4801, LATE_TALENTS[t.id], t.id >= 137800 && t.id < 137900 ? t.id + 4754 : null];
    const def = candidates.map((c) => defs[c]).find((d) => d && t.rank <= d[1]);
    if (def) ranks.set(def[0], t.rank); else complete = false;
  }
  return { ranks, classTalents: new Set(Object.values(defs).map((d) => d[0])), complete };
}

/** Abklingzeiten eines Zaubers mit den Talenten des Spielers: { own, shared, cat } in Sekunden. */
export function cooldownsWithTalents(spell, talents) {
  let own = spell.cd || 0;
  let shared = spell.shared || 0;
  for (const type of ['flat', 'pct']) {
    for (const [talent, t, ranks] of spell.mods || []) {
      const rank = talents?.ranks.get(talent) || 0;
      if (t !== type || !rank) continue;
      const v = ranks[Math.min(rank, ranks.length) - 1];
      const apply = (x) => (x ? Math.max(0, type === 'flat' ? x + v / 1000 : x * (1 + v / 100)) : 0);
      own = apply(own);
      shared = apply(shared);
    }
  }
  return { own, shared, cat: spell.cat || 0 };
}
