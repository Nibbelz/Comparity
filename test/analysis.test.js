import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildTimeline, normName, resourceAt } from '../server/analysis/timeline.js';
import { analyzePlayer, estimateCooldowns, detectOffGcd, deadIntervals } from '../server/analysis/analyze.js';
import { AplEvaluator, parseConst } from '../server/analysis/apl-eval.js';
import { readTalents, cooldownsWithTalents } from '../server/spelldata.js';
import { actionToText } from '../public/shared/apl-text.js';
import { parseSiml, simlRowRefs, slugToName } from '../server/siml.js';

const MF = 9835; const IS = 24977; const WRATH = 9912; const SF = 9876; const ECL = 408255;
const names = new Map([[MF, 'Moonfire'], [IS, 'Insect Swarm'], [WRATH, 'Wrath'], [SF, 'Starfire'], [ECL, 'Eclipse']]);

// Eulen-APL aus der lokalen Sim (in data/rotations.json), damit der Test die echte Rotation prüft
function balanceRotation() {
  const r = JSON.parse(fs.readFileSync(new URL('../data/rotations.json', import.meta.url), 'utf8'));
  const spec = r.specs.find((s) => s.key === 'druid/balance');
  return { spec, rotation: spec.rotations[0] };
}

const P = 1; const BOSS = 10;
const ms = (s) => 1000 + s * 1000; // Kampf beginnt bei 1000 ms
const res = { resourceActor: 1, classResources: [{ type: 0, amount: 5000, max: 6000 }] };

function castEv(t, id, castTime = 0) {
  const out = [];
  if (castTime) out.push({ timestamp: ms(t), type: 'begincast', sourceID: P, targetID: BOSS, abilityGameID: id });
  out.push({ timestamp: ms(t + castTime), type: 'cast', sourceID: P, targetID: BOSS, abilityGameID: id, ...res });
  out.push({ timestamp: ms(t + castTime + 0.4), type: 'damage', sourceID: P, targetID: BOSS, abilityGameID: id, amount: 1000 });
  return out;
}

function scenario() {
  const events = [
    ...castEv(0, MF),
    { timestamp: ms(0.5), type: 'applydebuff', sourceID: P, targetID: BOSS, abilityGameID: MF },
    ...castEv(1.5, IS),
    { timestamp: ms(1.6), type: 'applydebuff', sourceID: P, targetID: BOSS, abilityGameID: IS },
    ...castEv(3, WRATH, 2),
    ...castEv(5, WRATH, 2),
    { timestamp: ms(7), type: 'applybuff', sourceID: P, targetID: P, abilityGameID: ECL },
    ...castEv(7, SF, 3),
    { timestamp: ms(10), type: 'removebuff', sourceID: P, targetID: P, abilityGameID: ECL },
    { timestamp: ms(12.5), type: 'removedebuff', sourceID: P, targetID: BOSS, abilityGameID: MF },
    ...castEv(13, WRATH, 2), // Fehler: Mondfeuer ist abgelaufen
    ...castEv(15, MF),
    { timestamp: ms(15.5), type: 'applydebuff', sourceID: P, targetID: BOSS, abilityGameID: MF },
  ];
  return buildTimeline({ events, fight: { startTime: ms(0), endTime: ms(60) }, playerId: P, abilityNames: names });
}

test('Konstanten werden mit Einheiten gelesen', () => {
  assert.equal(parseConst('80%'), 0.8);
  assert.equal(parseConst('2.5s'), 2.5);
  assert.equal(parseConst('50ms'), 0.05);
  assert.equal(parseConst('5'), 5);
});

