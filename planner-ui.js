'use strict';

const markup = `
<div class="panel p-plan">
  <section class="box">
    <div class="plan-tools"><h2>Transfer planner</h2>
      <label>Horizon <select id="horizon"></select></label>
      <button class="btn" id="undo-plan">Undo</button><button class="btn" id="reset-plan">Reset plan</button>
    </div>
    <div id="scenarios"></div>
    <p class="small" id="basis"></p>
    <div class="plan-tools" id="presets"></div>
  </section>
  <section class="box">
    <h2>Build your sequence</h2>
    <div id="timeline" aria-label="Choose a gameweek"></div>
    <div class="pick">
      <label>Chip<select id="plan-chip"></select></label>
      <label>Sell<select id="plan-out"></select></label>
      <label>Buy<select id="plan-in"></select></label>
      <button class="btn dark" id="add-move">Add move</button>
    </div>
    <div id="preview" aria-live="polite"></div>
    <div class="plan-tools"><button class="btn" id="pair-move">Pair with another move</button>
      <button class="btn" id="benchmark">Compare this move now vs later</button>
      <button class="btn" id="clear-week">Clear week</button></div>
    <div id="week-detail"></div>
    <p class="small">* Check player history, minutes or availability. Today’s prices held constant. Each week uses the best legal XI, captain and any chip, less hits. No automatic substitutions. Blanks score zero and doubles include both fixtures. Free Hit reverts your squad and bank. Wildcard changes persist. Both keep banked transfers.</p>
  </section>
</div>`;

const css = `
.plan-tools{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.plan-tools h2{margin-right:auto}
.p-plan p,.box .plan-tools h2{margin-block:0}
main.wrap{padding-top:20px;padding-bottom:40px}
#timeline,#scenarios{display:grid;gap:8px;grid-template-columns:repeat(auto-fit,minmax(156px,1fr))}
#timeline button,.scenario{padding:14px;border:1px solid #A4B0C2;text-align:left;background:#F5F6FA;color:#0B1F4D;font:inherit}
#timeline button{cursor:pointer}
#timeline button[aria-pressed=true],.scenario:last-child{background:#0B1F4D;color:white;border-color:#0B1F4D;box-shadow:inset 0 4px #F2C230}
.scenario strong,#timeline strong{display:block;font:400 32px Anton,Impact,sans-serif}
.scenario small,#timeline small{display:block;font-size:13px}
#week-detail summary{cursor:pointer;font-weight:bold;padding:10px 0}
#week-detail table{min-width:450px}
#preview,.week-move{padding:10px 12px;background:#F4F1EA}
#plan-notice:not(:empty),#freshness:not(:empty){margin-bottom:14px}
#plan-notice:empty,#freshness:empty{display:none}
.pick label{min-width:0;max-width:100%}
.pick select{width:100%}
.p-plan .pick label{flex:1 1 210px}
@media(max-width:640px){
  #timeline,#scenarios{grid-template-columns:repeat(2,minmax(0,1fr))}
  #timeline button,.scenario{font-size:14px;padding:10px}
  .p-plan .pick label{flex:1 1 100%}
  nav.tabs label{width:calc(50% - 2px);justify-content:center}
}
`;

