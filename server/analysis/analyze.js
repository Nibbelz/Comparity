// Kennzahlen und Rotationsabgleich für einen Spieler in einem Kampf.
import { normName, isAutoAttack } from './timeline.js';
import { AplEvaluator, aplSpellIds, aplAuraRefs } from './apl-eval.js';
import { readTalents } from '../spelldata.js';
import { idKey } from '../../public/shared/apl-text.js';

const CONSUMABLE_RE = /potion|rune|thistle tea|elixir|flask|healthstone|mana ruby|mana citrine|mana jade|mana agate|sapper|dynamite|bomb/i;

/** Schätzt Abklingzeiten aus den Abständen zwischen Casts (über alle übergebenen Zeitleisten). */
export function estimateCooldowns(timelines, gcd = 1.5) {
  const minGap = new Map();
  const count = new Map();
  for (const tl of timelines) {
    const byName = new Map();
    for (const c of tl.casts) {
      const k = normName(c.name) || 'id' + c.id;
      if (!byName.has(k)) byName.set(k, []);
      byName.get(k).push(c.t);
    }
    for (const [k, ts] of byName) {
      count.set(k, (count.get(k) || 0) + ts.length);
      for (let i = 1; i < ts.length; i++) {
        const g = ts[i] - ts[i - 1];
        if (!minGap.has(k) || g < minGap.get(k)) minGap.set(k, g);
      }
    }
  }
  const cds = new Map();
  for (const [k, n] of count) {
    if (!minGap.has(k)) { cds.set(k, null); continue; }
    const g = minGap.get(k);
    cds.set(k, g <= Math.max(4, gcd * 2.5) ? 0 : Math.floor(g));
  }
  return cds;
}

// Bekannte Fähigkeiten ohne globale Abklingzeit (Classic). Weitere erkennt detectOffGcd aus dem Log.
const KNOWN_OFF_GCD = [
  'Heroic Strike', 'Cleave', 'Maul', 'Raptor Strike', 'Bloodrage', 'Berserker Rage', 'Arcane Power', 'Presence of Mind',
  'Combustion', 'Cold Snap', 'Inner Focus', "Nature's Swiftness", 'Elemental Mastery', 'Blood Fury', 'Berserking',
  'Judgement', 'Battle Stance', 'Berserker Stance', 'Defensive Stance', 'Kick', 'Pummel', 'Shield Bash', 'Counterspell', 'Feign Death',
].map(normName);

/**
 * Erkennt Fähigkeiten ohne GCD: Nach einem GCD-Zauber kann frühestens nach ~1 s der nächste
 * GCD-Zauber folgen. Folgt auf eine Fähigkeit oft schneller ein weiterer Cast, blockiert sie den GCD nicht.
 */
export function detectOffGcd(timelines, gcd = 1.5) {
  const off = new Set(KNOWN_OFF_GCD);
  const threshold = gcd * 0.6;
  const relevant = (c) => c.name && !isAutoAttack(c.name) && !CONSUMABLE_RE.test(c.name);
  // Schrittweise: immer nur die eindeutigste Fähigkeit aufnehmen, dann neu zählen.
  // (Folgt auf A sofort B, ist B GCD-frei.)
  for (let pass = 0; pass < 8; pass++) {
    const stats = new Map();
    for (const tl of timelines) {
      const casts = tl.casts.filter(relevant);
      for (let i = 0; i < casts.length; i++) {
        const k = normName(casts[i].name);
        if (off.has(k)) continue;
        // Kommt dieser Cast, während der GCD des vorigen GCD-Zaubers noch läuft, ist er selbst GCD-frei.
        let prev = null;
        for (let j = i - 1; j >= 0; j--) { const n = normName(casts[j].name); if (!off.has(n) && n !== k) { prev = casts[j]; break; } }
        if (!prev) continue;
        const s = stats.get(k) || { n: 0, quick: 0 };
        s.n++;
        if (casts[i].t - prev.t < threshold) s.quick++;
        stats.set(k, s);
      }
    }
    let best = null;
    for (const [k, s] of stats) {
      const ratio = s.quick / s.n;
      if (s.n >= 3 && ratio > 0.35 && (!best || ratio > best.ratio)) best = { k, ratio };
    }
    if (!best) break;
    off.add(best.k);
  }
  return off;
}


