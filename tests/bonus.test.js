'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { CONFIG, fixturePoints, backtest } = require('../fpl');
const { fixtureDistribution, distributionStats } = require('../outlook');

const sc = {
  goals_scored: { GKP:10, DEF:6, MID:5, FWD:4 }, clean_sheets: { GKP:4, DEF:4, MID:1, FWD:0 },
  goals_conceded: { GKP:-1, DEF:-1, MID:0, FWD:0 }, defensive_contribution: { GKP:0, DEF:2, MID:2, FWD:2 },
  assists:3, short_play:1, long_play:2, saves:1, yellow_cards:-1,
};
const rates = {
  p60:1, pShort:0, pPlay:1, mins90:1, xg90:Math.log(2), xa90:Math.log(2),
  bonus60:1.5, bonusFixtureWeight:.5, bonusByReturn:{ goal:2, assist:.8, clean:.6, other:.1 },
  saves90:3, dcRate:.2, yellowRate:.1,
};
const look = { attackFactor:1, goalsAgainst:Math.log(2), pressureFactor:1 };
const near = (a,b) => assert.ok(Math.abs(a-b) < 1e-8, a + ' != ' + b);

test('bonus counts goal, assist without goal and no attacking return exactly once', () => {
  const bonus = (r, fx=look, odds) => fixturePoints(r,'MID',sc,fx,odds).parts.bonus;
  // 50% score, 25% assist only, 25% neither. Personal history retains half the weight.
  const positional = .5*2 + .25*.8 + .25*.1;
  near(bonus(rates), (rates.bonus60 + positional)/2);
  near(bonus({...rates, bonusFixtureWeight:0}), rates.bonus60);
  near(bonus({...rates, bonusFixtureWeight:1}), positional);
  assert.ok(bonus(rates, {...look, attackFactor:.6}) < bonus(rates));
  assert.ok(bonus(rates, look, {weight:.5, goalsPerAppearance:1}) > bonus(rates));
});

test('clean sheets affect defender and keeper bonus, and all means include minutes and fitness once', () => {
  const mixed = {...rates, p60:.7, pShort:.15, pPlay:.85, mins90:.69};
  for (const pos of ['GKP','DEF','MID','FWD']) {
    const pts = fixturePoints(mixed,pos,sc,look);
    const tough = fixturePoints(mixed,pos,sc,{...look, goalsAgainst:2.5});
    if (pos==='GKP' || pos==='DEF') assert.ok(pts.parts.bonus > tough.parts.bonus);
    else near(pts.parts.bonus, tough.parts.bonus);
    for (const r of [mixed, {...mixed, p60:0, pPlay:.15, mins90:.05}]) {
      const projection = fixturePoints(r,pos,sc,look,{weight:.5, goalsPerAppearance:.25});
      assert.ok(projection.parts.bonus >= 0 && projection.parts.bonus <= 3*r.p60);
      const dist = fixtureDistribution(r,pos,sc,look,projection.parts,.75);
      near(distributionStats(dist).mean, .75*projection.total);
    }
  }
});

test('position bonus learns from earlier 60+ results and ignores current or short appearances', () => {
  const fixtures = [1,2,3,4].map(id => ({id, event:id, finished:true, team_h:1, team_a:2, team_h_score:1, team_a_score:1}));
  const games = home => fixtures.map(({id}) => ({
    fixture:id, round:id, was_home:home, minutes:90, goals_scored:0, assists:0, expected_goals:.7, expected_assists:0,
    saves:0, yellow_cards:0, defensive_contribution:0, total_points:2, bonus:0,
  }));
  const histories = {1:games(true), 2:games(false)};
  const data = { fixtures, histories, teams:[{id:1},{id:2}], scoring:sc, past:{}, lastSeason:'',
    elements:new Map([[1,{element_type:4}],[2,{element_type:4}]]) };
  const [first, second, short, current] = histories[2];
  Object.assign(first,{goals_scored:1, assists:1, bonus:3});
  second.assists = 1;
  short.minutes = 30;
  const project = weight => backtest(data, {...CONFIG, form:{...CONFIG.form, bonusFixtureWeight:weight}}, [4])[0].projected;
  const start = project(.5), personal = project(0);
  Object.assign(current,{goals_scored:2, bonus:3});
  Object.assign(short,{goals_scored:2, bonus:3});
  near(project(.5), start);
  // Moving the same award to the assist-only match lowers expected bonus for a pure scorer.
  first.bonus = 0;
  second.bonus = 3;
  assert.ok(project(.5) < start);
  near(project(0), personal);
});
