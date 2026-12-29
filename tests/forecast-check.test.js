'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fetchForecastCheck } = require('../forecast-check');

const now = Date.parse('2026-12-29T16:00:00Z');
const updated = 'Tue, 29 Dec 2026 15:00:00 GMT';
const base = {
  entry: { id: 60123456 },
  next: { id: 18, deadline_time: '2026-12-29T18:00:00Z' },
  fixtures: [{ id: 175, event: 18, team_h: 1, team_a: 2 }],
  boot: { elements: [
    { id: 1, team: 1, element_type: 4, web_name: 'A' },
    { id: 2, team: 2, element_type: 3, web_name: 'B' },
    { id: 3, team: 1, element_type: 3, web_name: 'B' },
    { id: 4, team: 2, element_type: 1, web_name: 'Ç, "D"' },
    { id: 5, team: 3, element_type: 2, web_name: 'Blank' },
  ] },
};
const first = { id: 1, name: 'A', teamId: 1, position: 'F', points: [4.7, 9], minutes: [75, 90],
  fixtureRoleForecasts: [{ gameweek: 18, fixtureId: 175 }, { gameweek: 19, fixtureId: 190 }] };
const second = { ...first, id: 2, name: 'B', teamId: 2, position: 'M', points: [0], minutes: [0] };
const wild = { gameweeks: [18, 19], players: [first, second] };
const header = 'Player,GW18 xPts,GW18 to GW23 xPts,GW18 chance of 10+ (%)';
const csv = [header, '"A",4.20,22.50,6.0', '"B",6.00,30.00,10', '"Ç, ""D""",0.00,22.50,4.5',
  '"Blank",3.0,21.10,3.2'].join('\r\n');
function compare({ json = wild, text = csv, data = base, headers = { 'last-modified': updated } } = {}) {
  return fetchForecastCheck(data, { now, fetchImpl: async url =>
    new Response(url.endsWith('.csv') ? text : JSON.stringify(json), { headers }) });
}

test('current-week predictions match by ID or unambiguous CSV name, including zeros', async () => {
  const check = await compare();
  assert.equal(check.gw, 18);
  assert.deepEqual(check.byId, {
    1: { wild: 4.7, wildMinutes: 75, inside: 4.2 },
    2: { wild: 0, wildMinutes: 0 },
    4: { inside: 0 },
  });
  assert.deepEqual(check.sources.map(s => [s.key, s.count, s.error, s.updatedAt]), [
    ['wild', 2, null, '2026-12-29T15:00:00.000Z'],
    ['inside', 2, null, '2026-12-29T15:00:00.000Z'],
  ]);
});

test('wrong gameweek, wrong fixture and stale or undated CSV never leak through', async () => {
  const wrong = await compare({ json: { ...wild, gameweeks: [17, 18] }, text: csv.replace('GW18', 'GW17') });
  assert.deepEqual(wrong.byId, {});
  assert.ok(wrong.sources.every(s => s.error));
  const fixture = await compare({ data: { ...base, fixtures: [{ ...base.fixtures[0], id: 170 }] } });
  assert.equal(fixture.sources[0].count, 0);
  assert.equal(fixture.byId[1].inside, 4.2);
  const old = await compare({ headers: { 'last-modified': 'Mon, 29 Dec 2025 15:00:00 GMT', date: updated } });
  assert.deepEqual(old.byId, {});
  const undated = await compare({ headers: {} });
  assert.equal(undated.sources[1].count, 0);
  const dated = await compare({ headers: { date: updated } });
  assert.equal(dated.sources[1].updatedAt, null);
  assert.equal(dated.byId[1].inside, 4.2);
});

test('skip ambiguous rows, invalid values, name, club and position mismatches', async () => {
  const duplicate = await compare({ json: { ...wild, players: [first, first, second] },
    text: csv + '\n"A",6,30,1' });
  assert.equal(duplicate.byId[1], undefined);
  for (const change of [{ name: 'Z' }, { teamId: 2 }, { position: 'G' }, { points: [null] },
    { points: ['4'] }, { points: [1000] }, { canSelect: false }]) {
    const check = await compare({ json: { ...wild, players: [{ ...first, ...change }, second] },
      text: header + '\n"A",,22.50,6' });
    assert.equal(check.byId[1], undefined);
    assert.equal(check.byId[2].wild, 0);
  }
});

test('minutes are optional and limited by the matched fixture count', async () => {
  const player = { ...first, minutes: [150] };
  const single = await compare({ json: { ...wild, players: [player] } });
  assert.deepEqual(single.byId[1], { wild: 4.7, inside: 4.2 });
  const double = await compare({
    data: { ...base, fixtures: [...base.fixtures, { ...base.fixtures[0], id: 191 }] },
    json: { ...wild, players: [{ ...player,
      fixtureRoleForecasts: [...player.fixtureRoleForecasts, { gameweek: 18, fixtureId: 191 }] }] },
  });
  assert.equal(double.byId[1].wildMinutes, 150);
});

test('use fixed anonymous URLs and isolate outages without exposing third-party content', async () => {
  const calls = [];
  const partial = await fetchForecastCheck(base, { now, fetchImpl: async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('.csv')) throw Error('<script>secret</script>');
    return new Response(JSON.stringify(wild));
  } });
  assert.deepEqual(calls.map(c => c.url), [
    'https://fplwildcard.com/api/projections/browse/', 'https://insidefantasy.com/projections.csv',
  ]);
  for (const { options } of calls) {
    assert.ok(options.signal instanceof AbortSignal);
    assert.deepEqual(options, { signal: options.signal, credentials: 'omit', redirect: 'error' });
  }
  assert.ok(!JSON.stringify(partial).includes('secret'));
  assert.equal(partial.byId[1].wild, 4.7);
  assert.equal(partial.sources[1].count, 0);
  const offline = await fetchForecastCheck(base, { now, fetchImpl: async () => { throw Error('offline'); } });
  assert.deepEqual(offline.byId, {});
  assert.ok(offline.sources.every(s => s.error));
});

test('skip downloads once the deadline passes, fixtures start or no gameweek remains', async () => {
  let calls = 0;
  for (const data of [
    { ...base, next: null },
    { ...base, next: { ...base.next, deadline_time: new Date(now).toISOString() } },
    { ...base, next: { ...base.next, is_next: false } },
    { ...base, current: { id: 17, deadline_time: '2027-12-26T12:00:00Z' },
      next: { id: 18, deadline_time: '2027-12-29T18:00:00Z' } },
    { ...base, fixtures: [{ ...base.fixtures[0], started: true }] },
  ]) {
    const result = await fetchForecastCheck(data, { now, fetchImpl: async () => { calls++; } });
    assert.deepEqual(result.sources, []);
  }
  assert.equal(calls, 0);
});

test('a feed can recover once from a timeout without retrying the other source', async () => {
  let attempts = 0, csvCalls = 0;
  const fetchImpl = async url => {
    if (url.endsWith('.csv')) {
      csvCalls++;
      return new Response(csv, { headers: { date: updated } });
    }
    if (++attempts !== 2) throw new DOMException('slow', 'TimeoutError');
    return new Response(JSON.stringify(wild));
  };
  const recovered = await fetchForecastCheck(base, { now, fetchImpl });
  assert.equal(recovered.byId[1].wild, 4.7);
  assert.equal(attempts, 2);
  assert.equal(csvCalls, 1);
  const partial = await fetchForecastCheck(base, { now, fetchImpl });
  assert.equal(partial.sources[0].error, 'Timed out');
  assert.equal(attempts, 4);
  assert.deepEqual(partial.byId[1], { inside: 4.2 });
});
