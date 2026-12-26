import test from 'node:test';
import assert from 'node:assert/strict';
import { nameVariants, matchScore } from '../server/characters.js';

const names = (q) => nameVariants(q).map((v) => v.name);

test('Schreibweisen werden zu Vor- und Nachname', () => {
  for (const q of ['Cherry Flavor', '  Cherry   Flavor ', 'Cherry-Flavor', 'Cherry_Flavor']) assert.deepEqual(names(q), ['Cherry Flavor'], q);
  assert.ok(names('CherryFlavor').includes('Cherry Flavor'));
  assert.ok(names('CherryFlavor-Normal').includes('Cherry Flavor'));
  assert.deepEqual(nameVariants('Cherry Flavor-Normal'), [{ name: 'Cherry Flavor', server: 'normal', region: null }]);
  assert.equal(nameVariants('Cherry Flavor (Roleplay PvP) EU')[0].server, 'roleplay-pvp');
  assert.equal(nameVariants('Cherry Flavor (Roleplay PvP) EU')[0].region, 'EU');
  assert.equal(names('Mr Normal')[0], 'Mr Normal', 'ein Nachname wird nicht als Server gelesen');
  assert.equal(names('Øjun Legoat')[0], 'Øjun Legoat');
  assert.deepEqual(names(' - '), []);
});

test('Bekannte Spieler: Teilnamen, Sonderzeichen und unbekannte Region', () => {
  const c = { name: 'Øjun Legoat', server: 'Normal' };
  assert.equal(matchScore(c, { name: 'ojun legoat' }), 3);
  assert.equal(matchScore(c, { name: 'Lego' }), 2, 'auch der Nachname');
  assert.equal(matchScore(c, { name: 'goat' }), 1);
  assert.equal(matchScore(c, { name: 'Lego', region: 'EU' }), 2, 'Region unbekannt: nicht ausblenden');
  assert.equal(matchScore({ ...c, region: 'US' }, { name: 'Lego', region: 'EU' }), 0);
  assert.equal(matchScore(c, { name: 'Lego', server: 'pvp' }), 0);
  assert.equal(matchScore(c, { name: '홍길동' }), 0, 'andere Schriften treffen nicht jeden');
});
