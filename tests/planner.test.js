'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createPlanner } = require('../planner');
const { bestEleven, chipAvailability, CONFIG, countFreeTransfers, sellPrice } = require('../fpl');

function setup(overrides = {}) {
  const gws = [18,19,20,21,22];
  const players = [...'GGDDDDDMMMMMFFFDFD'].map((pos,i) => ({
    id:i+1, name:'Player ' + (i+1), team:Math.floor(i/3), club:'Team ' + Math.floor(i/3),
    pos: {G:'GKP',D:'DEF',M:'MID',F:'FWD'}[pos], x:gws.map(()=>2), cap:gws.map(()=>2), cost:50, sell:50,
  }));
  players[15].cost = 55;
  players[16].cost = 45;
  players[16].x = players[16].cap = [0,10,5,5,5]; // blank, double, single
  const D = {
    gws, players, bank:0, ft:1, cap:5, maxMoves:20, hitCost:4, teamLimit:3, banked:1,
    pending:0, pendingHit:0, squadIds:players.slice(0,15).map(p => p.id),
    chipOptions:gws.map(gw => ['3xc','freehit','wildcard','bboost'].map(chip => ({
      chip, key:chip + (gw <= 19 ? 1 : 2), remaining:1,
    }))),
    ...overrides,
  };
  return { D, ...createPlanner(D, bestEleven) };
}

test('revalidates saved groups after price and squad changes, retaining independent moves', () => {
  const { D, empty, replay } = setup({bank:5});
  const plan = empty();
  plan[0].groups = [[[3,16]],[[15,17]]];
  assert.deepEqual(replay(plan).errors, []);
  D.players[15].cost++;
  const result = replay(plan);
  assert.match(result.errors[0], /Short £0.1m/);
  assert.deepEqual(result.plan[0].groups, [[[15,17]]]);
  assert.equal(result.weeks[0].bank,10);
  D.squadIds[2]=18;
  assert.match(replay(plan).errors[0], /no longer/);
  assert.equal(plan[0].groups.length,2);
});

test('rejects malformed, wrong position, duplicates, missing players and fourth club picks', () => {
  const { D, empty, replay } = setup();
  D.players[17].team = 0;
  for (const [group, reason] of [
    [null,/Malformed/],[[[4,17]],/positions/],[[[3,4]],/already/],[[[3,999]],/missing/],
    [[[4,18]],/limit/],[[[3,18],[4,18]],/already/],[[[3,16],[3,18]],/no longer/],
  ]) {
    const plan = empty();
    plan[0].groups = [group];
    const result = replay(plan);
    assert.match(result.errors[0],reason);
    assert.deepEqual(result.weeks[0].ids,D.squadIds);
    assert.equal(result.weeks[0].hit,0);
  }
});

test('a jointly funded pair is atomic, rolls unused transfers and charges hits once', () => {
  const { empty,replay } = setup();
  const plan = empty();
  plan[0].groups = [[[3,16],[15,17]]];
  const {weeks,errors}=replay(plan);
  assert.deepEqual(errors,[]);
  assert.equal(weeks[0].bank,0);
  assert.equal(weeks[0].hit,4);
  assert.equal(weeks[0].net,20);
  assert.deepEqual(weeks.map(w=>w.nextFt),[1,2,3,4,5]);
  assert.equal(weeks[1].hit,0);
  assert.equal(weeks[1].gross,40);
  assert.equal(weeks[1].captain.id,17);
});

test('buybacks reset selling price and the move cap is enforced', () => {
  const { D,empty,replay }=setup({bank:10,maxMoves:2});
  D.players[2].sell=45;
  const plan=empty();
  plan[0].groups=[[[3,18]],[[18,3]],[[3,18]]];
  plan[1].groups=[[[3,18]]];
  const result=replay(plan);
  assert.match(result.errors[0],/Limit/);
  assert.equal(result.weeks[0].sell[3],50);
  assert.equal(result.weeks[1].bank,5);
});

test('rolling vs buying reflects hit and a double after a blank, and accounts for pending hits', () => {
  const { empty,compare }=setup({ft:0,pendingHit:4,pending:2});
  const [hold,now,later,custom]=compare(empty(),3,[15,17]);
  assert.equal(hold.total,68);
  assert.equal(now.hits,8);
  assert.equal(later.hits,4);
  assert.equal(later.total-now.total,4);
  assert.equal(custom.total,hold.total);
  assert.equal(later.weeks.length,3);
});

