'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { CONFIG, buildFreeHitSquad } = require('../fpl');

function player(id, pos, cost, points, team = Math.ceil(id / 3), p60 = points ? 0.9 : 0) {
  return { id, pos, team, cost, status: 'a', avail: 1, rates: { matches: 12, p60 },
    x: [points], xNext: points, cap: [points] };
}

function draft(bank, extras = []) {
  const xi = [...'GDDDMMMMFFF'].map((p, i) =>
    player(i + 1, { G: 'GKP', D: 'DEF', M: 'MID', F: 'FWD' }[p], 50, 8 + i));
  const squad = xi.concat(player(12, 'GKP', 38, 0, 8), player(13, 'DEF', 39, 0),
    player(14, 'DEF', 47, 3), player(15, 'MID', 43, 0));
  const prices = Object.fromEntries(squad.map(p => [p.id, { sell: p.id === 14 ? 42 : p.cost }]));
  const all = squad.concat(extras);
  const projections = new Map(all.map(p => [p.id, p]));
  const elements = new Map(all.map(p => [p.id, { id: p.id, status: p.status, now_cost: p.cost,
    element_type: { GKP: 1, DEF: 2, MID: 3, FWD: 4 }[p.pos] }]));
  const ctx = { cfg: CONFIG, squadIds: squad.map(p => p.id), prices, bank, teamLimit: 3, elements, projections };
  const fh = buildFreeHitSquad(ctx, squad, extras.filter(p => p.rates.p60 >= CONFIG.transfers.minStartChance));
  assert.equal(new Set(fh.squad.map(p => p.id)).size, 15);
  assert.deepEqual(fh.xi.map(p => p.id).sort((a,b) => a-b), xi.map(p => p.id));
  assert.equal(fh.captain.id, 11);
  assert.equal(fh.gw0Total, 161);
  assert.equal(fh.left, bank + fh.outs.reduce((s,p) => s + prices[p.id].sell, 0)
    - fh.ins.reduce((s,p) => s + p.cost, 0));
  assert.ok(fh.left >= 0);
  for (const p of fh.squad) assert.ok(fh.squad.filter(q => q.team === p.team).length <= 3);
  return fh;
}

test('Free Hit buys three regular outfield reserves before a keeper upgrade', () => {
  const fh = draft(10, [player(16, 'GKP', 48, 5), player(17, 'DEF', 43, 3.1),
    player(18, 'MID', 49, 3.2), player(19, 'MID', 43, 4, 7, 0.45)]);
  assert.deepEqual(fh.bench.map(p => p.id), [18, 17, 14, 12]);
  assert.equal(fh.left, 0);
});

test('Free Hit weighs keeper points against outfield gains and keeps selling discounts', () => {
  const options = [player(16, 'GKP', 42, 4), player(17, 'DEF', 43, 3.1), player(18, 'MID', 49, 3.2)];
  const close = draft(14, options.concat(player(19, 'MID', 53, 3.3)));
  assert.deepEqual(close.bench.map(p => p.id), [16, 18, 17, 14]);
  const better = draft(14, options.concat(player(19, 'MID', 53, 3.5)));
  assert.deepEqual(better.bench.map(p => p.id), [19, 17, 14, 12]);
});

test('Free Hit reserves respect the club limit across positions even on a tight budget', () => {
  // Two starters already play for club 4. Spending the third slot on its
  // defender blocks the only affordable regular midfielder.
  const fh = draft(10, [player(16, 'DEF', 42, 4, 4), player(17, 'DEF', 43, 3.1),
    player(18, 'MID', 49, 3.2, 4), player(19, 'MID', 47, 5, 1)]);
  assert.deepEqual(fh.bench.map(p => p.id), [18, 17, 14, 12]);
  assert.equal(fh.left, 0);
});

test('Free Hit accepts zero-point reserves when there is no upgrade budget', () => {
  const fh = draft(0, [player(16, 'DEF', 43, 4), player(17, 'MID', 44, 5)]);
  assert.deepEqual(fh.bench.map(p => p.id).sort((a,b) => a-b), [12, 13, 14, 15]);
  assert.equal(fh.left, 0);
});

test('Free Hit bench upgrades cannot promote a minutes risk over an eligible starter', () => {
  const fh = draft(2, [player(16, 'GKP', 39, 10, 6, 0.2), player(17, 'MID', 44, 14, 6, 0.2)]);
  assert.deepEqual(fh.ins, []);
  assert.equal(fh.left, 2);
});

test('Free Hit skips an XI that can only be funded by promoting an ineligible reserve', () => {
  // The £0.2m defender upgrade requires a cheap keeper who would take the
  // starting spot, either outright or on the planner's player-ID tiebreak.
  for (const points of [10, 8]) {
    const fh = draft(0, [player(0, 'GKP', 36, points, 6, 0.2), player(17, 'DEF', 52, 10.5)]);
    assert.deepEqual(fh.ins, []);
    assert.equal(fh.left, 0);
  }
});
