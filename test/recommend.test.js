// Unit tests for the recommendation engine. Run with: npm test
import assert from 'node:assert/strict';
import { optimalLineup, waiverRecommendations, tradeRecommendations, replacementLevels, startSitAdvice, analyzeTrade } from '../src/recommend.js';

let n = 0;
const P = (id, pos, projection, extra = {}) => ({ id, name: id, pos, projection, seasonProjection: projection * 17, hasProjection: true, confidence: 'high', spread: 0, ...extra });
const players = {};
[
  P('qb1', 'QB', 20), P('qb2', 'QB', 14),
  P('rb1', 'RB', 15), P('rb2', 'RB', 9), P('rb3', 'RB', 6),
  P('wr1', 'WR', 16), P('wr2', 'WR', 12), P('wr3', 'WR', 11),
  P('te1', 'TE', 8),
  P('k1', 'K', 8), P('d1', 'DEF', 7),
  P('rbInj', 'RB', 18, { injury: 'Out' }),
  P('faRB', 'RB', 13), P('faWR', 'WR', 5),
  P('oRB', 'RB', 17), P('oWR', 'WR', 8), P('oQB', 'QB', 21), P('oTE', 'TE', 5),
].forEach((p) => (players[p.id] = p));

const slots = { QB: 1, RB: 2, WR: 2, TE: 1, FLEX: 1, K: 1, DEF: 1 };
const team = { playerIds: ['qb1', 'qb2', 'rb1', 'rb2', 'rb3', 'rbInj', 'wr1', 'wr2', 'wr3', 'te1', 'k1', 'd1'], rosterSlots: slots, benchSize: 3 };

function test(name, fn) {
  fn();
  n++;
  console.log(`ok - ${name}`);
}

test('optimal lineup fills dedicated slots, then flex, and skips injured players', () => {
  const l = optimalLineup(team.playerIds, slots, players);
  const ids = l.starters.map((s) => s.id);
  assert.equal(l.starters.find((s) => s.slot === 'FLEX').id, 'wr3');
  assert.ok(!ids.includes('rbInj'));
  assert.equal(l.total, 20 + 15 + 9 + 16 + 12 + 8 + 11 + 8 + 7);
});

test('start/sit suggests swapping an injured starter out', () => {
  const { advice } = startSitAdvice({ ...team, starterIds: ['qb1', 'rb1', 'rbInj', 'wr1', 'wr2', 'te1', 'wr3', 'k1', 'd1'] }, players);
  assert.equal(advice[0].type, 'swap');
  assert.match(advice[0].text, /Start rb2/);
});

test('waiver pickup recommends a free agent that beats a starter and drops a bench player', () => {
  const recs = waiverRecommendations(team, players, ['faRB', 'faWR']);
  assert.equal(recs[0].addId, 'faRB');
  assert.ok(recs[0].weeklyGain > 0);
  assert.ok(!['qb1', 'rb1', 'wr1'].includes(recs[0].dropId));
  assert.ok(!recs.some((r) => r.addId === 'faWR'), 'should not recommend a worse player');
});

test('league trades improve my lineup without making the partner worse', () => {
  const other = { id: 't2', name: 'Rival', playerIds: ['oRB', 'oWR', 'oQB', 'oTE'] };
  const levels = replacementLevels(Object.values(players), slots, 2);
  const trades = tradeRecommendations(team, players, { otherTeams: [other], levels });
  for (const t of trades) {
    assert.ok(t.myGain > 0);
    assert.ok(t.theirGain >= -0.5);
  }
});

test('trade analyzer: upgrade at a weak spot grades well and partner acceptance is estimated', () => {
  const other = { id: 't2', name: 'Rival', playerIds: ['oRB', 'oWR', 'oQB', 'oTE'] };
  const levels = replacementLevels(Object.values(players), slots, 2);
  const r = analyzeTrade(team, players, { give: ['qb2', 'rb3'], get: ['oRB'], partner: other, levels });
  assert.equal(r.valid, true);
  assert.ok(r.my.rosGain > 0, 'getting a 17-pt RB for a backup QB and RB3 should help');
  assert.ok(['A', 'B'].includes(r.grade));
  assert.ok(['likely', 'possible', 'unlikely'].includes(r.partner.likelihood));
  assert.ok(r.entering.includes('oRB'));
  assert.ok(r.feedback.some((f) => /Consolidation/.test(f.text)));
});

test('trade analyzer: giving a stud for a scrub grades badly', () => {
  const levels = replacementLevels(Object.values(players), slots, 2);
  const r = analyzeTrade(team, players, { give: ['qb1'], get: ['faWR'], levels });
  assert.equal(r.valid, true);
  assert.ok(r.my.rosGain < 0);
  assert.ok(['D', 'F'].includes(r.grade));
  assert.equal(r.fairness, 'they win');
});

test('trade analyzer: rejects players that are on the wrong side', () => {
  const levels = replacementLevels(Object.values(players), slots, 2);
  const other = { id: 't2', name: 'Rival', playerIds: ['oRB'] };
  const r = analyzeTrade(team, players, { give: ['faRB'], get: ['wr1', 'oWR'], partner: other, levels });
  assert.equal(r.valid, false);
  assert.equal(r.errors.length, 3); // faRB not mine, wr1 already mine, oWR not on Rival
});

console.log(`\n${n} tests passed`);