test('Eulen-Rotation: richtige Casts sind ok, vergessenes Mondfeuer ist eine Abweichung', () => {
  const { spec, rotation } = balanceRotation();
  const tl = scenario();
  const cds = estimateCooldowns([tl], spec.gcd);
  const a = analyzePlayer({ tl, spec, rotation, cooldowns: cds, damageDone: 50000 });
  const byT = Object.fromEntries(a.decisions.map((d) => [d.t, d]));
  assert.equal(byT[0].status, 'ok', 'Mondfeuer zu Beginn');
  assert.equal(byT[1.5].status, 'ok', 'Insektenschwarm');
  assert.equal(byT[3].status, 'ok', 'Zorn als Füller');
  assert.equal(byT[7].status, 'ok', 'Sternenfeuer bei Eclipse');
  assert.equal(byT[13].status, 'abweichung', 'Zorn statt Mondfeuer');
  assert.equal(byT[13].expected, 'Moonfire');
  assert.equal(byT[15].status, 'ok');
  assert.equal(a.counts.abweichung, 1);
  assert.ok(a.rotationScore > 0.8 && a.rotationScore < 1);
  const mf = a.dotUptimes.find((d) => d.name === 'Moonfire');
  assert.ok(mf && mf.uptime > 0.9, 'Mondfeuer-Laufzeit auf dem Boss');
  assert.equal(Math.round(a.dps), Math.round(50000 / 60));
});

test('APL-Zeilen werden lesbar', () => {
  const { rotation } = balanceRotation();
  const text = actionToText(rotation.apl.priorityList.at(-1).action, (id) => rotation.names['s:' + id.spellId]);
  assert.equal(text, 'Wirke Wrath (Rang 8)');
});

test('siml: Zeilen, Notizen und Verweise', () => {
  const p = parseSiml('priority:\n  /// Notiz\n  cast moonfire if remaining_time <= 2.5s\n  multidot(insect_swarm, max_dots=4)\n      if remaining_time > 8s\n');
  assert.equal(p.priority.length, 2);
  assert.deepEqual(p.priority[0].notes, ['Notiz']);
  assert.match(p.priority[1].text, /if remaining_time > 8s/);
  assert.deepEqual(simlRowRefs('cast starfire if aura(eclipse).is_active').map((r) => r.slug), ['starfire', 'eclipse']);
  assert.equal(slugToName('seal_of_command_20920'), 'Seal of Command');
});

test('Rang-Zusätze werden ignoriert, GCD-freie Fähigkeiten erkannt', () => {
  assert.equal(normName('Incinerate (Rank 3)'), 'incinerate');
  assert.equal(normName('Heroic Strike'), 'heroicstrike');
  // Bloodthirst alle 6 s, dazwischen jeweils sofort ein „Quick Shot“: der ist GCD-frei.
  const casts = [];
  for (let t = 0; t < 60; t += 6) {
    casts.push({ t, end: t, id: 1, name: 'Bloodthirst' });
    casts.push({ t: t + 0.2, end: t + 0.2, id: 2, name: 'Quick Shot' });
    casts.push({ t: t + 1.5, end: t + 1.5, id: 3, name: 'Whirlwind' });
  }
  const off = detectOffGcd([{ casts }], 1.5);
  assert.ok(off.has('quickshot'));
  assert.ok(!off.has('bloodthirst'));
  assert.ok(!off.has('whirlwind'));
});

// ---- Pull-Buffs, Tod, Spieldaten ----
const spellData = JSON.parse(fs.readFileSync(new URL('../data/spell-data.json', import.meta.url), 'utf8'));
const fight60 = { startTime: ms(0), endTime: ms(60) };
const evalWith = (tl, opts = {}) => new AplEvaluator(tl, { priorityList: [] }, { nameOf: (id) => tl.abilityNames.get(id.spellId) || null, spells: spellData.spells, ...opts });

test('Buffs vom Pull gelten als aktiv, auch wenn das Log sie nie wieder erwähnt', () => {
  const events = [
    { timestamp: ms(0), type: 'combatantinfo', sourceID: P, auras: [{ ability: 501, name: 'Elixir', stacks: 1 }, { ability: 502, name: 'Kurz', stacks: 3 }] },
    { timestamp: ms(20), type: 'removebuff', sourceID: P, targetID: P, abilityGameID: 502 },
  ];
  const tl = buildTimeline({ events, fight: fight60, playerId: P, abilityNames: new Map() });
  const ev = evalWith(tl);
  const active = (id, t) => ev.value({ auraIsActive: { auraId: { spellId: id } } }, { t });
  assert.equal(active(501, 59), true);
  assert.equal(active(502, 10), true);
  assert.equal(active(502, 30), false);
  assert.equal(ev.value({ auraNumStacks: { auraId: { spellId: 502 } } }, { t: 10 }), 3);
  assert.equal(ev.value({ auraNumStacks: { auraId: { spellId: 999 } } }, { t: 10 }), 0, 'nie gesehen = nie aktiv');
});

