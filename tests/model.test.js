'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { CONFIG, project, bestEleven, squadValue, fastSquadValue, pointsXI, transferTiming,
  playerRates, fixturePoints, backtest } = require('../fpl');
const { createPlanner } = require('../planner');
const { compareChipDates } = require('../chip-timing');
const { minutesModel, returnDate, fixtureAvailability, convolve, fixtureDistribution,
  distributionStats, rankScore } = require('../outlook');

const sc = {
  goals_scored:{GKP:10,DEF:6,MID:5,FWD:4}, clean_sheets:{GKP:4,DEF:4,MID:1,FWD:0},
  goals_conceded:{GKP:-1,DEF:-1,MID:0,FWD:0}, defensive_contribution:{GKP:0,DEF:2,MID:2,FWD:2},
  assists:3, short_play:1, long_play:2, saves:1, yellow_cards:-1,
};
const near=(x,y)=>assert.ok(Math.abs(x-y)<1e-7,x+' != '+y);
const rates = { p60:.71,pShort:.16,pPlay:.87,mins90:.69,xg90:.5,xa90:.25,
  saves90:3.5,bonus60:.86,dcRate:.35,yellowRate:.14 };
const look = {attackFactor:1.3,goalsAgainst:1.1,pressureFactor:.9};

test('probability mass, average and nested score chances agree for all positions, odds and doubles',()=>{
  for (const pos of ['GKP','DEF','MID','FWD']) for (const chance of [0,.25,1]) {
    const pts = fixturePoints(rates,pos,sc,look,{weight:.5,goalsPerAppearance:.7});
    const d = fixtureDistribution(rates,pos,sc,look,pts.parts,chance);
    const info = distributionStats(d);
    near(info.buckets.reduce((a,b)=>a+b),1);
    near(info.mean,pts.total*chance);
    near(distributionStats(convolve(d,d)).mean,2*info.mean);
    assert.ok(info.fifteen<=info.ten && info.ten+info.blank<=1.000001);
    assert.ok(info.blank>=1-chance*rates.pPlay-1e-8);
    if (!chance) assert.equal(info.ceiling,0);
  }
});

test('captain preferences reward high scores and can be switched off',()=>{
  const high={ten:.35,fifteen:.16}, low={ten:.1,fifteen:.02};
  assert.ok(rankScore(5.9,3,high,CONFIG.captain)>rankScore(6.2,1,low,CONFIG.captain));
  assert.ok(rankScore(6,2,high,CONFIG.captain)>rankScore(6,2,low,CONFIG.captain));
  assert.equal(rankScore(6,2,high,{...CONFIG.captain,upsideWeight:1}),6);
  const stats=distributionStats(new Map([[0,.1],[2,.3],[10,.49],[15,.11]]));
  near(stats.blank,.4); near(stats.ten,.6); near(stats.fifteen,.11);
  assert.equal(stats.ceiling,15);
});

test('minutes adjust by lead and role with no impossible probabilities or minutes',()=>{
  const model=minutesModel(CONFIG.minutes);
  const r={p60:1,pShort:0,pPlay:1,mins90:1};
  for (let i=0;i<30;i++) {
    model.observe('MID',r,0,{minutes:75});
    model.observe('FWD',r,1,{minutes:0});
  }
  assert.equal(model.adjust('GKP',r,1).p60,1);
  assert.equal(model.adjust('DEF',r,0).p60,1);
  const later=model.adjust('DEF',r,1);
  near(later.p60,.5); near(later.mins90,.5);
  assert.ok(later.pPlay<=1);
  assert.equal(model.adjust('MID',rates,1),rates);
});

test('dated suspensions, parent clubs and injuries resolve across New Year and between fixtures',()=>{
  const deadline='2026-12-29T18:00:00Z';
  assert.equal(returnDate('Suspended until 2 Jan',deadline),'2027-01-02');
  assert.equal(returnDate('Expected back 31 Feb',deadline),null);
  assert.equal(returnDate('Unknown return date',deadline),null);
  const chance=(status,day,i,leg=0)=>fixtureAvailability({status},0,'2027-01-02',day,i,CONFIG.minutes,leg);
  assert.equal(chance('s','2027-01-01',1),0);
  assert.equal(chance('s','2027-01-02',1),1);
  assert.equal(chance('s','2027-01-02',0),0);
  assert.equal(chance('s','2027-01-02',0,1),1);
  assert.equal(chance('n','2027-01-02',1),1);
  assert.equal(chance('i','2027-01-02',1),.75);
  assert.equal(chance('i','2027-01-10',2),1);
  assert.equal(chance('u','2027-01-10',2),0);
  assert.equal(fixtureAvailability({status:'i'},0,null,'2027-01-10',2,CONFIG.minutes),0);
});