// Serialised into dashboard.html. All writes, including legacy locks, pass through replay.
function plannerUI(D, engine, byId, refresh, esc, money, r1) {
  const el = id => document.getElementById(id);
  const key = 'fpl_plan_' + D.teamId + '_' + D.season;
  const oldKey = 'fpl_locked_' + D.teamId + '_' + D.gw;
  const oldChip = 'fpl_chip_' + D.teamId + '_' + D.gw;
  const notice = message => { el('plan-notice').textContent = message; };
  const copy = value => JSON.parse(JSON.stringify(value));
  const moveText = ([a,b]) => byId[a].name + ' → ' + byId[b].name;
  const sign = x => (x >= 0 ? '+' : '') + r1(x);
  const option = (value, text) => '<option value="' + value + '">' + esc(text) + '</option>';
  const horizon = el('horizon'), out = el('plan-out'), into = el('plan-in'), chip = el('plan-chip');
  const max = D.gws.length;
  let index = 0, length = max, undo = [], result, staged, reference = D.start && [D.start.out, D.start.inn];
  let draft = engine.empty(), migrated = false, savedFingerprint, followDraft = null, refreshed;
  function fingerprint(plan) {
    const changes = plan.flatMap(w => w.groups.flat().map(([a,b]) => [a,b,byId[b]?.cost]));
    return JSON.stringify([D.bank, D.ft, D.pendingHit, D.squadIds.map(id => [id, byId[id].sell]), changes]);
  }
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (saved) {
      if (!Array.isArray(saved.plan) || !Number.isInteger(saved.gw)) throw Error();
      const shift = D.gw - saved.gw;
      if (shift >= 0) {
        draft = saved.plan.slice(shift);
        if (shift > 0) notice('New gameweek. Future moves were checked against your latest squad.');
        else {
          savedFingerprint = saved.fingerprint;
          followDraft = saved.followDraft || null;
          refreshed = engine.updatedPreview(saved);
          if (Array.isArray(saved.undo)) undo = saved.undo;
          if (Number.isInteger(saved.length)) length = Math.min(max, Math.max(Math.min(3,max), saved.length));
          if (Array.isArray(saved.reference) && saved.reference.length === 2 && D.squadIds.includes(saved.reference[0]) && Number.isInteger(saved.reference[1]) && byId[saved.reference[1]]) reference = saved.reference;
        }
      }
    } else {
      const pairs = JSON.parse(localStorage.getItem(oldKey) || '[]');
      if (!Array.isArray(pairs)) throw Error();
      const legacyChip = localStorage.getItem(oldChip) || 'none';
      draft[0].chip = legacyChip;
      draft[0].groups = ['freehit','wildcard'].includes(legacyChip) ? engine.template(legacyChip) : pairs.map(pair => [pair]);
      if (engine.draftIds(legacyChip)) followDraft = legacyChip;
      // Legacy pairs may be a single jointly funded recommendation.
      if (pairs.length === 2 && draft[0].groups.length === 2 && engine.replay(draft).errors.length &&
          !engine.replay([{chip:legacyChip,groups:[pairs]}]).errors.length) draft[0].groups = [pairs];
      migrated = true;
    }
  } catch { notice('Could not read the saved plan. Using the current squad.'); }
  result = engine.replay(draft);
  if (savedFingerprint && savedFingerprint !== fingerprint(result.plan))
    notice('Squad, prices or free transfers changed. Review the recalculated bank and hits.');
  if (refreshed) {
    const canUndo = !result.errors.length;
    if (canUndo) undo = [...undo, result.plan].slice(-30);
    result = refreshed;
    notice('Updated the ' + D.chipNames[followDraft] + ' preview to the latest model draft.' +
      (canUndo ? ' Undo restores the previous squad.' : ' The previous squad was no longer valid.'));
  } else if (result.errors.length) notice('Removed invalid saved changes. ' + result.errors.join(' '));
  if (followDraft !== result.plan[0].chip || engine.differsFromDraft(result.weeks[0])) followDraft = null;
  function save() {
    try {
      let prior;
      try { prior = JSON.parse(localStorage.getItem(key)); } catch { /* replace malformed storage */ }
      if (prior?.gw > D.gw || (prior?.gw === D.gw && prior.generated > D.generated)) {
        notice('An updated dashboard exists. Changes here are temporary.'); return;
      }
      localStorage.setItem(key, JSON.stringify({ gw: D.gw, generated: D.generated, followDraft,
        fingerprint: fingerprint(result.plan), plan: result.plan, length, reference, undo }));
      if (migrated) {
        localStorage.removeItem(oldKey);
        localStorage.removeItem(oldChip);
        migrated = false;
      }
    } catch { notice('Browser storage unavailable. Changes last only on this page.'); }
  }
  function commit(plan, remember = true, linkDraft = false) {
    const next = engine.replay(plan);
    if (next.errors.length) {
      notice(next.errors.join(' ') + ' Plan unchanged.');
      el('plan-notice').scrollIntoView({block:'nearest'});
      render();
      return false;
    }
    if (remember && JSON.stringify(next.plan) !== JSON.stringify(result.plan)) {
      undo.push(result.plan);
      undo = undo.slice(-30);
    }
    // Editing later weeks leaves this week's live preview linked. A manual
    // swap or Undo in week one must survive the next dashboard refresh.
    if (linkDraft) followDraft = next.plan[0].chip;
    else if (JSON.stringify(next.plan[0]) !== JSON.stringify(result.plan[0])) followDraft = null;
    result = next;
    notice('');
    save();
    refresh();
    return true;
  }
  function edit(i, fn) {
    const plan = copy(result.plan);
    fn(plan[i]);
    return plan;
  }
  const add = (i, pair, partner) => edit(i, w => w.groups.push(partner ? [partner,pair] : [pair]));
  const first = () => result.weeks[0];
  function preview(i, pair, partner) {
    const next = engine.replay(add(i, pair, partner));
    const w = next.weeks[i];
    const total = state => state.weeks.slice(0, length).reduce((s,v) => s + v.net, 0);
    return { error: next.errors.join(' '), text: money(w.bank) + ' left · ' + w.left + ' free left · ' + w.hit +
      ' points deducted · ' + sign(w.net - result.weeks[i].net) + ' net points this week · ' +
      sign(total(next) - total(result)) + ' over ' + length + ' GW' };
  }
  function scenarios() {
    const list = engine.compare(result.plan, length, reference);
    el('scenarios').innerHTML = list.map(s => {
      const last = s.weeks[length-1], delta = s.total - list[0].total;
      return '<div class="scenario"><b>' + s.name + '</b>' + (s.errors.length ? '<p>' + esc(s.errors[0]) + '</p>' :
        '<strong>' + r1(s.total) + ' pts</strong><small>' + sign(delta) + ' vs hold · ' + s.hits +
        ' hit pts</small><small>' + money(last.closingBank) + ' · ' + last.nextFt + ' FT next</small>') + '</div>';
    }).join('');
    el('basis').textContent = (reference ? 'Comparing ' + moveText(reference) + '. ' : '') +
      'Hold and buy options use no chips or other moves. Your plan includes selected chips. Totals cover GW' + D.gw + '–' + D.gws[length-1] + '.' +
      (result.weeks.slice(length).some(w => w.count || w.chip !== 'none') ? ' Later edits are saved outside this view.' : '');
    el('presets').innerHTML = list.slice(1,-1).map((s,i) => '<button class="btn" data-preset="' + (i+1) + '"' +
      (s.errors.length ? ' disabled' : '') + '>Replace plan · ' + s.name + '</button>').join('');
    el('presets').querySelectorAll('button').forEach(btn => btn.onclick = () => {
      index = Number(btn.dataset.preset)-1;
      commit(list[index+1].plan);
    });
  }
  function fixtures(p) {
    return p.schedule[index].join(' + ') || 'Blank';
  }
  function showPreview() {
    const pair = [+out.value, +into.value], a = byId[pair[0]], b = byId[pair[1]];
    const info = preview(index, pair, staged);
    el('pair-move').disabled = !staged && !b;
    el('pair-move').textContent = staged ? 'Cancel pair' : 'Pair with another move';
    el('add-move').textContent = staged ? 'Add both moves' : 'Add move';
    const impact = p => p.issue || (!index && p.range ? 'range ' + p.range.join(' to ') : '');
    el('add-move').disabled = !!info.error;
    el('benchmark').disabled = !!staged || !D.squadIds.includes(pair[0]) || D.squadIds.includes(pair[1]);
    el('preview').classList.toggle('warn', !!info.error);
    el('preview').textContent = (staged ? 'First move · ' + moveText(staged) + ' | Second move · ' : '') + [a,b].filter(Boolean).map(p => p.name + ' · ' + fixtures(p) + ' · ' +
      r1(p.x[index]) + ' pts' + (impact(p) ? ' (' + impact(p) + ')' : '')).join(' → ') + ' | ' + (info.error || info.text);
  }
  function targets() {
    const w = result.weeks[index], prev = into.value;
    const options = D.players.filter(p => p.pos === byId[out.value].pos && !p.unavailable && !w.ids.includes(p.id))
      .sort((a,b) => b.x[index] - a.x[index] || a.cost - b.cost);
    into.innerHTML = options.map(p => option(p.id, p.name + ' · ' + p.club + ' · ' + money(p.cost) + ' · ' +
      r1(p.x[index]) + (p.issue ? ' *' : ''))).join('');
    if (options.some(p => p.id === +prev)) into.value = prev;
    else if (reference && +out.value === reference[0] && options.some(p => p.id === reference[1])) into.value = reference[1];
    showPreview();
  }
  function render() {
    staged = null;
    scenarios();
    el('undo-plan').disabled = !undo.length;
    el('timeline').innerHTML = result.weeks.slice(0,length).map((w,i) => {
      const blanks = w.squad.filter(p => !p.schedule[i].length).length;
      const doubles = w.squad.filter(p => p.schedule[i].length > 1).length;
      return '<button aria-pressed="' + (i === index) + '" data-week="' + i + '"><b>GW' + w.gw + ' · ' +
        (D.chipNames[w.chip] || (w.count ? w.count + (w.count === 1 ? ' move' : ' moves') : 'Roll')) +
        '</b><strong>' + r1(w.net) + ' pts</strong><small>' + money(w.bank) + ' · ' + w.hit + ' hit pts</small><small>' +
        w.ft + ' FT → ' + w.nextFt + ' next</small><small>' + blanks + ' blank · ' + doubles + ' double</small></button>';
    }).join('');
    el('timeline').querySelectorAll('button').forEach(btn => btn.onclick = () => { index = +btn.dataset.week; render(); });
    const w = result.weeks[index], prev = +out.value;
    chip.innerHTML = option('none','No chip') + w.options.map(o => option(o.chip, D.chipNames[o.chip] + ' · by GW' + o.stopEvent)).join('');
    chip.value = w.chip;
    out.innerHTML = w.squad.map(p => option(p.id, p.name + ' · ' + p.pos + ' · ' + money(w.sell[p.id]))).join('');
    if (w.ids.includes(prev)) out.value = prev;
    else if (reference && w.ids.includes(reference[0])) out.value = reference[0];
    targets();
    const changes = result.plan[index].groups.map((g,j) => '<p class="week-move">' + esc(g.map(moveText).join(', ')) +
      ' <button class="btn" data-remove="' + j + '">Remove</button></p>').join('');
    const [ten,fifteen,blank,ceiling] = w.captain.futureStats[index];
    const pct = x=>Math.round(x*100)+'%';
    el('week-detail').innerHTML = changes + '<p><b>GW' + w.gw + ' · ' + esc(w.captain.name) + ' (C)</b> · ' +
      r1(w.gross) + ' projected − ' + w.hit + ' hit = ' + r1(w.net) + ' net · ' + w.left + ' free left' +
      (w.chip === 'freehit' ? ' · temporary squad and bank' : '') + '</p>' +
      '<p class="small">Captain before multiplier · ' + r1(w.captain.x[index]) + ' xPts · 10+ ' + pct(ten) +
      ' · 15+ ' + pct(fifteen) + ' · blank ' + pct(blank) + ' · 90th percentile ' + ceiling + '</p>' +
      '<details><summary>View XI, bench and fixtures</summary><div class="scroll"><table><tr><th>Player</th><th>Fixtures</th><th>Pts</th></tr>' +
      w.team.xi.concat(w.team.bench).map((p,k) => '<tr><td class="who">' + (k >= 11 ? 'Bench · ' : '') + esc(p.name) +
      (p === w.captain ? ' (C)' : '') + '</td><td>' + esc(fixtures(p)) + '</td><td>' + r1(p.x[index]) + '</td></tr>').join('') +
      '</table></div></details>';
    el('week-detail').querySelectorAll('button').forEach(btn => btn.onclick = () =>
      commit(edit(index, week => week.groups.splice(+btn.dataset.remove,1))));
  }
  horizon.innerHTML = D.gws.map((_,i) => i+1 >= Math.min(3,max) ? option(i+1, (i+1) + ' GW') : '').join('');
  horizon.value = length;
  horizon.onchange = () => { length = +horizon.value; index = Math.min(index,length-1); save(); render(); };
  out.onchange = targets;
  into.onchange = showPreview;
  chip.onchange = () => commit(edit(index,w => { w.chip = chip.value; }));
  el('benchmark').onclick = () => { reference = [+out.value,+into.value]; save(); scenarios(); el('scenarios').scrollIntoView({block:'nearest'}); };
  el('pair-move').onclick = () => {
    if (staged) {
      const [a,b] = staged;
      staged = null;
      out.value = a;
      targets();
      into.value = b;
      showPreview();
    } else {
      staged = [+out.value,+into.value];
      out.value = result.weeks[index].ids.find(id => id !== staged[0]);
      targets();
    }
  };
  el('add-move').onclick = () => commit(add(index,[+out.value,+into.value], staged));
  el('clear-week').onclick = () => commit(edit(index,w => { w.groups = []; w.chip = 'none'; }));
  const load = el('apply-timing');
  if (load) load.onclick = () => {
    const plan=copy(result.plan);
    D.suggestedPlan.forEach((w,i)=>{plan[i]=w;});
    index=0;
    horizon.value=length=max;
    if (commit(plan, true, !!engine.draftIds(plan[0].chip))) {
      el('t-plan').checked=true;
      el('scenarios').scrollIntoView({block:'start'});
    }
  };
  el('reset-plan').onclick = () => commit(engine.empty());
  el('undo-plan').onclick = () => { if (undo.length) commit(undo.pop(), false); };
  el('undo-locked').onclick = el('undo-plan').onclick;
  el('reset-locked').onclick = () => commit(edit(0,w => { w.groups = []; w.chip = 'none'; }));
  function freshness() {
    const now = Date.now(), warnings = [];
    if (!(now < Date.parse(D.deadline))) warnings.push('Deadline passed or missing. Rebuild before using these projections.');
    else if (now - D.generated >= D.staleHours * 36e5) warnings.push('Dashboard is over ' + D.staleHours + ' hours old. Refresh prices and team news.');
    if (D.oddsTime && now - D.oddsTime >= D.oddsHours * 36e5) warnings.push('Odds are past their refresh time.');
    el('freshness').textContent = warnings.join(' ');
  }
  freshness();
  setInterval(freshness, 60000);
  save();
  return {
    first, preview, render, groups: () => result.plan[0].groups,
    append: pair => commit(add(0,pair)),
    replace: pairs => commit(edit(0,w => { w.groups = [pairs]; })),
    selectChip(value) {
      const latest = engine.loadDraft(result.plan, value);
      if (latest) return commit(latest, true, true);
      commit(edit(0,w => {
        if (value === w.chip) return;
        if (['freehit','wildcard'].includes(w.chip)) w.groups = [];
        w.chip = value;
      }));
    },
  };
}

module.exports = { markup, css, plannerUI };