test('chip scoring, expiry, reuse and no consecutive Free Hits', () => {
  const { empty,replay }=setup();
  const plan=empty();
  plan[0].chip=plan[1].chip=plan[2].chip='3xc';
  plan[3].chip='bboost';
  let result=replay(plan);
  assert.deepEqual(result.weeks.map(w=>w.net),[26,24,26,32,24]);
  assert.match(result.errors[0],/GW19/);
  plan[1].chip=plan[2].chip='freehit';
  result=replay(plan);
  assert.match(result.errors[0],/GW20/);
  const status = chipAvailability({}, {chips:[{name:'freehit',event:19}]}, [],20,CONFIG);
  assert.equal(status.freehit.available,false);
});

test('Free Hit restores pre-pending squad, bank and transfers, Wildcard keeps changes', () => {
  const { D, empty,replay }=setup({bank:10,ft:0,pending:3,pendingHit:4,banked:2});
  D.revert={ids:D.squadIds.map(id=>id===3?18:id), bank:7, sell:{18:46}};
  const plan=empty();
  plan[0].groups=[[[3,16]]];
  for (const chip of ['freehit','wildcard']) {
    plan[0].chip=chip;
    const [now,next]=replay(plan).weeks;
    assert.equal(now.net,24);
    assert.equal(now.hit,0);
    assert.equal(now.bank,5);
    assert.equal(next.ft,2);
    assert.equal(next.bank,chip==='freehit'?7:5);
    assert.ok(next.ids.includes(chip==='freehit'?18:16));
  }
});

test('FT replay caps rolls and excludes chip weeks from prices and transfers', () => {
  const rows=Array.from({length:9},(_,i)=>({event:i+1,event_transfers:i===8?8:0}));
  assert.equal(countFreeTransfers(rows,[{event:9,name:'wildcard'}],5),5);
  assert.equal(countFreeTransfers(rows,[],5),1);
  assert.equal(sellPrice({id:1,now_cost:59},[{event:9,element_in:1,element_in_cost:58},
    {event:3,element_in:1,element_in_cost:50}],new Set([9])).sell,54);
});

function draftSetup() {
  const engine = setup({gw:18, generated:200, bank:10});
  const { D } = engine;
  const ids = D.squadIds.map(id => id===3 ? 16 : id);
  D.chips = { fhIds: ids, wcIds: ids };
  return engine;
}

test('a saved chip squad is compared by all 15 IDs, independently of pitch order', () => {
  const { D, differsFromDraft, empty, replay, loadDraft } = draftSetup();
  const old = empty();
  old[0] = {chip:'freehit', groups:[[[3,18]]]};
  old[1].groups = [[[15,17]]];
  const state = replay(old).weeks[0];
  assert.ok(differsFromDraft(state));
  const latest = replay(loadDraft(old, 'freehit'));
  assert.deepEqual(latest.errors, []);
  assert.deepEqual(latest.plan[1], old[1]);
  assert.deepEqual(old[0].groups, [[[3,18]]]);
  assert.equal(differsFromDraft(latest.weeks[0]), false);
  assert.equal(differsFromDraft({chip:'freehit',ids:D.chips.fhIds.slice().reverse()}),false);
  assert.equal(differsFromDraft({chip:'none',ids:D.squadIds}),false);
  D.chips.fhIds = null;
  assert.equal(differsFromDraft(state),false);
  assert.equal(loadDraft(old, 'freehit'), null);
});

test('only linked, unedited previews follow a newer build in the same gameweek', () => {
  const { empty, updatedPreview } = draftSetup();
  for (const chip of ['freehit','wildcard']) {
    const plan = empty();
    plan[0] = {chip, groups:[[[3,18]]]};
    const saved = {plan, followDraft:chip, gw:18, generated:100};
    const next = updatedPreview(saved);
    assert.deepEqual(next.errors, []);
    assert.deepEqual(next.plan[0].groups, [[[3,16]]]);
    assert.deepEqual(plan[0].groups, [[[3,18]]]);
    for (const override of [{gw:17}, {generated:200}, {generated:300}, {plan:next.plan},
      {followDraft:null}, {followDraft:undefined}, {followDraft:'none'}])
      assert.equal(updatedPreview({...saved,...override}), null);
  }
});

test('a refreshed Wildcard cannot silently invalidate a later transfer', () => {
  const { empty, replay, updatedPreview, loadDraft } = draftSetup();
  const plan = empty();
  plan[0] = {chip:'wildcard', groups:[[[3,18]]]};
  plan[1].groups = [[[18,3]]];
  assert.deepEqual(replay(plan).errors, []);
  assert.match(replay(loadDraft(plan,'wildcard')).errors[0],/no longer/);
  assert.equal(updatedPreview({plan, gw:18, generated:100, followDraft:'wildcard'}),null);
});