function game(round) {
  return { round,fixture:round,was_home:true,minutes:90,saves:0,bonus:1,total_points:6,
    yellow_cards:0,defensive_contribution:0,expected_goals:.45,expected_assists:.2 };
}
const start = round => ({...game(round), starts:1});
const cameo = round => ({...game(round), starts:0, minutes:28});
const minutesFor = (rows, beforeRound=18, cameoWeight=CONFIG.minutes.cameoWeight) =>
  playerRates({element_type:3},rows,[],'',rates,
    {...CONFIG,minutes:{...CONFIG.minutes,cameoWeight}},beforeRound);

test('a confirmed return after one cameo restores minutes without reweighting performance',()=>{
  const games=[...[1,2,3,4,5].map(start),cameo(6),start(7)];
  const normal=minutesFor(games,8,1), adjusted=minutesFor(games,8);
  assert.equal(adjusted.cameoRound,6);
  assert.ok(adjusted.p60>normal.p60 && adjusted.pShort<normal.pShort);
  assert.ok(adjusted.mins90>normal.mins90);
  near(adjusted.pPlay,1);
  for(const key of ['xg90','xa90','bonus60','yellowRate','dcRate']) near(adjusted[key],normal[key]);
  assert.deepEqual(minutesFor(games,7),minutesFor(games,7,1)); // return not yet known
  assert.equal(minutesFor(games.concat(start(8),cameo(9))).cameoRound,null);
});

test('short starts, uncertain roles, absences and repeated rotation keep full weight',()=>{
  const regular=[1,2,3,4,5].map(start);
  for (const rows of [
    [...regular,cameo(6)], [...regular.slice(1),cameo(6),start(7)],
    [...regular,game(6),cameo(7),start(8)], [...regular,cameo(6),cameo(7),start(8)],
    [...regular,{...cameo(6),starts:1},start(7)], [...regular,{...cameo(6),minutes:0},start(7)],
    [...regular,cameo(6),{...start(7),minutes:59}],
  ]) {
    assert.deepEqual(minutesFor(rows),minutesFor(rows,18,1));
  }
});

test('historical replay cannot learn from current or future outcomes within a round',()=>{
  const fixtures=Array.from({length:8},(_,i)=>({id:i+1,event:i+1,finished:true,team_h:1,team_a:2,team_h_score:1,team_a_score:0}));
  const histories={1:fixtures.map(f=>game(f.event)),2:fixtures.map(f=>game(f.event))};
  const data={fixtures,teams:[{id:1},{id:2}],elements:new Map([[1,{element_type:3}],[2,{element_type:3}]]),
    scoring:sc,histories,past:{},lastSeason:''};
  const run=()=>backtest(data,CONFIG,[4,5,6,7,8]).map(r=>r.projected);
  const before=run();
  histories[1][5].minutes=0;
  histories[1][6].expected_goals=4;
  const after=run();
  assert.deepEqual(after.slice(0,6),before.slice(0,6));
  assert.notEqual(after[7],before[7]);
});

test('an unavailable first leg, a return and a blank feed through projections and captain ranking',()=>{
  const player={id:1,team:1,status:'s',element_type:3,news:'Suspended until 2 Jan',chance_of_playing_next_round:0};
  const fx=kickoff=>({home:true,opp:2,kickoff,fixtureId:42});
  const ctx={data:{histories:{1:[game(1),game(2),game(3)]},scoring:sc,past:{}},cfg:CONFIG,
    posAverages:{MID:rates},teamInfo:{average:1.4,ratings:{1:{attack:1,leak:1},2:{attack:1,leak:1}}},
    teams:new Map([[1,{short_name:'A'}],[2,{short_name:'B'}]]),minutes:minutesModel(CONFIG.minutes),
    planWeeks:[{gw:18},{gw:19},{gw:20}],weeks:[{weight:1},{weight:.8},{weight:.65}],
    next:{id:18,deadline_time:'2026-12-29T18:00:00Z'},fixturesFor:{18:{1:[fx('2026-12-30'),fx('2027-01-02')]},19:{},20:{1:[fx('2027-01-09')]}},
    odds:{goals:{},scorers:{}},health:{issues:{}},band:()=>null};
  const p=project(ctx,player);
  assert.equal(p.planning[0].list[0].points,0);
  near(p.x[0],p.x[2]);
  assert.ok(p.xNext>0 && p.cap[0]>p.xNext);
  assert.equal(p.x[1],0); assert.equal(p.cap[1],0);
  assert.equal(p.planning[1].stats.blank,1);
});

