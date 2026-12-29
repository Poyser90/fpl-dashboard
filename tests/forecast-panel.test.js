'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { compareLineups, forecastPanel } = require('../forecast-panel');
const { CONFIG } = require('../fpl');
const settings = CONFIG.comparison;
const sources = [
  { key: 'wild', name: 'FPL Wildcard', count: 3, url: 'https://example.com/one' },
  { key: 'inside', name: 'Inside Fantasy', count: 3, url: 'https://example.com/two' },
];
const check = { gw: 18, sources, byId: {
  1: { wild: 5, wildMinutes: 75, inside: 6 },
  2: { wild: 4, wildMinutes: 74 },
  3: { wild: 0, wildMinutes: 0, inside: 0 },
  4: { wild: 4.75, wildMinutes: 89, inside: 4.1 },
} };
function player(id, xNext, chances = [1]) {
  return { id, name: 'Player ' + id, club: 'ABC', pos: 'MID', xNext, nextParts: {},
    rates: { mins90: 1 }, fixtures: [{ list: chances.map(chance => ({ chance })) }] };
}
const a = player(1, 5), b = player(2, 4), c = player(3, 3), d = player(4, 4);
const absent = player(5, 2);
const lineup = (captain, xi, bench = []) => ({ xi, captain, bench });

test('Free Hit changes score with captaincy and hits, dropping unchanged missing players', () => {
  const before = lineup(a, [a, b, absent]), after = lineup(d, [a, d, absent], [c]);
  const result = compareLineups(before, after, 'freehit', 4, check, settings);
  assert.equal(result.model, 4 + 2 * 4 - 5 - 4);
  assert.equal(result.comparisons[0].gain, 4 + 2 * 4.75 - 5 - 4);
  assert.equal(result.comparisons[1].gain, null); // b is missing
  assert.deepEqual(result.players.map(r => r.delta), [-1, 2, 0, -1]);
  assert.equal(result.players.at(-1).role, 'Out of XI');
});

test('count Triple Captain and Bench Boost once, including true zero and blank fixtures', () => {
  const blank = player(7, 0, []), normal = lineup(a, [a, absent], [c, blank]);
  const tc = compareLineups(normal, normal, '3xc', 0, check, settings);
  assert.equal(tc.model, 5);
  assert.deepEqual(tc.comparisons.map(c => c.gain), [5, 6]);
  const bb = compareLineups(normal, normal, 'bboost', 0, check, settings);
  assert.equal(bb.model, 3);
  assert.deepEqual(bb.comparisons.map(c => c.gain), [0, 0]);
  assert.equal(bb.players.at(-1).minutes, 0);
  assert.equal(bb.players.at(-1).pointsFlag, false);
});

test('minutes include availability across both legs and the thresholds are inclusive', () => {
  const double = player(1, 5, [1, 0.5]);
  const team = lineup(double, [double, d]);
  const result = compareLineups(null, team, 'none', -4, check, settings);
  assert.equal(result.model, 10);
  assert.equal(result.players[0].minutes, 135);
  assert.ok(result.players[0].minutesFlag);
  assert.ok(result.players[1].pointsFlag);
  assert.equal(result.players[1].minutesFlag, false);
  const single = compareLineups(null, lineup(a, [a]), 'none', 0, check, settings);
  assert.ok(single.players[0].minutesFlag);
});

test('rebuild alternatives exclude the bench, require meaningful evidence and never change totals', () => {
  const normal = lineup(d, [d], [c]);
  const result = compareLineups(normal, normal, 'wildcard', 0, check, settings, [a, b, c, d, absent]);
  assert.deepEqual(result.players.map(r => r.p.id), [4, 1]);
  assert.equal(result.players[1].role, 'Alternative');
  assert.equal(result.model, 0);
  assert.deepEqual(result.comparisons.map(c => c.gain), [0, 0]);
});

test('the panel discloses sign disagreements, escapes names and handles stale and offline sources', () => {
  const after = lineup(c, [{...c, name: '<player>', xNext: 6}]);
  const normal = lineup(a, [a]);
  const m = { ctx: { cfg: CONFIG, next: {id: 18}, pendingHit: 0, comparison: check },
    pick: 'roll', chips: { status: { freehit: { name: 'Free Hit' } }, recommended: 'freehit',
      normalSquad: normal, normalHit: 0, fh: {team: after} } };
  const panel = (key='freehit') => forecastPanel(m, key, s => s, s => s.replaceAll('<','&lt;'));
  assert.match(panel(), /No gain projected by FPL Wildcard and Inside Fantasy/);
  assert.match(panel(), /&lt;player>/);
  assert.doesNotMatch(panel(), /<player>|data-review="freehit" hidden/);
  assert.match(panel('none'), /data-review="none" hidden/);
  assert.match(panel('none'), /Projected XI and captain/);
  m.ctx.comparison = { ...check, gw: 17 };
  assert.equal(panel(), '');
  m.ctx.comparison = { ...check, sources: sources.map(s => ({...s,count:0,error:'Timed out'})), byId: {} };
  assert.match(panel(), /External forecasts unavailable/);
  m.ctx.comparison = null;
  assert.equal(panel(), '');
});
