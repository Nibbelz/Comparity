// Baut aus den Warcraft-Logs-Events eines Spielers eine Zeitleiste: Zauber, Buffs, DoTs,
// Ressourcen, Zielleben und Ziele. Alle Zeiten in Sekunden ab Kampfbeginn.

// Vergleichsname: Kleinbuchstaben ohne Sonderzeichen und ohne Rang-Zusatz („Incinerate (Rank 3)“ → „incinerate“).
export const normName = (s) => String(s || '').toLowerCase().replace(/\s*\((rank|rang)\s*\d+\)\s*$/, '').replace(/[^a-z0-9]+/g, '');

const AUTO_ATTACKS = new Set(['melee', 'autoshot', 'shoot', 'attack', 'autoattack']);
export const isAutoAttack = (name) => AUTO_ATTACKS.has(normName(name));

function tKey(e) {
  return `${e.targetID}.${e.targetInstance || 0}`;
}

class IntervalTrack {
  constructor() { this.list = []; this.open = null; }
  apply(t, stacks = 1) {
    if (this.open) { this.open.applies.push(t); this.open.stacks.push({ t, n: stacks }); return; }
    this.open = { start: t, end: null, applies: [t], stacks: [{ t, n: stacks }] };
    this.list.push(this.open);
  }
  refresh(t) {
    if (!this.open) this.apply(t); else this.open.applies.push(t);
  }
  stack(t, n) {
    if (!this.open) this.apply(t, n); else this.open.stacks.push({ t, n });
  }
  remove(t) {
    if (!this.open) {
      // War schon vor dem Pull aktiv
      const iv = { start: 0, end: t, applies: [0], stacks: [{ t: 0, n: 1 }] };
      this.list.push(iv);
      this.list.sort((a, b) => a.start - b.start);
      return;
    }
    this.open.end = t;
    this.open = null;
  }
  close(end) {
    if (this.open) { this.open.end = end; this.open.openAtEnd = true; this.open = null; }
  }
  at(t) {
    for (const iv of this.list) if (iv.start <= t && t < iv.end) return iv;
    return null;
  }
  uptime(from, to) {
    let sum = 0;
    for (const iv of this.list) sum += Math.max(0, Math.min(iv.end, to) - Math.max(iv.start, from));
    return sum;
  }
  everSeen() { return this.list.length > 0; }
}

export function stacksAt(iv, t) {
  if (!iv) return 0;
  let n = 1;
  for (const s of iv.stacks) if (s.t <= t) n = s.n;
  return n;
}

/**
 * @param {object} p
 * @param {Array} p.events   Events mit sourceID = Spieler
 * @param {Array} p.buffEvents Buff-Events mit targetID = Spieler
 * @param {object} p.fight   { startTime, endTime }
 * @param {number} p.playerId
 * @param {Map<number,string>} p.abilityNames
 */