function setup() {
  const players=[...'GGDDDDDMMMMMFFF'].map((p,i)=>({
    id:i+1, pos:({G:'GKP',D:'DEF',M:'MID',F:'FWD'})[p], name:'Player '+(i+1),
    cost:50,team:Math.floor(i/3), x:[2,2],cap:[2,2],
  }));
  players[2].x=players[2].cap=[6.2,5];
  players[12].x=[5.9,4]; players[12].cap=[7,6];
  const weeks=[{gw:18,weight:1},{gw:19,weight:.8}];
  const options=['freehit','3xc','wildcard','bboost'].map(chip=>({chip,key:chip,remaining:1}));
  const ctx={cfg:CONFIG,weeks,projections:new Map(players.map(p=>[p.id,p])),
    squadIds:players.map(p=>p.id),teamLimit:3,bank:0,cap:5,freeTransfers:1,banked:1,
    maxMoves:20,pendingCount:0,pendingHit:0,prices:{},chipOptions:[options,options],
    chipStatus:{freehit:{available:true,key:'freehit',name:'Free Hit',stopEvent:19}}};
  return {players,ctx};
}

test('squad, Wildcard, planner and Triple Captain all credit the selected player exactly once per multiplier',()=>{
  const {players,ctx}=setup();
  const team=bestEleven(players,0);
  assert.equal(team.captain.id,13);
  near(pointsXI(players,0),team.total+5.9);
  near(fastSquadValue(ctx,players),squadValue(ctx,players));
  const planner=createPlanner({...ctx,players,gws:[18,19],ft:1,pending:0,hitCost:4},bestEleven);
  const plan=planner.empty();plan[0].chip='3xc';
  const [a,b]=planner.replay(plan).weeks;
  assert.equal(a.captain.id,13); near(a.gross,team.total+11.8);
  assert.equal(b.captain.id,13); near(b.net,b.team.total+4);
});

test('expiring Free Hit chooses a smaller-than-threshold gain, restores squad and defers a buy',()=>{
  const {players,ctx}=setup();
  const incoming={...players[1],id:16,team:8,x:[3,4],cap:[3,4]};
  const star={...players[2],id:17,team:7,x:[8,5.5],cap:[9,7]};
  for (const p of [star,incoming]) ctx.projections.set(p.id,p);
  const buy={moves:[{out:players[1],inn:incoming}]};
  const t=compareChipDates(ctx,buy,[],bestEleven,(_,i,w)=>w.squad.map(p=>p.id===3?star:p));
  assert.ok(t.gain>0 && t.gain<10);
  assert.equal(t.selected.plan[0].chip,'freehit');
  assert.deepEqual(t.selected.plan[1].groups,[[[2,16]]]);
  near(t.selected.points[1],t.normal.points[1]);
  ctx.chipStatus.freehit.stopEvent=25;
  assert.equal(compareChipDates(ctx,buy,[],bestEleven,(_,i,w)=>w.squad.map(p=>p.id===3?star:p)).gain,0);
});

test('expiring chips cannot share a week and the search can save the stronger opportunity for later',()=>{
  const {ctx}=setup();
  ctx.chipStatus={tc:{key:'3xc',available:true,stopEvent:19},bb:{key:'bboost',available:true,stopEvent:19}};
  const t=compareChipDates(ctx,null,[],bestEleven,()=>null);
  assert.deepEqual(t.selected.plan.map(w=>w.chip),['3xc','bboost']);
  near(t.gain,5.9+8);
});

test('rolling accounts for hits, the transfer cap and the last deadline',()=>{
  const {ctx}=setup();
  assert.equal(transferTiming(ctx,1,.5).wait,true);
  assert.equal(transferTiming(ctx,1,1).wait,false);
  assert.equal(transferTiming(ctx,2,4.5).wait,true);
  assert.equal(transferTiming(ctx,2,4.5).edge,.5);
  assert.equal(transferTiming({...ctx,freeTransfers:5},1,.1).wait,false);
  assert.equal(transferTiming({...ctx,weeks:[{}]},1,.1).wait,false);
});
