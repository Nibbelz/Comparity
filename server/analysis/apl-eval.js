// Wertet eine WoWSims-APL zu einem Zeitpunkt anhand der Log-Zeitleiste aus.
// Dreiwertige Logik: true / false / null (= aus dem Log nicht bestimmbar).
import { idKey, mainAction } from '../../public/shared/apl-text.js';
import { cooldownsWithTalents } from '../spelldata.js';
import { normName, isAutoAttack, resourceAt, targetsAround, targetHpAt, stacksAt } from './timeline.js';

/** Zeitpunkt, an dem der Zauber fertig gewirkt ist (ab dann läuft die Abklingzeit). */
const castDone = (c) => c.t + (c.castTime || 0);

const onTarget = (args) => /target/i.test(args.sourceUnit?.type || '');

// Nur nach einem Ausweichen/Parieren nutzbar; das steht nicht verlässlich im Log.
const REACTIVE_SPELLS = new Set(['mongoosebite', 'overpower', 'counterattack', 'revenge']);
const STEALTH_AURAS = ['stealth', 'vanish', 'prowl', 'shadowmeld'];

const EXECUTE_SPELLS = new Set(['execute', 'hammerofwrath']);

// Totems je Element mit Laufzeit in Sekunden (Classic).
const TOTEMS = {
  fire: [['magmatotem', 20], ['searingtotem', 55], ['firenovatotem', 5], ['flametonguetotem', 120], ['frostresistancetotem', 120]],
  air: [['windfurytotem', 120], ['graceofairtotem', 120], ['tranquilairtotem', 120], ['natureresistancetotem', 120], ['windwalltotem', 120], ['groundingtotem', 45]],
  earth: [['strengthofearthtotem', 120], ['stoneskintotem', 120], ['tremortotem', 120], ['earthbindtotem', 45], ['stoneclawtotem', 15]],
  water: [['manaspringtotem', 60], ['healingstreamtotem', 60], ['poisoncleansingtotem', 120], ['diseasecleansingtotem', 120], ['fireresistancetotem', 120], ['manatidetotem', 12]],
};