test('Aktivzeit zählt nur die Zeit am Leben und keine Fähigkeiten ohne GCD', () => {
  const { spec, rotation } = balanceRotation();
  const events = [];
  for (let t = 0; t < 30; t += 1.5) events.push(...castEv(t, WRATH));
  const tl = buildTimeline({ events, fight: fight60, playerId: P, abilityNames: names });
  const run = (deaths) => analyzePlayer({ tl, spec, rotation, cooldowns: new Map(), damageDone: 1, deaths });
  assert.ok(Math.abs(run([]).activeTime - 0.5) < 0.01);
  const dead = run([{ t: 30 }]);
  assert.ok(dead.activeTime > 0.98, 'nach dem Tod läuft die Uhr nicht weiter');
  assert.equal(dead.aliveTime, 30);
  assert.deepEqual(deadIntervals(tl, [{ t: 10 }]), [[10, 12]], 'wiederbelebt: tot bis zum nächsten Cast');
});

test('Kombopunkte werden aus Gewinn und Verbrauch mitgerechnet', () => {
  const gain = (t, n) => ({ timestamp: ms(t), type: 'resourcechange', sourceID: P, targetID: P, abilityGameID: 1, resourceChange: n, resourceChangeType: 4 });
  const events = [gain(1, 2), gain(3, 2), gain(5, 2),
    { timestamp: ms(7), type: 'cast', sourceID: P, targetID: BOSS, abilityGameID: 2, resourceActor: 1, classResources: [{ type: 4, amount: 5, max: 5, cost: 5 }] },
    { timestamp: ms(7.01), type: 'resourcechange', sourceID: P, targetID: P, abilityGameID: 3, resourceChange: 1, resourceChangeType: 4 }];
  const tl = buildTimeline({ events, fight: fight60, playerId: P, abilityNames: new Map() });
  const cp = (t) => resourceAt(tl, 4, t)?.amount ?? 0;
  assert.equal(cp(1), 0, 'der Cast selbst sieht den Stand davor');
  assert.equal(cp(2), 2);
  assert.equal(cp(6), 5, 'höchstens 5');
  assert.equal(cp(7), 5);
  assert.equal(cp(8), 1, 'nach dem Finisher nur der neue Punkt');
});

test('Talente und Abklingzeiten aus den Spieldaten', () => {
  // Erdschock Rang 7: 6 s, mit 5/5 Reverberation 5 s
  const [def] = Object.entries(spellData.talents.shaman).find(([, d]) => d[0] === 16040);
  const T = readTalents([{ id: Number(def) - 4801, rank: 5 }], 'Shaman', spellData);
  assert.equal(T.ranks.get(16040), 5);
  assert.equal(cooldownsWithTalents(spellData.spells[10414], null).shared, 6);
  assert.equal(cooldownsWithTalents(spellData.spells[10414], T).shared, 5);
  // Unbekannte Talent-ID: Fehlendes gilt dann als unbekannt, nicht als „nicht geskillt“
  assert.equal(readTalents([{ id: 1, rank: 1 }], 'Shaman', spellData).complete, false);
  // Flammenschock und Erdschock teilen sich die Abklingzeit
  const FS = 29228; const ES = 10414;
  const tl = buildTimeline({ events: castEv(10, FS), fight: fight60, playerId: P, abilityNames: new Map([[FS, 'Flame Shock'], [ES, 'Earth Shock']]) });
  const ev = evalWith(tl);
  assert.equal(ev.spellReady({ spellId: ES }, 13), false);
  assert.equal(ev.spellReady({ spellId: ES }, 16.1), true);
});
