'use strict';

// Embedded in the static page alongside bestEleven. No DOM or storage access.
// A group is one transaction, so a saving in a pair can fund its other half.
function createPlanner(D, bestEleven) {
  const players = new Map(D.players.map(p => [p.id, p]));
  const initial = (ids, bank, prices) => ({
    ids, bank, sell: Object.fromEntries(ids.map(id => [id, prices?.[id] ?? players.get(id).sell])),
  });
  const empty = () => D.gws.map(() => ({ chip: 'none', groups: [] }));

  function transfer(state, pairs) {
    if (!Array.isArray(pairs) || !pairs.length) throw Error('Malformed move.');
    const ids = state.ids.slice(), sell = { ...state.sell };
    let bank = state.bank;
    const used = new Set();
    for (const pair of pairs) {
      if (!Array.isArray(pair) || pair.length !== 2) throw Error('Malformed move.');
      const [out, into] = pair, a = players.get(out), b = players.get(into);
      if (!a || !b) throw Error('Player missing from the latest data.');
      const index = state.ids.indexOf(out);
      if (index < 0 || used.has(out)) throw Error(a.name + ' is no longer in this squad.');
      if (state.ids.includes(into) || ids.includes(into)) throw Error(b.name + ' is already in the squad.');
      if (a.pos !== b.pos) throw Error('Different positions. Choose another ' + a.pos + '.');
      if (b.unavailable) throw Error(b.name + ' is unavailable for purchase.');
      used.add(out);
      bank += sell[out] - b.cost;
      if (!Number.isSafeInteger(bank)) throw Error('Missing price or bank.');
      ids[index] = into;
      delete sell[out];
      sell[into] = b.cost; // including a buy-back of a formerly discounted player
    }
    if (bank < 0) throw Error('Short £' + (-bank / 10).toFixed(1) + 'm.');
    const counts = {};
    for (const id of ids) {
      const p = players.get(id);
      counts[p.team] = (counts[p.team] || 0) + 1;
      if (counts[p.team] > D.teamLimit) throw Error(p.club + ' exceeds the ' + D.teamLimit + '-player limit.');
    }
    return { ids, bank, sell };
  }

  // Replay from the published squad every time. Consumers reject edits with errors.
  // On restore keep the legal groups and report every discarded transaction.
  function replay(input) {
    let state = initial(D.squadIds, D.bank), ft = D.ft, previous = D.previousChip;
    const plan = empty(), errors = [], weeks = [], used = {};
    D.gws.forEach((gw, i) => {
      const report = message => errors.push('GW' + gw + ' · ' + message);
      const source = input?.[i] ?? plan[i];
      const options = D.chipOptions[i].filter(o => (used[o.key] || 0) < o.remaining &&
        !(o.chip === 'freehit' && previous === 'freehit'));
      const choice = options.find(o => o.chip === source.chip);
      const chip = choice?.chip || 'none';
      const validChip = source.chip === chip;
      if (!validChip) report('Chip unavailable. Its moves were removed.');
      if (choice) used[choice.key] = (used[choice.key] || 0) + 1;
      plan[i].chip = previous = chip;
      const unlimited = chip === 'wildcard' || chip === 'freehit';
      const before = !i && D.revert ? initial(D.revert.ids, D.revert.bank, D.revert.sell) : state;
      let count = 0;
      if (!Array.isArray(source.groups)) report('Malformed week.');
      else if (validChip) for (const group of source.groups) {
        try {
          const next = transfer(state, group);
          if (!unlimited && count + group.length + (i ? 0 : D.pending) > D.maxMoves)
            throw Error('Limit of ' + D.maxMoves + ' transfers reached.');
          state = next;
          plan[i].groups.push(group);
          count += group.length;
        } catch (error) { report(error.message); }
      }
      const hit = unlimited ? 0 : Math.max(0, count - ft) * D.hitCost + (i ? 0 : D.pendingHit);
      const left = unlimited ? (i ? ft : D.banked) : Math.max(0, ft - count);
      const nextFt = unlimited ? left : Math.min(D.cap, left + 1);
      const squad = state.ids.map(id => players.get(id));
      const team = bestEleven(squad, i);
      const captain = team.captain;
      const bench = team.bench.reduce((s,p) => s + p.x[i], 0);
      const gross = team.total + captain.x[i] * (chip === '3xc' ? 2 : 1) + (chip === 'bboost' ? bench : 0);
      const closing = chip === 'freehit' ? before : state;
      weeks.push({ ...state, closingBank: closing.bank, squad, gw, chip, options, ft, left, nextFt, hit, count, team, captain, gross, net: gross - hit });
      ft = nextFt;
      state = closing;
    });
    return { plan, weeks, errors };
  }

  function draftIds(chip) {
    return chip === 'freehit' ? D.chips?.fhIds : chip === 'wildcard' ? D.chips?.wcIds : null;
  }

  function template(chip) {
    const ids = draftIds(chip);
    if (!ids) return [];
    const ins = ids.filter(id => !D.squadIds.includes(id));
    const pairs = D.squadIds.filter(id => !ids.includes(id)).map(out => {
      const index = ins.findIndex(id => players.get(id).pos === players.get(out).pos);
      return [out, ins.splice(index, 1)[0]];
    });
    return pairs.length ? [pairs] : [];
  }

  // The pitch uses all 15, including reserves. A change in their display order
  // alone is harmless. A new draft must still work with every later transfer.
  function differsFromDraft(state) {
    const ids = draftIds(state.chip);
    return !!ids && ids.some(id => !state.ids.includes(id));
  }

  function loadDraft(plan, chip) {
    if (!draftIds(chip)) return null;
    return [{ chip, groups: template(chip) }, ...plan.slice(1)];
  }

  // Only a preview explicitly linked to the model follows a later build.
  // Older saves have no such marker and could be deliberate custom squads.
  function updatedPreview(saved) {
    if (saved?.gw !== D.gw || !(saved.generated < D.generated) ||
        !saved.followDraft || saved.followDraft !== saved.plan?.[0]?.chip) return null;
    const plan = loadDraft(saved.plan, saved.followDraft);
    if (!plan || JSON.stringify(plan[0]) === JSON.stringify(saved.plan[0])) return null;
    const next = replay(plan);
    return next.errors.length ? null : next;
  }

  function compare(plan, length, move) {
    function scenario(name, input) {
      const result = replay(input), weeks = result.weeks.slice(0, length);
      return { name, ...result, weeks, total: weeks.reduce((s,w) => s + w.net, 0),
        hits: weeks.reduce((s,w) => s + w.hit, 0) };
    }
    const scenarios = [scenario('Hold squad', empty())];
    if (move) {
      for (let i = 0; i < Math.min(2, length); i++) {
        const draft = empty();
        draft[i].groups.push([move]);
        scenarios.push(scenario(i ? 'Roll, then buy' : 'Buy now', draft));
      }
    }
    scenarios.push(scenario('Your plan', plan));
    return scenarios;
  }
  return { empty, replay, template, compare, draftIds, differsFromDraft, loadDraft, updatedPreview };
}

module.exports = { createPlanner };
