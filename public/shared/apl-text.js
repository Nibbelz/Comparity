// Wandelt APL-JSON (WoWSims) in gut lesbaren deutschen Text um.
// Wird im Browser und auf dem Server benutzt.

export const OTHER_NAMES = {
  OtherActionPotion: 'Trank',
  OtherActionResourcePotion: 'Ressourcentrank (Mana)',
  OtherActionOffensivePotion: 'Offensiver Trank',
  OtherActionDefensivePotion: 'Defensiver Trank',
  OtherActionAttack: 'Nahkampf-Autoangriff',
  OtherActionShoot: 'Fernkampf-Autoangriff',
  OtherActionWait: 'Warten',
  OtherActionManaRegen: 'Mana-Regeneration',
};

/** Schlüssel für eine ActionID: "s:123", "i:456", "o:OtherActionX". */
export function idKey(id) {
  if (!id) return null;
  if (id.spellId != null) return 's:' + id.spellId;
  if (id.itemId != null) return 'i:' + id.itemId;
  if (id.otherId != null) return 'o:' + id.otherId;
  return null;
}

export function defaultName(id) {
  if (!id) return '?';
  if (id.otherId) return OTHER_NAMES[id.otherId] || id.otherId.replace(/^OtherAction/, '');
  if (id.itemId != null) return `Gegenstand ${id.itemId}`;
  return `Zauber ${id.spellId}`;
}

const CMP = { OpEq: '=', OpNe: '≠', OpLt: '<', OpLe: '≤', OpGt: '>', OpGe: '≥' };
const MATH = { OpAdd: '+', OpSub: '−', OpMul: '×', OpDiv: '÷' };

const SIMPLE = {
  currentTime: 'Kampfzeit',
  currentTimePercent: 'Kampfzeit %',
  remainingTime: 'verbleibende Kampfzeit',
  remainingTimePercent: 'verbleibende Kampfzeit %',
  numberTargets: 'Anzahl Ziele',
  currentMana: 'Mana',
  currentManaPercent: 'Mana %',
  maxMana: 'max. Mana',
  currentRage: 'Wut',
  currentEnergy: 'Energie',
  maxEnergy: 'max. Energie',
  currentComboPoints: 'Kombopunkte',
  currentHealth: 'Leben',
  currentHealthPercent: 'Leben %',
  gcdIsReady: 'GCD bereit',
  gcdTimeToReady: 'Zeit bis GCD bereit',
  inputDelay: 'Eingabeverzögerung',
  isExecutePhase: 'Ausführungsphase',
  unitDistance: 'Abstand zum Ziel',
  frontOfTarget: 'vor dem Ziel',
};

function nm(id, nameOf) {
  const n = nameOf ? nameOf(id) : null;
  let s = n || defaultName(id);
  if (id && id.rank) s += ` (Rang ${id.rank})`;
  return s;
}

function paren(text, needs) {
  return needs ? `(${text})` : text;
}

function camelWords(k) {
  return k.replace(/([A-Z])/g, ' $1').toLowerCase();
}

/** Findet die erste ActionID in einem beliebigen Teilbaum. */
function firstId(obj) {
  if (!obj || typeof obj !== 'object') return null;
  for (const [k, v] of Object.entries(obj)) {
    if ((k === 'spellId' || k === 'auraId' || k === 'conjuredId' || k === 'itemId') && v && typeof v === 'object') return v;
    const r = firstId(v);
    if (r) return r;
  }
  return null;
}

