'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { inspectData, errorBands, snapshot, metrics, archive } = require('../forecasts');

function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fpl-test-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const next={id:10,deadline_time:'2026-11-11T11:00:00Z',finished:false};
  const ctx={season:2026,version:'one',next,health:{issues:{}},current:{finished:true},
    data:{fixtures:[{event:10}],histories:{1:[{round:8,total_points:0},{round:9,total_points:4}],2:[{round:8,total_points:1}]}}};
  const players=[{id:1,xNext:7,fixtures:[{list:[{},{}]}]},{id:2,xNext:0,fixtures:[{list:[]}]}];
  const before=Date.parse(next.deadline_time)-1000;
  return {dir,ctx,next,players,before};
}

test('a forecast must precede a valid deadline, even if FPL still calls the event next', t=>{
  const {ctx,next,players,before}=fixture(t);
  assert.deepEqual(snapshot(ctx,players,before).rows,[[1,7,4],[2,0,0]]);
  assert.match(snapshot(ctx,players,before+1000).reason,/passed/);
  ctx.data.fixtures[0].started=true;
  assert.match(snapshot(ctx,players,before).reason,/started/);
  next.deadline_time=null;
  assert.match(snapshot(ctx,players,before).reason,/missing/);
});

test('first snapshot wins per version, only final checked results count and doubles use GW totals', async t=>{
  const {dir,ctx,next,players,before}=fixture(t);
  let calls=0;
  const fetchResults=async url=>{
    calls++;
    assert.equal(url,'event/10/live/');
    return {elements:[{id:1,stats:{total_points:10}},{id:2,stats:{total_points:0}}]};
  };
  const save=()=>archive(dir,2026,[next],fetchResults,snapshot(ctx,players,before));
  await save();
  players[0].xNext=10;
  await save();
  ctx.version='two';
  await save();
  next.finished=true;
  next.data_checked=false;
  assert.equal((await archive(dir,2026,[next],fetchResults)).scores.length,0);
  assert.equal(calls,0);
  next.data_checked=true;
  const {scores}=await archive(dir,2026,[next],fetchResults);
  assert.equal(scores.length,2);
  assert.equal(scores.find(r=>r.version==='one').mae,1.5);
  assert.equal(scores.find(r=>r.version==='two').mae,0);
  assert.equal(scores[0].baseline,3);
  await archive(dir,2026,[next],fetchResults);
  assert.equal(calls,1);
  next.deadline_time=new Date(before-1).toISOString();
  assert.equal((await archive(dir,2026,[next],fetchResults)).scores.length,0);
});

test('missing actuals are excluded, flagged and retried',async t=>{
  const {dir,ctx,next,players,before}=fixture(t);
  await archive(dir,2026,[next],null,snapshot(ctx,players,before));
  next.finished=true;
  const elements=[{id:1,stats:{total_points:5}}];
  const load=()=>archive(dir,2026,[next],async()=>({elements}));
  const partial=await load();
  assert.match(partial.warnings[0],/1\/2/);
  assert.equal(partial.scores[0].n,1);
  elements.push({id:2,stats:{total_points:1}});
  assert.equal((await load()).scores[0].n,2);
  assert.deepEqual(metrics([[1,2,4],[2,7,0],[3,1,1]],{1:5,2:3}),{n:2,mae:3.5,rmse:Math.sqrt(12.5),bias:0.5,baseline:2});
});

test('a complete smaller cohort cannot freeze partial results for another version', async t=>{
  const {dir,ctx,next,players,before}=fixture(t);
  await archive(dir,2026,[next],null,snapshot(ctx,players.slice(0,1),before));
  ctx.version='two';
  await archive(dir,2026,[next],null,snapshot(ctx,players,before));
  next.finished=true;
  const elements=[{id:1,stats:{total_points:1}}];
  let calls=0;
  const load=()=>archive(dir,2026,[next],async()=>{ calls++; return {elements}; });
  assert.equal((await load()).warnings.length,1);
  elements.push({id:2,stats:{total_points:0}});
  assert.deepEqual((await load()).scores.map(s=>s.n).sort(),[1,2]);
  assert.equal((await load()).warnings.length,0);
  assert.equal(calls,2);
});

test('data checks flag partial, missing and stale histories and exclude live fixtures',()=>{
  const base={boot:{elements:[1,2,3,4].map(id=>({id,minutes:90}))},fixtures:[{id:1,finished:true},{id:2,event:2}],
    next:{id:3},current:{finished:true}};
  const m={fixture:1,minutes:90,bonus:0,yellow_cards:0,saves:0,total_points:2,expected_goals:'0',expected_assists:'0'};
  const fetched={histories:{2:[{...m,minutes:70}],3:[{...m,bonus:null}],4:[{...m,fixture:2}]}};
  const health=inspectData(base,fetched,[1,2,3,4]);
  assert.deepEqual([health.missing,health.stale,health.incomplete],[1,1,1]);
  assert.equal(fetched.histories[3],undefined);
  assert.deepEqual(fetched.histories[4],[]);
  assert.ok(health.warnings.some(w=>w.includes('No fixtures')));
});

test('historical ranges require enough observations and use positions separately',()=>{
  const band=errorBands(Array.from({length:100},(_,i)=>({pos:'DEF',projected:2,actual:i%10})));
  assert.deepEqual(band('DEF',2),[0,8]);
  assert.deepEqual(band('DEF',4),[2,10]);
  assert.ok(!band('MID',2));
});

test('early and close forecasts stay separate with simultaneous odds controls on the covered cohort',async t=>{
  const {dir,ctx,next,players,before}=fixture(t);
  ctx.cfg={closeHours:6};
  ctx.version='2-match-scorer';
  players[0].noOdds=6;
  const early=snapshot(ctx,players,before-12*36e5), close=snapshot(ctx,players,before);
  assert.equal(early.version,'2-match-scorer-early');
  assert.equal(close.version,'2-match-scorer-close');
  assert.deepEqual(close.controls,{1:6});
  await archive(dir,ctx.season,[next],null,early);
  await archive(dir,ctx.season,[next],null,close);
  next.finished=next.data_checked=true;
  const result=await archive(dir,ctx.season,[next],async()=>({elements:[
    {id:1,stats:{total_points:9}},{id:2,stats:{total_points:13}},
  ]}));
  assert.equal(result.scores.length,2);
  for (const r of result.scores) {
    assert.equal(r.n,2);
    assert.deepEqual(r.paired,{n:1,mae:2,noOdds:3});
  }
});