export function buildTimeline({ events, buffEvents = [], enemyDebuffs = [], fight, playerId, abilityNames }) {
  const t0 = fight.startTime;
  const duration = (fight.endTime - fight.startTime) / 1000;
  const sec = (ts) => (ts - t0) / 1000;
  const nameOf = (id) => abilityNames.get(id) || null;

  const casts = [];
  let lastCast = null;
  const begins = new Map(); // abilityId -> begincast-Event
  const auras = new Map(); // abilityId -> IntervalTrack
  const dots = new Map(); // abilityId -> Map(targetKey -> IntervalTrack)
  const resources = []; // { t, type, amount, max }
  const health = []; // eigene Lebenspunkte { t, pct }
  const targetHp = new Map(); // targetKey -> [{t,pct}]
  const hits = []; // { t, target } Schaden an Zielen
  const damageByTarget = new Map();
  let damageTotal = 0;

  const aura = (id) => { if (!auras.has(id)) auras.set(id, new IntervalTrack()); return auras.get(id); };
  const dot = (id, key) => {
    if (!dots.has(id)) dots.set(id, new Map());
    const m = dots.get(id);
    if (!m.has(key)) m.set(key, new IntervalTrack());
    return m.get(key);
  };

  // Buffs, die beim Pull schon aktiv waren (Elixiere, Essen, Talent-Buffs …), stehen nur im combatantinfo-Event.
  const combatant = events.find((e) => e.type === 'combatantinfo' && e.sourceID === playerId) || null;
  const pullAuras = [];
  for (const a of combatant?.auras || []) {
    if (!a.ability) continue;
    if (a.name && !abilityNames.has(a.ability)) abilityNames.set(a.ability, a.name);
    aura(a.ability).apply(0, a.stacks || 1);
    pullAuras.push({ id: a.ability, name: nameOf(a.ability) || a.name || null });
  }

  // Kombopunkte nennt das Log nur bei Finishern (Stand davor). Dazwischen aus Gewinn und Verbrauch mitrechnen.
  // Der Gewinn trägt denselben Zeitstempel wie der Cast und gilt deshalb erst kurz danach.
  let combo = 0;
  const setCombo = (t, amount) => { combo = Math.max(0, Math.min(5, amount)); resources.push({ t, type: 4, amount: combo, max: 5 }); };

  const all = [...events, ...buffEvents.filter((e) => e.sourceID !== playerId)].sort((a, b) => a.timestamp - b.timestamp);

  for (const e of all) {
    const t = sec(e.timestamp);
    const id = e.abilityGameID;
    const fromPlayer = e.sourceID === playerId;

    if (fromPlayer && e.resourceActor === 1 && Array.isArray(e.classResources)) {
      for (const r of e.classResources) {
        if (r.type === 4) { setCombo(t, r.amount); if (e.type === 'cast' && r.cost) setCombo(t + 0.02, r.amount - r.cost); continue; }
        let amount = r.amount;
        let max = r.max;
        if (r.type === 1 && max >= 1000) { amount /= 10; max /= 10; } // Wut wird in Zehnteln geloggt
        resources.push({ t, type: r.type, amount, max });
      }
      if (e.hitPoints != null && e.maxHitPoints) health.push({ t, pct: e.hitPoints / e.maxHitPoints, amount: e.hitPoints });
    }

    switch (e.type) {
      case 'resourcechange':
        if (e.resourceChangeType === 4 && e.targetID === playerId) setCombo(t + 0.02, combo + (e.resourceChange || 0));
        break;
      case 'begincast':
        if (fromPlayer) begins.set(id, e);
        break;
      case 'cast': {
        if (!fromPlayer) break;
        const b = begins.get(id);
        let start = t;
        if (b && e.timestamp - b.timestamp < 15000) { start = sec(b.timestamp); begins.delete(id); }
        let cost = null;
        if (e.resourceActor === 1 && Array.isArray(e.classResources)) {
          const r = e.classResources.find((x) => x.cost != null);
          if (r) cost = { type: r.type, amount: r.type === 1 && r.max >= 1000 ? r.cost / 10 : r.cost };
        }
        // Kanalisierte Zauber (z. B. Arkane Geschosse) loggen jeden Tick als Cast: zu einem Cast zusammenfassen.
        const prev = lastCast;
        if (prev && prev.id === id && t - prev.end <= 0.7 && !isAutoAttack(prev.name)) {
          prev.end = t;
          prev.ticks = (prev.ticks || 1) + 1;
          break;
        }
        lastCast = { t: start, end: t, id, name: nameOf(id), target: e.targetID > 0 ? tKey(e) : null, castTime: t - start, cost };
        casts.push(lastCast);
        break;
      }
      case 'damage': {
        if (!fromPlayer || e.targetID == null || e.targetID < 0) break;
        const k = tKey(e);
        hits.push({ t, target: k, tick: Boolean(e.tick) });
        const amt = (e.amount || 0) + (e.absorbed || 0);
        damageTotal += amt;
        damageByTarget.set(k, (damageByTarget.get(k) || 0) + amt);
        if (e.resourceActor === 2 && e.hitPoints != null && e.maxHitPoints) {
          if (!targetHp.has(k)) targetHp.set(k, []);
          targetHp.get(k).push({ t, pct: e.hitPoints / e.maxHitPoints });
        } else if (e.hitPoints != null && e.maxHitPoints && e.resourceActor !== 1) {
          if (!targetHp.has(k)) targetHp.set(k, []);
          targetHp.get(k).push({ t, pct: e.hitPoints / e.maxHitPoints });
        }
        break;
      }
      case 'applybuff': if (e.targetID === playerId) aura(id).apply(t); break;
      case 'refreshbuff': if (e.targetID === playerId) aura(id).refresh(t); break;
      case 'applybuffstack': if (e.targetID === playerId) aura(id).stack(t, e.stack || 1); break;
      case 'removebuffstack': if (e.targetID === playerId) aura(id).stack(t, e.stack || 1); break;
      case 'removebuff': if (e.targetID === playerId) aura(id).remove(t); break;
      // DoTs/Debuffs des Spielers auf Gegnern (nicht auf sich selbst, z. B. Todeswunsch)
      case 'applydebuff': if (fromPlayer && e.targetID !== playerId) dot(id, tKey(e)).apply(t); break;
      case 'refreshdebuff': if (fromPlayer && e.targetID !== playerId) dot(id, tKey(e)).refresh(t); break;
      case 'applydebuffstack':
      case 'removedebuffstack': if (fromPlayer && e.targetID !== playerId) dot(id, tKey(e)).stack(t, e.stack || 1); break;
      case 'removedebuff': if (fromPlayer && e.targetID !== playerId) dot(id, tKey(e)).remove(t); break;
      default: break;
    }
  }
  resources.sort((a, b) => a.t - b.t);
  for (const tr of auras.values()) tr.close(duration);
  for (const m of dots.values()) for (const tr of m.values()) tr.close(duration);

  // Debuffs auf Gegnern von allen Quellen: Name -> Ziel -> [Track je Quelle]
  const targetAuras = new Map();
  const tracksBySrc = new Map();
  for (const e of enemyDebuffs) {
    if (e.targetID == null || e.targetID < 0) continue;
    const n = normName(nameOf(e.abilityGameID));
    if (!n) continue;
    const tk = tKey(e);
    const key = n + '|' + tk + '|' + e.sourceID;
    let tr = tracksBySrc.get(key);
    if (!tr) {
      tr = new IntervalTrack();
      tracksBySrc.set(key, tr);
      if (!targetAuras.has(n)) targetAuras.set(n, new Map());
      const m = targetAuras.get(n);
      if (!m.has(tk)) m.set(tk, []);
      m.get(tk).push(tr);
    }
    const t = sec(e.timestamp);
    if (e.type === 'applydebuff') tr.apply(t);
    else if (e.type === 'refreshdebuff') tr.refresh(t);
    else if (e.type === 'applydebuffstack' || e.type === 'removedebuffstack') tr.stack(t, e.stack || 1);
    else if (e.type === 'removedebuff') tr.remove(t);
  }
  for (const tr of tracksBySrc.values()) tr.close(duration);

  // Hauptziel = Ziel mit dem meisten Schaden
  let primaryTarget = null;
  let best = -1;
  for (const [k, v] of damageByTarget) if (v > best) { best = v; primaryTarget = k; }

  // Namen-Index für Abgleich über Ränge hinweg
  const auraByName = new Map();
  for (const [id, tr] of auras) {
    const n = normName(nameOf(id));
    if (n) { if (!auraByName.has(n)) auraByName.set(n, []); auraByName.get(n).push(tr); }
  }
  const dotByName = new Map();
  for (const [id, m] of dots) {
    const n = normName(nameOf(id));
    if (n) { if (!dotByName.has(n)) dotByName.set(n, []); dotByName.get(n).push(m); }
  }

  return {
    duration, casts, auras, dots, auraByName, dotByName, targetAuras, resources, health, targetHp, hits,
    damageTotal, damageByTarget, primaryTarget, abilityNames, combatant, pullAuras,
  };
}