export function valueToText(v, nameOf, parentOp) {
  if (!v || typeof v !== 'object') return '?';
  const [k, a] = Object.entries(v)[0] || [];
  if (!k) return '?';
  const args = a || {};
  switch (k) {
    case 'const': return String(args.val);
    case 'variableRef': return `$${args.name}`;
    case 'and': {
      const t = (args.vals || []).map((x) => valueToText(x, nameOf, 'and')).join(' und ');
      return paren(t, parentOp === 'not' || parentOp === 'or');
    }
    case 'or': {
      const t = (args.vals || []).map((x) => valueToText(x, nameOf, 'or')).join(' oder ');
      return paren(t, parentOp === 'and' || parentOp === 'not');
    }
    case 'not': return `nicht ${valueToText(args.val, nameOf, 'not')}`;
    case 'cmp': return `${valueToText(args.lhs, nameOf, 'cmp')} ${CMP[args.op] || args.op} ${valueToText(args.rhs, nameOf, 'cmp')}`;
    case 'math': return paren(`${valueToText(args.lhs, nameOf, 'math')} ${MATH[args.op] || args.op} ${valueToText(args.rhs, nameOf, 'math')}`, parentOp === 'math');
    case 'max': return `max(${(args.vals || []).map((x) => valueToText(x, nameOf)).join(', ')})`;
    case 'min': return `min(${(args.vals || []).map((x) => valueToText(x, nameOf)).join(', ')})`;
    case 'auraIsActive':
    case 'auraIsActiveWithReactionTime': return `${nm(args.auraId, nameOf)} aktiv`;
    case 'auraIsInactive':
    case 'auraIsInactiveWithReactionTime': return `${nm(args.auraId, nameOf)} nicht aktiv`;
    case 'auraNumStacks': return `Stapel ${nm(args.auraId, nameOf)}`;
    case 'auraRemainingTime': return `Restdauer ${nm(args.auraId, nameOf)}`;
    case 'dotIsActive': return `DoT ${nm(args.spellId, nameOf)} aktiv`;
    case 'dotRemainingTime': return `Restdauer DoT ${nm(args.spellId, nameOf)}`;
    case 'dotIsActiveOnAllTargets': return `DoT ${nm(args.spellId, nameOf)} auf allen Zielen`;
    case 'spellIsReady': return `${nm(args.spellId, nameOf)} bereit`;
    case 'spellCanCast': return `${nm(args.spellId, nameOf)} wirkbar`;
    case 'spellIsKnown': return `${nm(args.spellId, nameOf)} bekannt`;
    case 'spellTimeToReady': return `Abklingzeit ${nm(args.spellId, nameOf)}`;
    case 'spellIsCasting': return `wirkt gerade ${nm(args.spellId, nameOf)}`;
    case 'spellIsChanneling': return `kanalisiert gerade ${nm(args.spellId, nameOf)}`;
    case 'spellCastTime': return `Zauberzeit ${nm(args.spellId, nameOf)}`;
    case 'spellTravelTime': return `Flugzeit ${nm(args.spellId, nameOf)}`;
    case 'spellGcdHastedDuration': return `GCD von ${nm(args.spellId, nameOf)}`;
    case 'spellIsHitCapped': return `${nm(args.spellId, nameOf)} am Treffer-Cap`;
    case 'selectedConjured': return `${nm(args.conjuredId, nameOf)} ausgewählt`;
    case 'isExecutePhase': return `Ausführungsphase (${String(args.threshold || '').replace(/^E/, '<')} %)`;
    default: {
      if (SIMPLE[k]) return SIMPLE[k];
      const id = firstId(args);
      return id ? `${camelWords(k)}(${nm(id, nameOf)})` : camelWords(k);
    }
  }
}

export function actionToText(act, nameOf) {
  if (!act) return '?';
  const entries = Object.entries(act).filter(([k]) => k !== 'condition');
  const [k, a] = entries[0] || [];
  const args = a || {};
  let t;
  switch (k) {
    case 'castSpell': t = `Wirke ${nm(args.spellId, nameOf)}`; break;
    case 'channelSpell': t = `Kanalisiere ${nm(args.spellId, nameOf)}`; break;
    case 'multidot': t = `${nm(args.spellId, nameOf)} auf bis zu ${args.maxDots || 1} Ziele`; break;
    case 'groupReference': t = `Gruppe „${args.groupName}“`; break;
    case 'sequence': t = `Sequenz „${args.name || ''}“: ${(args.actions || []).map((x) => actionToText(x, nameOf)).join(' → ')}`; break;
    case 'strictSequence': t = `Feste Folge: ${(args.actions || []).map((x) => actionToText(x, nameOf)).join(' → ')}`; break;
    case 'resetSequence': t = `Sequenz „${args.sequenceName || ''}“ zurücksetzen`; break;
    case 'autocastOtherCooldowns': t = 'Sonstige Abklingzeiten automatisch'; break;
    case 'castAllStatBuffCooldowns': t = 'Alle Wert-Buff-Abklingzeiten'; break;
    case 'wait': t = `Warten ${args.duration ? valueToText(args.duration, nameOf) : ''}`.trim(); break;
    case 'waitUntil': t = `Warten bis ${valueToText(args.condition, nameOf)}`; break;
    case 'changeTarget': t = 'Ziel wechseln'; break;
    case 'cancelAura': t = `${nm(args.auraId, nameOf)} abbrechen`; break;
    case 'activateAura': t = `${nm(args.auraId, nameOf)} aktivieren`; break;
    case 'itemSwap': t = 'Waffenwechsel'; break;
    case 'move': t = 'Bewegen'; break;
    default: {
      const id = k ? firstId(args) : null;
      t = k ? (id ? `${camelWords(k)} ${nm(id, nameOf)}` : camelWords(k)) : '?';
    }
  }
  if (act.condition) t += ` – wenn ${valueToText(act.condition, nameOf)}`;
  return t;
}

/** Hauptaktion einer APL-Aktion (ohne Bedingung): { type, args } */
export function mainAction(act) {
  const e = Object.entries(act || {}).find(([k]) => k !== 'condition');
  return e ? { type: e[0], args: e[1] || {} } : { type: null, args: {} };
}