export function parseConst(val) {
  if (val == null) return null;
  const s = String(val).trim().toLowerCase();
  if (s === 'true') return true;
  if (s === 'false') return false;
  let m;
  if ((m = s.match(/^(-?[\d.]+)\s*%$/))) return Number(m[1]) / 100;
  if ((m = s.match(/^(-?[\d.]+)\s*ms$/))) return Number(m[1]) / 1000;
  if ((m = s.match(/^(-?[\d.]+)\s*s$/))) return Number(m[1]);
  if ((m = s.match(/^(-?[\d.]+)\s*m$/))) return Number(m[1]) * 60;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

const and3 = (vals) => {
  let unknown = false;
  for (const v of vals) { if (v === false) return false; if (v === null) unknown = true; }
  return unknown ? null : true;
};
const or3 = (vals) => {
  let unknown = false;
  for (const v of vals) { if (v === true) return true; if (v === null) unknown = true; }
  return unknown ? null : false;
};

const SKIP_ACTIONS = new Set([
  'autocastOtherCooldowns', 'castAllStatBuffCooldowns', 'itemSwap', 'changeTarget', 'cancelAura',
  'activateAura', 'triggerIcd', 'resetSequence', 'move', 'moveDuration', 'customRotation', 'schedule',
  'addComboPoints', 'castPaladinPrimarySeal',
]);

/**
 * @param {object} tl Zeitleiste (buildTimeline)
 * @param {object} apl APL-JSON
 * @param {object} opts { nameOf(id)->string|null, cooldowns: Map(normName->sek|0), gcd,
 *   spells: Zauberdaten der Sim (ID -> Werte), talents: Talente des Spielers (readTalents) }
 */
export class AplEvaluator {
  constructor(tl, apl, opts) {
    this.tl = tl;
    this.apl = apl;
    this.nameOf = opts.nameOf;
    this.cooldowns = opts.cooldowns || new Map();
    this.spells = opts.spells || {};
    this.talents = opts.talents || null;
    this.cdCache = new Map();
    this.offGcd = opts.offGcd || new Set();
    this.gcd = opts.gcd || 1.5;
    this.autos = tl.casts.filter((c) => isAutoAttack(c.name));
    // Zugewiesener Fluch (Sim-Einstellung): im Log der am häufigsten gewirkte „Curse of …“.
    const curseCount = new Map();
    for (const c of tl.casts) if (/^curse of /i.test(c.name || '')) curseCount.set(c.id, (curseCount.get(c.id) || 0) + 1);
    const curse = [...curseCount].sort((a, b) => b[1] - a[1])[0];
    this.assignedCurse = curse ? { spellId: curse[0] } : null;
    this.assignedCurseName = curse ? tl.casts.find((c) => c.id === curse[0]).name : null;
    // Zauber, die in der APL als Aktion vorkommen (für talentIsKnown).
    this.aplActionKeys = new Set(aplSpellIds(apl).map((id) => this.key(id)));
    this.vars = new Map((apl.valueVariables || []).map((v) => [v.name, v.value]));
    // Gruppenzeilen haben dieselbe Form wie Zeilen der Prioritätsliste: { action, hide, notes }
    this.groups = new Map((apl.groups || []).map((g) => [g.name, (g.actions || []).filter((a) => !a.hide).map((a) => a.action || a)]));
    this.castsByName = new Map();
    for (const c of tl.casts) {
      const k = normName(c.name) || 'id' + c.id;
      if (!this.castsByName.has(k)) this.castsByName.set(k, []);
      this.castsByName.get(k).push(c);
    }
    this.dotDur = new Map();
  }

  /** Vergleichsschlüssel einer APL-ActionID (Name, sonst ID). */
  key(id) {
    if (!id) return null;
    const n = this.nameOf(id);
    if (n) return normName(n);
    return id.spellId != null ? 'id' + id.spellId : idKey(id);
  }

  playerCasts(id) {
    const k = this.key(id);
    let list = this.castsByName.get(k);
    if (!list && id.spellId != null) list = this.castsByName.get('id' + id.spellId);
    return list || [];
  }

  auraTracks(id) {
    if (!id) return [];
    if (id.spellId != null && this.tl.auras.has(id.spellId)) return [this.tl.auras.get(id.spellId)];
    return this.tl.auraByName.get(this.key(id)) || [];
  }

  dotMaps(id) {
    if (!id) return [];
    if (id.spellId != null && this.tl.dots.has(id.spellId)) return [this.tl.dots.get(id.spellId)];
    return this.tl.dotByName.get(this.key(id)) || [];
  }

  currentTarget(ctx) { return ctx.target || this.tl.primaryTarget; }

  dotTrack(id, target) {
    for (const m of this.dotMaps(id)) if (m.has(target)) return m.get(target);
    return null;
  }

  /** Geschätzte Laufzeit eines DoTs: längste beobachtete Dauer seit dem letzten Auftragen. */
  dotDuration(id) {
    const k = this.key(id);
    if (this.dotDur.has(k)) return this.dotDur.get(k);
    let d = null;
    for (const m of this.dotMaps(id)) {
      for (const tr of m.values()) {
        for (const iv of tr.list) {
          if (iv.openAtEnd) continue;
          const last = iv.applies[iv.applies.length - 1];
          const len = iv.end - last;
          if (len > 0 && (d === null || len > d)) d = len;
        }
      }
    }
    // Nie ausgelaufen gesehen: Laufzeit aus den Spieldaten
    if (d === null) d = this.spellData(id)?.dur ?? null;
    this.dotDur.set(k, d);
    return d;
  }

  dotRemaining(id, target, t) {
    const tr = this.dotTrack(id, target);
    if (!tr) return id && !id.otherId ? 0 : null;
    const iv = tr.at(t);
    if (!iv) return 0;
    const lastApply = [...iv.applies].filter((x) => x <= t).pop() ?? iv.start;
    const d = this.dotDuration(id);
    const end = d != null ? Math.min(iv.end, lastApply + d) : iv.end;
    return Math.max(0, end - t);
  }

  dotActive(id, target, t) {
    const tr = this.dotTrack(id, target);
    if (tr) return Boolean(tr.at(t));
    // Nie auf diesem Ziel gesehen: wenn der Spieler den DoT überhaupt benutzt, ist er hier nicht aktiv.
    // Eigene Debuffs stehen vollständig im Log: nie gesehen heißt nicht aktiv.
    return id && !id.otherId ? false : null;
  }

  /** Wurde Zauber/Aura im Kampf überhaupt beobachtet (Cast, Buff oder DoT)? */
  seen(id) {
    return Boolean(id) && (this.playerCasts(id).length > 0 || this.auraTracks(id).length > 0 || this.dotMaps(id).length > 0);
  }

  /** Punkte im Talent laut Log; null = nicht bestimmbar (kein Talent dieser Klasse oder keine Talentdaten). */
  talentRank(id) {
    const T = this.talents;
    if (!T || id?.spellId == null) return null;
    if (T.ranks.has(id.spellId)) return T.ranks.get(id.spellId);
    return T.complete && T.classTalents.has(id.spellId) ? 0 : null;
  }

  /**
   * Buffs sind mit den Pull-Buffs vollständig: nie gesehen heißt nie aktiv. Ausnahmen: Totem-Effekte und Zauber,
   * die der Spieler wirkt, deren Effekt im Log aber anders heißt.
   */
  neverSeen(id) {
    return Boolean(id && !id.otherId && this.tl.combatant?.auras && !/totem/.test(this.key(id) || '') && !this.playerCasts(id).length);
  }

  /** Stapel eines Debuffs auf dem Ziel, von beliebiger Quelle. */
  targetStacks(id, target, t) {
    const all = this.tl.targetAuras;
    const tracks = all?.get(this.key(id))?.get(target) || [this.dotTrack(id, target)].filter(Boolean);
    if (!tracks.length) return all?.size ? 0 : null;
    return Math.max(...tracks.map((tr) => stacksAt(tr.at(t), t)));
  }

  /** Debuff auf einem Ziel von beliebiger Quelle. Gibt { active, remaining } oder null (nie gesehen). */
  targetAura(id, target, t) {
    const m = this.tl.targetAuras?.get(this.key(id));
    if (!m) return null;
    let remaining = 0;
    for (const tr of m.get(target) || []) { const iv = tr.at(t); if (iv) remaining = Math.max(remaining, iv.end - t); }
    return { active: remaining > 0, remaining };
  }

  /** Aura auf dem Ziel aktiv? Erst alle Quellen, sonst eigene DoTs. */
  targetAuraActive(id, target, t) {
    const a = this.targetAura(id, target, t);
    if (a) return a.active;
    const own = this.dotActive(id, target, t);
    return own === null ? false : own;
  }

  auraActive(id, t) {
    const tracks = this.auraTracks(id);
    // Buffs auf dem Spieler stehen vollständig im Log: nie gesehen heißt nie aktiv.
    if (!tracks.length) return id && !id.otherId ? false : null;
    return tracks.some((tr) => tr.at(t));
  }

  /** Restlaufzeit des zuletzt gesetzten Totems eines Elements (aus Cast-Zeitpunkt und Totemdauer). */
  totemRemaining(type, t) {
    const T = TOTEMS[String(type || '').toLowerCase()];
    if (!T) return null;
    let last = null;
    for (const c of this.tl.casts) {
      if (c.t > t + 1e-6) break;
      const n = normName(c.name);
      if (T.some(([k]) => n.startsWith(k))) last = c;
    }
    if (!last) return 0;
    const dur = T.find(([k]) => normName(last.name).startsWith(k))[1];
    return Math.max(0, dur - (t - last.t));
  }

  lastCastBefore(id, t) {
    let last = null;
    for (const c of this.playerCasts(id)) { if (c.t >= t - 1e-6) break; last = c; }
    return last;
  }

  /** Spieldaten des Zaubers, bevorzugt für den Rang, den der Spieler wirklich benutzt. */
  spellData(id) {
    if (!id) return null;
    for (const c of this.playerCasts(id)) if (this.spells[c.id]) return this.spells[c.id];
    return (id.spellId != null && this.spells[id.spellId]) || null;
  }

  /**
   * Abklingzeit aus den Spieldaten inklusive Talenten: { own, shared, cat } oder null (keine Daten).
   * Wirkt der Spieler den Zauber regelmäßig schneller (z. B. durch einen Gegenstand), gilt der beobachtete Wert.
   * Einzelne schnellere Casts (z. B. nach Kälteeinbruch) ändern nichts.
   */
  gameCooldown(id) {
    const k = this.key(id);
    if (this.cdCache.has(k)) return this.cdCache.get(k);
    const data = this.spellData(id);
    let cd = null;
    if (data) {
      cd = cooldownsWithTalents(data, this.talents);
      const done = this.playerCasts(id).map(castDone);
      const gaps = done.slice(1).map((t, i) => t - done[i]);
      const full = Math.max(cd.own, cd.shared);
      const fast = gaps.filter((g) => g < full - 0.6);
      if (fast.length >= 2 && fast.length >= gaps.length * 0.3) {
        const seen = Math.min(...fast);
        cd = { own: Math.min(cd.own, seen), shared: Math.min(cd.shared, seen), cat: cd.cat, observed: true };
      }
    }
    this.cdCache.set(k, cd);
    return cd;
  }

  cooldownOf(id) {
    const cd = this.gameCooldown(id);
    if (cd) return Math.max(cd.own, cd.shared);
    const k = this.key(id);
    return this.cooldowns.has(k) ? this.cooldowns.get(k) : null;
  }

  /** Restliche Abklingzeit aus den Spieldaten; gemeinsame Abklingzeiten (z. B. Schocks) zählen mit. null = keine Daten */
  gameTimeToReady(id, t) {
    const cd = this.gameCooldown(id);
    if (!cd) return null;
    let rest = 0;
    const last = this.lastCastBefore(id, t);
    if (last) rest = Math.max(cd.own, cd.shared) - (t - castDone(last));
    if (cd.shared && cd.cat) {
      for (const c of this.tl.casts) {
        if (c.t >= t - 1e-6) break;
        const d = this.spells[c.id];
        if (d?.shared && d.cat === cd.cat) rest = Math.max(rest, cooldownsWithTalents(d, this.talents).shared - (t - castDone(c)));
      }
    }
    return Math.max(0, rest);
  }

  spellReady(id, t) {
    const rest = this.gameTimeToReady(id, t);
    if (rest !== null) return rest <= 0.3;
    const last = this.lastCastBefore(id, t);
    if (!last) return true;
    // DoTs haben in Classic keine Abklingzeit; seltene Casts würden sonst eine falsche Abklingzeit vortäuschen.
    if (this.dotMaps(id).length) return true;
    const cd = this.cooldownOf(id);
    if (cd === null) return null;
    return t - last.t >= cd - 0.3;
  }

  spellTimeToReady(id, t) {
    const rest = this.gameTimeToReady(id, t);
    if (rest !== null) return rest;
    const last = this.lastCastBefore(id, t);
    if (!last) return 0;
    const cd = this.cooldownOf(id);
    if (cd === null) return null;
    return Math.max(0, cd - (t - last.t));
  }

  /** Als bekannt gilt, was der Spieler im Kampf mindestens einmal gewirkt hat. */
  known(id) {
    if (!id) return null;
    if (id.otherId) return null;
    return this.playerCasts(id).length > 0;
  }

  /** Typische Kosten eines Zaubers aus dem Log (Median), z. B. { type: 1, amount: 25 }. */
  costOf(id) {
    const costs = this.playerCasts(id).map((c) => c.cost).filter(Boolean);
    if (!costs.length) return null;
    const amounts = costs.map((c) => c.amount).sort((a, b) => a - b);
    return { type: costs[0].type, amount: amounts[Math.floor(amounts.length / 2)] };
  }

  /** Reicht die Ressource für den Zauber? true / false / null */
  affordable(id, t) {
    const cost = this.costOf(id);
    if (!cost || !cost.amount) return true;
    const r = resourceAt(this.tl, cost.type, t + 0.01);
    if (!r) return null;
    return r.amount + 0.5 >= cost.amount;
  }

  /**
   * Hinrichtungs-Zauber (nur unter 20 % Leben des Ziels nutzbar). Ob das auf diesem Server gilt,
   * prüft das Log selbst: Wurde der Zauber schon auf ein gesünderes Ziel gewirkt, gibt es keine Sperre.
   * Rückgabe true / false / null
   */
  executeUsable(id, ctx) {
    const k = this.key(id);
    if (!EXECUTE_SPELLS.has(k)) return true;
    if (!this.execGate) this.execGate = new Map();
    if (!this.execGate.has(k)) {
      const above = this.playerCasts(id).some((c) => {
        const hp = targetHpAt(this.tl, c.target || this.tl.primaryTarget, c.t);
        return hp != null && hp > 0.25;
      });
      this.execGate.set(k, !above);
    }
    if (!this.execGate.get(k)) return true;
    const hp = targetHpAt(this.tl, this.currentTarget(ctx), ctx.t);
    return hp == null ? null : hp < 0.2;
  }

  /** Verstohlen zum Zeitpunkt t (oder gerade eben daraus gewechselt)? */
  stealthed(t) {
    return STEALTH_AURAS.some((n) => (this.tl.auraByName.get(n) || []).some((tr) => tr.at(t)));
  }

  isOffGcd(id) {
    return this.offGcd.has(this.key(id));
  }

  value(v, ctx, depth = 0) {
    const before = ctx.unknown ? [...ctx.unknown] : null;
    const r = this.value0(v, ctx, depth);
    // Steht das Ergebnis trotz unbekannter Teile fest, sind diese Teile kein Grund für „nicht prüfbar“.
    if (r !== null && before && ctx.unknown.size > before.length) {
      ctx.unknown.clear();
      before.forEach((x) => ctx.unknown.add(x));
    }
    if (r === null && v && typeof v === 'object') {
      const k = Object.keys(v)[0];
      if (!['and', 'or', 'not', 'cmp', 'math', 'max', 'min', 'variableRef'].includes(k) && ctx.unknown) {
        ctx.unknown.add(k);
      }
    }
    return r;
  }

  value0(v, ctx, depth = 0) {
    if (!v || typeof v !== 'object' || depth > 60) return null;
    const [k, a] = Object.entries(v)[0] || [];
    const args = a || {};
    const t = ctx.t;
    const tl = this.tl;
    switch (k) {
      case 'const': return parseConst(args.val);
      case 'and': return and3((args.vals || []).map((x) => this.value(x, ctx, depth + 1)));
      case 'or': return or3((args.vals || []).map((x) => this.value(x, ctx, depth + 1)));
      case 'not': { const r = this.value(args.val, ctx, depth + 1); return r === null ? null : !r; }
      case 'cmp': {
        const l = this.value(args.lhs, ctx, depth + 1);
        const r = this.value(args.rhs, ctx, depth + 1);
        if (l === null || r === null) return null;
        const L = Number(l); const R = Number(r);
        switch (args.op) {
          case 'OpEq': return Math.abs(L - R) < 1e-9;
          case 'OpNe': return Math.abs(L - R) >= 1e-9;
          case 'OpLt': return L < R;
          case 'OpLe': return L <= R + 1e-9;
          case 'OpGt': return L > R;
          case 'OpGe': return L >= R - 1e-9;
          default: return null;
        }
      }
      case 'math': {
        const l = this.value(args.lhs, ctx, depth + 1);
        const r = this.value(args.rhs, ctx, depth + 1);
        if (l === null || r === null) return null;
        switch (args.op) {
          case 'OpAdd': return l + r;
          case 'OpSub': return l - r;
          case 'OpMul': return l * r;
          case 'OpDiv': return r === 0 ? null : l / r;
          default: return null;
        }
      }
      case 'max': case 'min': {
        const vals = (args.vals || []).map((x) => this.value(x, ctx, depth + 1));
        if (vals.some((x) => x === null) || !vals.length) return null;
        return k === 'max' ? Math.max(...vals) : Math.min(...vals);
      }
      case 'variableRef': {
        if (!this.vars.has(args.name)) return null;
        return this.value(this.vars.get(args.name), ctx, depth + 1);
      }
      case 'currentTime': return t;
      case 'currentTimePercent': return t / tl.duration;
      case 'remainingTime': return Math.max(0, tl.duration - t);
      case 'remainingTimePercent': return Math.max(0, tl.duration - t) / tl.duration;
      case 'numberTargets': return Math.max(1, targetsAround(tl, t).size);
      case 'currentMana': { const r = resourceAt(tl, 0, t); return r ? r.amount : null; }
      case 'maxMana': { const r = resourceAt(tl, 0, t); return r ? r.max : null; }
      case 'currentManaPercent': { const r = resourceAt(tl, 0, t); return r && r.max ? r.amount / r.max : null; }
      case 'currentRage': { const r = resourceAt(tl, 1, t); return r ? r.amount : null; }
      case 'currentEnergy': { const r = resourceAt(tl, 3, t); return r ? r.amount : null; }
      case 'maxEnergy': { const r = resourceAt(tl, 3, t); return r ? r.max : null; }
      case 'currentComboPoints': { const r = resourceAt(tl, 4, t); return r ? r.amount : null; }
      case 'currentHealth': {
        let last = null;
        for (const h of tl.health) { if (h.t > t) break; last = h; }
        return last?.amount ?? null;
      }
      case 'currentHealthPercent': {
        let last = null;
        for (const h of tl.health) { if (h.t > t) break; last = h; }
        return last ? last.pct : null;
      }
      case 'isExecutePhase': {
        const thr = Number(String(args.threshold || '').replace(/\D/g, '')) / 100;
        const hp = targetHpAt(tl, this.currentTarget(ctx), t);
        return hp === null || !thr ? null : hp < thr;
      }
      case 'gcdIsReady': return true;
      case 'gcdTimeToReady': return 0;
      case 'spellIsCasting': case 'spellIsChanneling': return false;
      case 'auraIsActive': case 'auraIsActiveWithReactionTime': {
        if (args.sourceUnit?.type && /target/i.test(args.sourceUnit.type)) {
          return this.targetAuraActive(args.auraId, this.currentTarget(ctx), t);
        }
        return this.auraActive(args.auraId, t);
      }
      case 'auraIsInactive': case 'auraIsInactiveWithReactionTime': {
        const r = args.sourceUnit?.type && /target/i.test(args.sourceUnit.type)
          ? this.targetAuraActive(args.auraId, this.currentTarget(ctx), t)
          : this.auraActive(args.auraId, t);
        return r === null ? null : !r;
      }
      case 'auraNumStacks': {
        if (onTarget(args)) return this.targetStacks(args.auraId, this.currentTarget(ctx), t);
        const tracks = this.auraTracks(args.auraId);
        if (!tracks.length) return this.neverSeen(args.auraId) ? 0 : null;
        for (const tr of tracks) { const iv = tr.at(t); if (iv) return stacksAt(iv, t); }
        return 0;
      }
      case 'auraRemainingTime': {
        if (onTarget(args)) {
          const target = this.currentTarget(ctx);
          return this.targetAura(args.auraId, target, t)?.remaining ?? this.dotRemaining(args.auraId, target, t);
        }
        const tracks = this.auraTracks(args.auraId);
        if (!tracks.length) return this.neverSeen(args.auraId) ? 0 : null;
        for (const tr of tracks) { const iv = tr.at(t); if (iv) return iv.end - t; }
        return 0;
      }
      case 'dotIsActive': return this.dotActive(args.spellId, this.currentTarget(ctx), t);
      case 'dotRemainingTime': return this.dotRemaining(args.spellId, this.currentTarget(ctx), t);
      case 'dotIsActiveOnAllTargets': {
        const targets = [...targetsAround(tl, t)];
        if (!targets.length) return null;
        return and3(targets.map((x) => this.dotActive(args.spellId, x, t)));
      }
      case 'spellIsKnown': return this.known(args.spellId) ?? false;
      case 'spellIsReady': return this.spellReady(args.spellId, t);
      case 'spellCanCast': return this.spellReady(args.spellId, t);
      case 'spellTimeToReady': return this.spellTimeToReady(args.spellId, t);
      case 'selectedConjured': return this.playerCasts(args.conjuredId).length > 0;
      case 'auraIsKnown': {
        if (this.seen(args.auraId) || this.tl.targetAuras?.has(this.key(args.auraId))) return true;
        const rank = this.talentRank(args.auraId);
        if (rank !== null) return rank > 0;
        return this.neverSeen(args.auraId) ? false : null;
      }
      case 'spellFullCooldown': return this.cooldownOf(args.spellId);
      case 'spellCurrentCost': { const c = this.costOf(args.spellId); return c ? c.amount : this.spellData(args.spellId)?.cost?.[1] ?? null; }
      case 'spellGcdHastedDuration': return this.gcd;
      case 'spellCastTime': {
        const cs = this.playerCasts(args.spellId);
        if (!cs.length) return null;
        const ts = cs.map((c) => c.castTime).sort((a, b) => a - b);
        return ts[Math.floor(ts.length / 2)];
      }
      case 'dotBaseDuration': return this.dotDuration(args.spellId);
      case 'talentIsKnown': {
        const rank = this.talentRank(args.talentId);
        if (rank !== null) return rank >= Math.max(1, args.talentId?.rank || 1);
        // Ohne Talentdaten: Gesehen = bekannt; ein aktiver Talentzauber, der nie benutzt wurde, gilt als nicht geskillt.
        if (this.seen(args.talentId)) return true;
        return this.aplActionKeys.has(this.key(args.talentId)) ? false : null;
      }
      case 'talentRank': return this.talentRank(args.talentId) ?? (this.seen(args.talentId) ? null : 0);
      // Sim-Einstellungen, die das Log nicht kennt: Standardannahmen.
      case 'activeItemSwapSet': return !args.swapSet || args.swapSet === 'Main';
      case 'actionGroupUsed': return (this.groups.get(args.name) || []).length > 0;
      case 'multipleCdUsages': return true;
      case 'selectedPotion': return this.playerCasts(args.potionId).length > 0;
      case 'unitDistance': return 0;
      case 'spellInRange': return true;
      case 'frontOfTarget': return false;
      case 'inputDelay': return 0.1;
      case 'targetIsBleedImmune': return false;
      case 'timeUntilTargetDies': return Math.max(0, tl.duration - t);
      case 'autoTimeSinceLast': {
        let last = null;
        for (const c of this.autos) { if (c.t > t) break; last = c; }
        return last ? t - last.t : null;
      }
      case 'autoTimeToNext': {
        const next = this.autos.find((c) => c.t > t + 1e-6);
        return next ? next.t - t : null;
      }
      case 'auraShouldRefresh': {
        const target = this.currentTarget(ctx);
        const ta = this.targetAura(args.auraId, target, t);
        const active = ta ? ta.active : this.dotActive(args.auraId, target, t);
        if (active === null) return true;
        if (!active) return true;
        const rem = ta ? ta.remaining : this.dotRemaining(args.auraId, target, t);
        const overlap = args.maxOverlap ? this.value(args.maxOverlap, ctx, depth + 1) : 0;
        return rem === null || overlap === null ? null : rem <= overlap;
      }
      case 'totemRemainingTime': return this.totemRemaining(args.totemType, t);
      case 'warlockIsAssignedCurse': {
        if (!args.curseType || args.curseType === 'NoCurse') return !this.assignedCurse;
        return Boolean(this.assignedCurseName && normName(this.assignedCurseName).includes(normName(args.curseType)));
      }
      case 'warlockAssignedCurseIsActive':
        return this.assignedCurse ? this.targetAuraActive(this.assignedCurse, this.currentTarget(ctx), t) : true;
      case 'warlockAssignedCurseIsActiveOnAllTargets': {
        if (!this.assignedCurse) return true;
        const targets = [...targetsAround(tl, t)];
        return and3((targets.length ? targets : [this.currentTarget(ctx)]).map((x) => this.targetAuraActive(this.assignedCurse, x, t)));
      }
      default: return null;
    }
  }

  /**
   * Bewertet eine Aktion. Rückgabe:
   *  { kind: 'skip' }                      Bedingung falsch / nicht im GCD-Abgleich
   *  { kind: 'spell', id, sure }           diese Aktion würde gewählt (sure=false: unsicher)
   *  { kind: 'unknown' }                   nicht bestimmbar
   */
  action(act, ctx, depth = 0) {
    if (!act || depth > 20) return { kind: 'unknown' };
    let sure = true;
    if (act.condition) {
      const c = this.value(act.condition, ctx);
      if (c === false) return { kind: 'skip' };
      if (c === null) sure = false;
    }
    const { type, args } = mainAction(act);
    switch (type) {
      case 'castSpell':
      case 'channelSpell': {
        const id = args.spellId;
        if (!id || id.itemId != null || id.otherId) return { kind: 'skip' };
        if (this.isOffGcd(id) && !ctx.offGcd) return { kind: 'skip' };
        if (this.known(id) === false) return { kind: 'skip' };
        // Was der Spieler gerade wirkt, war offensichtlich möglich.
        const casting = this.key(id) === ctx.actualKey;
        if (!casting && this.spellData(id)?.stealth && !this.stealthed(ctx.t)) return { kind: 'skip' };
        const usable = casting ? true : this.executeUsable(id, ctx);
        if (usable === false) return { kind: 'skip' };
        if (usable === null) sure = false;
        const ready = casting ? true : this.spellReady(id, ctx.t);
        if (!casting && REACTIVE_SPELLS.has(this.key(id))) { sure = false; ctx.unknown?.add('reaktiv'); }
        if (ready === false) return { kind: 'skip' };
        // DoT ohne eigene Prüfung in der Zeile: läuft er noch, wird er nicht erneut gewirkt.
        if (this.dotMaps(id).length && this.dotActive(id, this.currentTarget(ctx), ctx.t) === true
          && (this.dotRemaining(id, this.currentTarget(ctx), ctx.t) ?? 0) > this.gcd) return { kind: 'skip' };
        const afford = casting ? true : this.affordable(id, ctx.t);
        if (afford === false) return { kind: 'skip' };
        if (ready === null || afford === null) {
          sure = false;
          if (ctx.unknown) ctx.unknown.add(ready === null ? 'abklingzeit' : 'ressource');
        }
        return { kind: 'spell', id, sure };
      }
      case 'castWarlockAssignedCurse': {
        const id = this.assignedCurse;
        if (!id) return { kind: 'skip' };
        if (this.targetAuraActive(id, this.currentTarget(ctx), ctx.t)) return { kind: 'skip' };
        return { kind: 'spell', id, sure };
      }
      case 'multidot': {
        const id = args.spellId;
        if (!id) return { kind: 'unknown' };
        const targets = [...targetsAround(this.tl, ctx.t)].slice(0, args.maxDots || 1);
        if (!targets.length) targets.push(this.currentTarget(ctx));
        const states = targets.map((x) => this.dotActive(id, x, ctx.t));
        const missing = states.some((s) => s === false);
        if (!missing && states.every((s) => s === true)) return { kind: 'skip' };
        if (!missing) sure = false;
        if (this.known(id) === false) return { kind: 'skip' };
        const afford = this.affordable(id, ctx.t);
        if (afford === false) return { kind: 'skip' };
        if (afford === null) sure = false;
        return { kind: 'spell', id, sure };
      }
      case 'groupReference': {
        const actions = this.groups.get(args.groupName) || [];
        let unsure = !sure;
        for (const a of actions) {
          const r = this.action(a, ctx, depth + 1);
          if (r.kind === 'skip') continue;
          if (r.kind === 'spell') return { ...r, sure: r.sure && !unsure };
          return { kind: 'unknown' };
        }
        return unsure ? { kind: 'unknown' } : { kind: 'skip' };
      }
      case 'sequence':
      case 'strictSequence':
        return { kind: 'unknown' };
      default:
        if (SKIP_ACTIONS.has(type)) return { kind: 'skip' };
        return { kind: 'unknown' };
    }
  }

  /**
   * Prüft einen tatsächlichen Cast gegen die Prioritätsliste.
   * @returns {{status:'ok'|'abweichung'|'unklar', expected:object|null, row:number|null, unsure:boolean}}
   */
  /**
   * Fähigkeiten ohne GCD (z. B. Heroischer Stoß) konkurrieren nicht mit der Prioritätsliste.
   * Geprüft wird nur, ob eine ihrer eigenen Zeilen zu diesem Zeitpunkt zutraf.
   */
  decideOffGcd(cast, actualKey, unknownSet) {
    const ctx = { t: cast.t, target: cast.target, offGcd: true, unknown: unknownSet };
    const rows = [];
    (this.apl.priorityList || []).forEach((r, i) => rows.push({ act: r.action, row: i }));
    for (const g of this.apl.groups || []) for (const a of g.actions || []) rows.push({ act: a.action || a, row: null });
    let unknown = false;
    let first = null;
    for (const { act, row } of rows) {
      const { type, args } = mainAction(act);
      if (!['castSpell', 'channelSpell'].includes(type) || !args.spellId || this.key(args.spellId) !== actualKey) continue;
      if (first === null) first = row;
      const c = act.condition ? this.value(act.condition, ctx) : true;
      if (c === true) return { status: 'ok', expected: args.spellId, row, unsure: false, offGcd: true };
      if (c === null) unknown = true;
    }
    if (first === null && !unknown) return { status: 'unklar', expected: null, row: null, unsure: true, offGcd: true };
    if (!unknown) {
      // Welche andere GCD-freie Fähigkeit wäre jetzt dran gewesen (z. B. Heroischer Stoß statt Spalten)?
      const list = this.apl.priorityList || [];
      for (let i = 0; i < list.length; i++) {
        const { type, args } = mainAction(list[i].action);
        if (!['castSpell', 'channelSpell'].includes(type) || !args.spellId) continue;
        if (!this.isOffGcd(args.spellId) || this.key(args.spellId) === actualKey) continue;
        const r = this.action(list[i].action, ctx);
        if (r.kind === 'spell' && r.sure) {
          return { status: 'abweichung', expected: r.id, row: i, unsure: false, offGcd: true };
        }
      }
    }
    return unknown
      ? { status: 'unklar', expected: null, row: first, unsure: true, offGcd: true }
      : { status: 'abweichung', expected: null, row: first, unsure: false, offGcd: true, reason: 'Bedingung der Rotation war nicht erfüllt' };
  }

  decide(cast) {
    const unknown = new Set();
    const actualKey = normName(cast.name) || 'id' + cast.id;
    const d = this.offGcd.has(actualKey) ? this.decideOffGcd(cast, actualKey, unknown) : this.decideGcd(cast, actualKey, unknown);
    d.unknown = d.status === 'ok' && !d.unsure ? [] : [...unknown];
    return d;
  }

  /**
   * Liefert die Kandidaten einer Aktion in Prioritätsreihenfolge. Gruppen und Sequenzen werden
   * aufgeklappt, damit eine einzelne unklare Zeile nicht die ganze Gruppe unbrauchbar macht.
   * Kandidat: { kind: 'spell', id, sure } oder { kind: 'unknown' }
   */
  *candidates(act, ctx, depth = 0, inheritedSure = true) {
    if (!act || depth > 20) { yield { kind: 'unknown' }; return; }
    let sure = inheritedSure;
    if (act.condition) {
      const c = this.value(act.condition, ctx);
      if (c === false) return;
      if (c === null) sure = false;
    }
    const { type, args } = mainAction(act);
    switch (type) {
      case 'groupReference': {
        for (const a of this.groups.get(args.groupName) || []) yield* this.candidates(a, ctx, depth + 1, sure);
        return;
      }
      case 'sequence':
      case 'strictSequence': {
        // Eine feste Folge startet nur, wenn alle Schritte bereit sind.
        if (type === 'strictSequence' && !this.strictSequencePossible(args.actions || [], ctx)) return;
        // Der Fortschritt einer Sequenz ist im Log nicht sichtbar: jeder Schritt ist ein unsicherer Kandidat.
        if (ctx.unknown) ctx.unknown.add('sequence');
        for (const a of args.actions || []) yield* this.candidates(a, ctx, depth + 1, false);
        return;
      }
      default: {
        const r = this.action({ ...act, condition: undefined }, ctx, depth);
        if (!type) return; // leere Zeile, z. B. ausgeschalteter Schalter „ON/OFF“
        if (r.kind === 'skip') return;
        if (r.kind === 'spell') { yield { ...r, sure: r.sure && sure }; return; }
        if (ctx.unknown) ctx.unknown.add('aktion:' + type);
        yield { kind: 'unknown' };
      }
    }
  }

  /** Kann eine feste Folge jetzt starten oder schon laufen (ein Schritt vor höchstens 5 s gewirkt)? */
  strictSequencePossible(actions, ctx) {
    const ids = actions.map((a) => mainAction(a)).filter((m) => ['castSpell', 'channelSpell'].includes(m.type) && m.args.spellId?.spellId != null).map((m) => m.args.spellId);
    const running = ids.some((id) => { const last = this.lastCastBefore(id, ctx.t); return last && ctx.t - last.t <= 5; });
    if (running || ids.some((id) => this.key(id) === ctx.actualKey)) return true;
    return !ids.some((id) => this.known(id) === false || this.spellReady(id, ctx.t) === false);
  }

  /** Große Abklingzeit (≥ 60 s oder nur einmal im Kampf benutzt)? */
  isMajorCooldown(id) {
    if (this.dotMaps(id).length) return false;
    const cd = this.cooldownOf(id);
    if (cd != null) return cd >= 60;
    return this.playerCasts(id).length <= 1;
  }

  decideGcd(cast, actualKey, unknownSet) {
    const ctx = { t: cast.t, target: cast.target, unknown: unknownSet, actualKey };
    const held = [];
    if (!this.openMiss) this.openMiss = new Set();
    this.openMiss.delete(actualKey);
    const res = this.decideGcd0(cast, actualKey, ctx, held);
    // Ein Versäumnis bleibt offen, solange der Zauber weiter erwartet wird.
    const still = new Set(held.filter((h) => h.kind === 'repeat').map((h) => this.key(h.id)));
    if (res.status === 'abweichung' && res.expected) { const k = this.key(res.expected); this.openMiss.add(k); still.add(k); }
    for (const k of [...this.openMiss]) if (!still.has(k)) this.openMiss.delete(k);
    if (held.length) res.held = held;
    return res;
  }

  /**
   * Eine bereite große Abklingzeit, die der Spieler aufhebt, würde sonst jeden folgenden Cast zur
   * Abweichung machen. Sie wird einmal als „zurückgehalten“ vermerkt und die Liste weiter geprüft.
   */
  decideGcd0(cast, actualKey, ctx, held) {
    let unsure = false;
    const list = this.apl.priorityList || [];
    for (let i = 0; i < list.length; i++) {
      const row = list[i];
      if (row.hide) continue;
      for (const r of this.candidates(row.action, ctx)) {
        if (r.kind === 'spell') {
          const same = this.key(r.id) === actualKey;
          if (same) return { status: 'ok', expected: r.id, row: i, unsure: unsure || !r.sure };
          if (r.sure && this.isMajorCooldown(r.id)) { held.push({ id: r.id, row: i, kind: 'cd' }); continue; }
          // Schon als Abweichung gezählt und seitdem nicht nachgeholt: nicht bei jedem Cast erneut werten.
          if (r.sure && this.openMiss.has(this.key(r.id))) { held.push({ id: r.id, row: i, kind: 'repeat' }); continue; }
          if (r.sure) return { status: unsure ? 'unklar' : 'abweichung', expected: r.id, row: i, unsure };
        }
        unsure = true;
      }
    }
    // Keine Zeile traf sicher zu, z. B. weil die Rotation hier Energie sammelt. Zählt nicht als Fehler.
    if (!unsure) { ctx.unknown?.add('keine Zeile'); return { status: 'unklar', expected: null, row: null, unsure: true, reason: 'Rotation sah hier keinen Cast vor (z. B. Energie sammeln)' }; }
    return { status: 'unklar', expected: null, row: null, unsure: true };
  }
}

/** Alle Zauber (ohne Gegenstände) aus Aktionen der APL. */
export function aplSpellIds(apl) {
  const out = [];
  const visit = (act) => {
    if (!act) return;
    const { type, args } = mainAction(act);
    if (['castSpell', 'channelSpell', 'multidot'].includes(type) && args.spellId && args.spellId.spellId != null) out.push(args.spellId);
    if (type === 'sequence' || type === 'strictSequence') (args.actions || []).forEach(visit);
  };
  (apl.priorityList || []).forEach((r) => visit(r.action));
  (apl.groups || []).forEach((g) => (g.actions || []).forEach((a) => visit(a.action || a)));
  return out;
}

/** Auren und DoTs, auf die sich die APL bezieht. */
export function aplAuraRefs(apl) {
  const auras = [];
  const dots = [];
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach(walk); return; }
    for (const [k, v] of Object.entries(n)) {
      if (['auraIsActive', 'auraIsActiveWithReactionTime', 'auraNumStacks', 'auraRemainingTime', 'auraIsInactive', 'auraIsInactiveWithReactionTime'].includes(k) && v?.auraId) {
        if (v.sourceUnit?.type && /target/i.test(v.sourceUnit.type)) dots.push(v.auraId); else auras.push(v.auraId);
      } else if (['dotIsActive', 'dotRemainingTime', 'dotIsActiveOnAllTargets', 'multidot'].includes(k) && v?.spellId) {
        dots.push(v.spellId);
      }
      walk(v);
    }
  };
  walk(apl);
  return { auras, dots };
}