/** Letzter bekannter Wert einer Ressource (WCL-Typ: 0 Mana, 1 Wut, 3 Energie, 4 Kombopunkte). */
export function resourceAt(tl, type, t) {
  let last = null;
  for (const r of tl.resources) {
    if (r.t > t) break;
    if (r.type === type) last = r;
  }
  return last;
}

/**
 * Ziele, die der Spieler um Zeitpunkt t herum direkt getroffen hat (ohne DoT-Ticks).
 * Gezählt werden nur wichtige Ziele: mindestens 5 % des Schadens auf das Hauptziel.
 * So zählt ein kurz mitgetroffenes Add nicht als Mehrzielkampf.
 */
export function targetsAround(tl, t, window = 4) {
  if (!tl.significant) {
    const main = tl.damageByTarget.get(tl.primaryTarget) || 0;
    tl.significant = new Set([...tl.damageByTarget].filter(([, v]) => v >= main * 0.05).map(([k]) => k));
  }
  const set = new Set();
  for (const h of tl.hits) {
    if (h.t < t - window) continue;
    if (h.t > t + window) break;
    if (!h.tick && tl.significant.has(h.target)) set.add(h.target);
  }
  return set;
}

export function targetHpAt(tl, key, t) {
  const list = tl.targetHp.get(key);
  if (!list) return null;
  let last = null;
  for (const p of list) { if (p.t > t) break; last = p; }
  return last ? last.pct : null;
}

export { IntervalTrack };
