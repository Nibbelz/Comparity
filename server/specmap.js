// Zuordnung der WoWSims-Specs (nur Damage Dealer) zu Warcraft-Logs-Klassen und GitHub-Ordnern.
// Schlüssel ist der "className" der Sim-Konfiguration, der sich zwischen Builds nicht ändert.

export const DPS_SPECS = {
  'balance-druid-sim-ui': {
    key: 'druid/balance', label: 'Druide – Gleichgewicht', wclClass: 'Druid', wclSpecs: ['Balance'],
    github: 'ui/specs/druid/balance', gcd: 1.5,
  },
  'feral-druid-sim-ui': {
    key: 'druid/feralcat', label: 'Druide – Wilder Kampf (Katze)', wclClass: 'Druid', wclSpecs: ['Feral', 'Cat', 'Kitty'],
    github: 'ui/specs/druid/feralcat', gcd: 1.0,
  },
  'hunter-sim-ui': {
    key: 'hunter/dps', label: 'Jäger', wclClass: 'Hunter', wclSpecs: ['BeastMastery', 'Marksmanship', 'Survival'],
    github: 'ui/specs/hunter/dps', gcd: 1.5,
  },
  'mage-sim-ui': {
    key: 'mage/dps', label: 'Magier', wclClass: 'Mage', wclSpecs: ['Arcane', 'Fire', 'Frost'],
    github: 'ui/specs/mage/dps', gcd: 1.5,
    rotationHints: { Arcane: 'Arcane', Fire: 'Fire', Frost: 'Frost' },
  },
  'retribution-paladin-sim-ui': {
    key: 'paladin/retribution', label: 'Paladin – Vergeltung', wclClass: 'Paladin', wclSpecs: ['Retribution'],
    github: 'ui/specs/paladin/retribution', gcd: 1.5,
  },
  'priest-sim-ui': {
    key: 'priest/dps', label: 'Priester – Schatten', wclClass: 'Priest', wclSpecs: ['Shadow'],
    github: 'ui/specs/priest/dps', gcd: 1.5,
  },
  'rogue-sim-ui': {
    key: 'rogue/dps', label: 'Schurke', wclClass: 'Rogue', wclSpecs: ['Assassination', 'Combat', 'Subtlety'],
    github: 'ui/specs/rogue/dps', gcd: 1.0,
  },
  'elemental-shaman-sim-ui': {
    key: 'shaman/elemental', label: 'Schamane – Elementar', wclClass: 'Shaman', wclSpecs: ['Elemental'],
    github: 'ui/specs/shaman/elemental', gcd: 1.5,
  },
  'enhancement-shaman-sim-ui': {
    key: 'shaman/enhancement', label: 'Schamane – Verstärkung', wclClass: 'Shaman', wclSpecs: ['Enhancement'],
    github: 'ui/specs/shaman/enhancement', gcd: 1.5,
  },
  'warlock-sim-ui': {
    key: 'warlock/dps', label: 'Hexenmeister', wclClass: 'Warlock', wclSpecs: ['Affliction', 'Demonology', 'Destruction'],
    github: 'ui/specs/warlock/dps', gcd: 1.5,
    rotationHints: { Affliction: 'Aff (Wrack)', Demonology: 'Demo (Fire Brand)', Destruction: 'Destro' },
  },
  'dps-warrior-sim-ui': {
    key: 'warrior/dps', label: 'Krieger', wclClass: 'Warrior', wclSpecs: ['Arms', 'Fury'],
    github: 'ui/specs/warrior/dps', gcd: 1.5,
    rotationHints: { Arms: 'Arms', Fury: 'Fury' },
  },
};

export const DPS_CLASS_NAMES = Object.keys(DPS_SPECS);

/** Findet die Sim-Specs, die zu einer Warcraft-Logs-Klasse (und optional Spec) passen. */
export function specsForWcl(wclClass, wclSpec) {
  const all = Object.entries(DPS_SPECS).filter(([, s]) => s.wclClass === wclClass);
  if (!wclSpec) return all;
  const exact = all.filter(([, s]) => s.wclSpecs.some((x) => x.toLowerCase() === String(wclSpec).toLowerCase()));
  return exact.length ? exact : all;
}
