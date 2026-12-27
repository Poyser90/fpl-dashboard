'use strict';

const { createPlanner } = require('./planner');

// Replay complete paths with exactly the same prices, hits, chip windows and
// reversions as the interactive planner. Optimisers supply alternative squads.
// For each active chip report its incremental points if played on its own.
// Once expiry is visible also compare combinations, including collisions.
function compareChipDates(ctx, activePlan, qualified, bestEleven, build) {
  const weeks = ctx.weeks, gws = weeks.map(w=>w.gw);
  const players = [...ctx.projections.values()].map(p=>({
    ...p, sell: ctx.prices[p.id]?.sell ?? p.cost, unavailable: p.status === 'u',
  }));
  const engine = createPlanner({
    players, gws, squadIds: ctx.squadIds, bank: ctx.bank, ft: ctx.freeTransfers,
    cap: ctx.cap, hitCost: ctx.cfg.transfers.hitCost, maxMoves: ctx.maxMoves,
    pending: ctx.pendingCount, pendingHit: ctx.pendingHit, banked: ctx.banked,
    previousChip: ctx.previousChip, teamLimit: ctx.teamLimit,
    chipOptions: ctx.chipOptions, revert: ctx.revert,
  }, bestEleven);
  const moves = activePlan?.moves.map(({out,inn})=>[out.id,inn.id]);
  const cache = new Map();
  function template(chip, i, state) {
    const key = [chip,i,state.bank,...state.ids.flatMap(id=>[id,state.sell[id]])].join(',');
    if (cache.has(key)) return cache.get(key);
    const squad = build(chip,i,state);
    if (!squad) { cache.set(key,null); return null; }
    const incoming = squad.filter(p=>!state.ids.includes(p.id));
    const pairs = [];
    for (const p of state.squad) {
      if (squad.some(q=>q.id===p.id)) continue;
      const j = incoming.findIndex(q=>q.pos===p.pos);
      if (j<0) return null;
      pairs.push([p.id,incoming.splice(j,1)[0].id]);
    }
    const groups = pairs.length ? [pairs] : [];
    cache.set(key,groups);
    return groups;
  }
  function simulate(chips) {
    const plan = engine.empty();
    let transfer = moves;
    for (let i=0; i<weeks.length; i++) {
      const chip = chips[i] || 'none';
      let groups = [];
      if (chip==='freehit' || chip==='wildcard') {
        const state = engine.replay(plan).weeks[i];
        groups = template(chip,i,state);
        if (!groups) return null;
        // FH restores the pre-pending team. Don't assume a deferred move is
        // still available after pending transactions have been reversed.
        if (chip==='wildcard' || (i===0 && ctx.revert)) transfer = null;
      } else if (transfer) {
        groups = [transfer];
        transfer = null;
      }
      plan[i] = {chip,groups};
    }
    const result = engine.replay(plan);
    if (result.errors.length) return null;
    return {plan, total: result.weeks.reduce((s,w)=>s+w.net,0),
      points: result.weeks.map(w=>w.net), captains: result.weeks.map(w=>w.captain.name)};
  }
  const normal = simulate([]);
  if (!normal) throw Error('Recommended transfers failed planner validation.');
  const rows = [], expiring = [], immediate = [];
  for (const s of Object.values(ctx.chipStatus).filter(s=>s.available)) {
    const scores = gws.map((g,i)=>{
      if (g>s.stopEvent) return null;
      const trial = simulate({[i]:s.key});
      return trial && {gw:g, gain:trial.total-normal.total, captain:trial.captains[i]};
    });
    const best = scores.filter(Boolean).sort((a,b)=>b.gain-a.gain)[0];
    const expires = s.stopEvent<=gws.at(-1);
    rows.push({key:s.key,name:s.name,stop:s.stopEvent,scores,best,expires});
    if (expires) expiring.push(s);
    else if (qualified.includes(s.key) && scores[0]?.gain>0 &&
      best.gain - scores[0].gain < ctx.cfg.chips.timingMargin) immediate.push(s);
  }
  let selected = normal;
  // Chips outside the horizon retain their reserve thresholds. For expiring
  // chips search all valid dates including skipping a non-positive gain.
  function search(k, schedule) {
    if (k===expiring.length) {
      const result = simulate(schedule);
      if (result && result.total>selected.total+1e-6) selected=result;
      return;
    }
    const s=expiring[k];
    search(k+1,schedule);
    for (let i=0;i<weeks.length && gws[i]<=s.stopEvent;i++) {
      if (!schedule[i]) search(k+1,{...schedule,[i]:s.key});
    }
  }
  search(0,{});
  for (const s of immediate) search(0,{0:s.key});
  return {rows, normal, selected, gain:selected.total-normal.total};
}

module.exports={compareChipDates};