export function makeNameOf(rotation, abilityNames, globalNames) {
  return (id) => {
    if (!id) return null;
    if (id.spellId != null && abilityNames.has(id.spellId)) return abilityNames.get(id.spellId);
    if (id.itemId != null && abilityNames.has(id.itemId)) return abilityNames.get(id.itemId);
    const k = idKey(id);
    return rotation.names?.[k] || globalNames?.[k] || null;
  };
}

/** Wählt die passendste Rotation einer Spec anhand der benutzten Zauber. */
export function pickRotation(specs, tl, wclSpec, globalNames) {
  const castNames = new Map();
  for (const c of tl.casts) {
    if (isAutoAttack(c.name)) continue;
    const k = normName(c.name);
    castNames.set(k, (castNames.get(k) || 0) + 1);
  }
  const total = [...castNames.values()].reduce((a, b) => a + b, 0) || 1;
  let best = null;
  for (const spec of specs) {
    for (const rot of spec.rotations) {
      const nameOf = makeNameOf(rot, tl.abilityNames, globalNames);
      const keys = new Set(aplSpellIds(rot.apl).map((id) => normName(nameOf(id)) || 'id' + id.spellId));
      let covered = 0;
      for (const [k, n] of castNames) if (keys.has(k)) covered += n;
      const used = [...keys].filter((k) => castNames.has(k)).length;
      let score = covered / total + (keys.size ? used / keys.size : 0) * 0.5;
      const hint = spec.rotationHints && wclSpec ? spec.rotationHints[wclSpec] : null;
      if (hint && hint === rot.name) score += 0.15;
      if (!best || score > best.score) best = { spec, rotation: rot, score };
    }
  }
  return best;
}

/** Zeitabschnitte, in denen der Spieler tot war: vom Tod bis zum ersten eigenen Cast danach oder bis Kampfende. */
export function deadIntervals(tl, deaths = []) {
  const out = [];
  for (const { t } of [...deaths].sort((a, b) => a.t - b.t)) {
    if (t < 0 || t >= tl.duration || (out.length && t < out.at(-1)[1])) continue;
    const back = tl.casts.find((c) => c.t > t + 0.5);
    out.push([t, back ? back.t : tl.duration]);
  }
  return out;
}

const overlap = (a, b, list) => list.reduce((s, [x, y]) => s + Math.max(0, Math.min(b, y) - Math.max(a, x)), 0);

/** Ergänzt die GCD-freien Fähigkeiten um das, was die Spieldaten sicher wissen. */
function offGcdFor(tl, base, spells) {
  const off = new Set(base);
  const onGcd = new Map();
  for (const c of tl.casts) {
    const d = spells[c.id];
    if (d && c.name) onGcd.set(normName(c.name), onGcd.get(normName(c.name)) || d.gcd > 0);
  }
  for (const [k, on] of onGcd) if (on) off.delete(k); else off.add(k);
  return off;
}

/** Anteil der Lebenszeit, in dem gewirkt wurde oder der GCD lief. Fähigkeiten ohne GCD zählen nicht. */
function activeTime(tl, gcd, offGcd, spells, dead, alive) {
  const iv = tl.casts
    .filter((c) => !isAutoAttack(c.name) && !CONSUMABLE_RE.test(c.name || '') && !offGcd.has(normName(c.name)))
    .map((c) => [c.t, Math.min(tl.duration, Math.max(c.end, c.t + (spells[c.id]?.gcd || gcd)))])
    .sort((a, b) => a[0] - b[0]);
  let sum = 0;
  let cur = null;
  for (const [s, e] of iv) {
    if (!cur || s > cur[1]) { if (cur) sum += cur[1] - cur[0] - overlap(...cur, dead); cur = [s, e]; } else cur[1] = Math.max(cur[1], e);
  }
  if (cur) sum += cur[1] - cur[0] - overlap(...cur, dead);
  return Math.max(0, Math.min(1, sum / alive));
}

/**
 * @returns Analyseergebnis eines Spielers
 */
export function analyzePlayer({ tl, spec, rotation, cooldowns, offGcd: classOffGcd, damageDone, globalNames, deaths = [], spellData = null }) {
  const spells = spellData?.spells || {};
  const talents = readTalents(tl.combatant?.talentTree, spec.wclClass || spec.className, spellData);
  const offGcd = offGcdFor(tl, classOffGcd || detectOffGcd([tl], spec.gcd), spells);
  const dead = deadIntervals(tl, deaths);
  const alive = Math.max(1, tl.duration - overlap(0, tl.duration, dead));
  const nameOf = makeNameOf(rotation, tl.abilityNames, globalNames);
  const ev = new AplEvaluator(tl, rotation.apl, { nameOf, cooldowns, offGcd, gcd: spec.gcd, spells, talents });
  const minutes = tl.duration / 60;

  // Rotationsabgleich
  const aplIds = aplSpellIds(rotation.apl);
  const aplKeys = new Map();
  for (const id of aplIds) aplKeys.set(ev.key(id), id);
  const decisions = [];
  const unknownNodes = new Map();
  const rowHits = new Array((rotation.apl.priorityList || []).length).fill(0);
  let ok = 0; let bad = 0; let unclear = 0; let outside = 0;
  // Zurückgehaltene große Abklingzeiten: Schlüssel -> { name, since, seconds, episodes }
  const heldMap = new Map();
  for (const c of tl.casts) {
    if (isAutoAttack(c.name)) continue;
    const k = normName(c.name) || 'id' + c.id;
    const h = heldMap.get(k);
    if (h && h.since != null) { h.seconds += c.t - h.since - overlap(h.since, c.t, dead); h.since = null; }
    if (!aplKeys.has(k)) { outside++; decisions.push({ t: c.t, cast: c.name || `Zauber ${c.id}`, castId: c.id, status: 'außerhalb' }); continue; }
    const d = ev.decide(c);
    const missed = [...(d.held || [])];
    if (d.status === 'abweichung' && d.expected && !d.offGcd) missed.push({ id: d.expected, kind: 'repeat' });
    for (const x of missed) {
      const hk = ev.key(x.id);
      if (!heldMap.has(hk)) heldMap.set(hk, { name: nameOf(x.id) || hk, kind: x.kind, since: null, seconds: 0, episodes: 0 });
      const e = heldMap.get(hk);
      if (e.since == null) { e.since = c.t; e.episodes++; }
    }
    if (d.status === 'unklar') for (const u of d.unknown || []) unknownNodes.set(u, (unknownNodes.get(u) || 0) + 1);
    if (d.status === 'ok') ok++; else if (d.status === 'abweichung') bad++; else unclear++;
    if (d.status === 'ok' && d.row != null) rowHits[d.row]++;
    const expId = d.expected;
    let rankNote = null;
    if (d.status === 'ok' && expId?.spellId != null && expId.spellId !== c.id) rankNote = 'anderer Rang als in der Rotation';
    decisions.push({
      t: c.t,
      cast: c.name || `Zauber ${c.id}`,
      castId: c.id,
      status: d.status,
      expected: expId ? (nameOf(expId) || `Zauber ${expId.spellId}`) : null,
      expectedId: expId?.spellId ?? null,
      row: d.row,
      unsure: d.unsure,
      offGcd: Boolean(d.offGcd),
      reason: d.reason || null,
      held: (d.held || []).filter((x) => x.kind === 'cd').map((x) => nameOf(x.id) || `Zauber ${x.id.spellId}`),
      stillMissing: (d.held || []).filter((x) => x.kind === 'repeat').map((x) => nameOf(x.id) || `Zauber ${x.id.spellId}`),
      rankNote,
    });
  }
  for (const e of heldMap.values()) if (e.since != null) { e.seconds += tl.duration - e.since - overlap(e.since, tl.duration, dead); e.since = null; }
  // Zurückgehaltene große Abklingzeiten und versäumte Zauber (Zeit, bis sie nachgeholt wurden)
  const heldCooldowns = [...heldMap.values()].filter((e) => e.kind === 'cd' && e.seconds >= 3)
    .map(({ name, seconds, episodes }) => ({ name, seconds, episodes })).sort((a, b) => b.seconds - a.seconds);
  const missedSpells = [...heldMap.values()].filter((e) => e.kind === 'repeat' && e.seconds >= 1)
    .map(({ name, seconds, episodes }) => ({ name, seconds, episodes })).sort((a, b) => b.seconds - a.seconds);
  const judged = ok + bad;

  // Casts pro Fähigkeit
  const castTable = new Map();
  const usedKeys = new Set();
  for (const c of tl.casts) {
    if (isAutoAttack(c.name)) continue;
    const name = c.name || `Zauber ${c.id}`;
    // Eine Zeile pro Zauber und Rang (Shred Rang 4 und Rang 5 getrennt); für die Rotation zählt der Zauber ohne Rang
    const k = normName(name) || 'id' + c.id;
    usedKeys.add(k);
    if (!castTable.has(name)) castTable.set(name, { name, ids: new Set(), count: 0, inRotation: aplKeys.has(k) });
    const row = castTable.get(name);
    row.count++;
    row.ids.add(c.id);
  }
  const casts = [...castTable.values()]
    .map((r) => ({ name: r.name, ids: [...r.ids], count: r.count, cpm: r.count / minutes, inRotation: r.inRotation }))
    .sort((a, b) => b.count - a.count);

  // Nie benutzte Rotationszauber
  const neverUsed = [];
  for (const [k, id] of aplKeys) if (!usedKeys.has(k)) neverUsed.push(nameOf(id) || `Zauber ${id.spellId}`);

  // DoT- und Buff-Laufzeiten
  const refs = aplAuraRefs(rotation.apl);
  const dotUptimes = [];
  const seenDot = new Set();
  for (const id of [...refs.dots, ...aplIds]) {
    const k = ev.key(id);
    if (seenDot.has(k)) continue;
    const maps = ev.dotMaps(id);
    if (!maps.length) continue;
    seenDot.add(k);
    let up = 0;
    for (const m of maps) {
      const tr = m.get(tl.primaryTarget);
      if (tr) up = Math.max(up, tr.uptime(0, tl.duration));
    }
    dotUptimes.push({ name: nameOf(id) || k, uptime: up / tl.duration });
  }
  const auraUptimes = [];
  const seenAura = new Set();
  for (const id of refs.auras) {
    const k = ev.key(id);
    if (seenAura.has(k)) continue;
    seenAura.add(k);
    const tracks = ev.auraTracks(id);
    if (!tracks.length) continue;
    const up = Math.max(...tracks.map((tr) => tr.uptime(0, tl.duration)));
    auraUptimes.push({ name: nameOf(id) || k, uptime: up / tl.duration, applications: tracks.reduce((n, tr) => n + tr.list.length, 0) });
  }

  // Verbrauchsgüter
  const consumables = casts.filter((c) => CONSUMABLE_RE.test(c.name)).map((c) => ({ name: c.name, count: c.count }));

  const damage = damageDone ?? tl.damageTotal;
  return {
    spec: { key: spec.key, label: spec.label },
    rotation: rotation.name,
    duration: tl.duration,
    damage,
    dps: damage / tl.duration,
    aliveTime: alive,
    activeTime: activeTime(tl, spec.gcd, offGcd, spells, dead, alive),
    talentsKnown: Boolean(talents?.complete),
    rotationScore: judged ? ok / judged : null,
    counts: { ok, abweichung: bad, unklar: unclear, außerhalb: outside },
    rowHits,
    heldCooldowns,
    missedSpells,
    unknownNodes: [...unknownNodes.entries()].sort((a, b) => b[1] - a[1]).map(([node, count]) => ({ node, count })),
    casts,
    neverUsed,
    dotUptimes,
    auraUptimes,
    consumables,
    decisions,
  };
}
