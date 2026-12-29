'use strict';

// A second opinion on this week's model choices. Freeze lineups and armbands
// so the only difference between columns is the source of the projections.
function compareLineups(before, after, chip, savedHits, check, settings, candidates = []) {
  const rows = new Map();
  function include(p, copies, role) {
    const row = rows.get(p.id) || { p, role, delta: 0 };
    row.delta += copies;
    rows.set(p.id, row);
  }
  for (const p of after.xi) {
    const captain = p.id === after.captain.id;
    include(p, captain ? (chip === '3xc' ? 3 : 2) : 1, captain ? 'Captain' : p.pos);
  }
  if (chip === 'bboost') for (const p of after.bench) include(p, 1, 'Bench');
  if (before) for (const p of before.xi) include(p, p.id === before.captain.id ? -2 : -1, 'Out of XI');

  const sources = check.sources.filter(s => s.count > 0);
  // Surface a few overlooked players in rebuilds. They don't contribute to
  // either score. Compare each provider's own rankings for the same position.
  if (sources.length && candidates.length) {
    const bench = new Set(after.bench.map(p => p.id));
    const alternatives = [];
    for (const p of candidates) {
      if (rows.has(p.id) || bench.has(p.id) || !p.fixtures[0].list.length) continue;
      const preferred = [];
      for (const {key} of sources) {
        const x = check.byId[p.id]?.[key];
        if (Number.isFinite(x) && after.xi.some(q => q.pos === p.pos && x > check.byId[q.id]?.[key]))
          preferred.push(x);
      }
      const best = Math.max(...preferred);
      if (preferred.length >= 2 || best - p.xNext >= settings.pointsGap) alternatives.push({ p, best });
    }
    alternatives.sort((a, b) => b.best - a.best);
    for (const {p} of alternatives.slice(0, 3)) include(p, 0, 'Alternative');
  }
  const players = [...rows.values()].map(({ p, role, delta }) => {
    const matches = p.fixtures[0].list;
    const minutes = matches.reduce((n, f) => n + 90 * p.rates.mins90 * f.chance, 0);
    const data = check.byId[p.id] || {};
    const points = sources.map(s => matches.length ? data[s.key] : 0);
    const pointsFlag = points.some(x => Number.isFinite(x) && Math.abs(x - p.xNext) >= settings.pointsGap);
    const minutesFlag = matches.length > 0 && Number.isFinite(data.wildMinutes) && Math.abs(data.wildMinutes - minutes) >= settings.minutesGap;
    return { p, role, delta, minutes, externalMinutes: data.wildMinutes, points, pointsFlag, minutesFlag };
  });
  // A missing forecast only blocks a comparison when that player's multiplier
  // changes. An unchanged starter cancels out even if both sources omit him.
  function gain(value) {
    let total = savedHits;
    for (const row of players) {
      if (!row.delta) continue;
      const x = value(row);
      if (!Number.isFinite(x)) return null;
      total += row.delta * x;
    }
    return total;
  }
  const model = gain(row => row.p.xNext);
  const comparisons = sources.map((source, i) => ({ source, gain: gain(row => row.points[i]) }));
  return { players, model, comparisons };
}

function forecastPanel(m, key, bestEleven, esc) {
  const { ctx, chips } = m, check = ctx.comparison;
  if (!check?.sources.length || check.gw !== ctx.next.id) return '';
  const normal = bestEleven(chips.normalSquad, 0);
  const rebuild = key === 'freehit' || key === 'wildcard';
  const after = key === 'freehit' ? chips.fh?.team : key === 'wildcard' ? chips.wc?.team : normal;
  if (!after) return '';
  const noChip = key === 'none';
  const hold = noChip && m.pick === 'roll';
  const savedHits = hold ? -chips.normalHit : noChip ? ctx.pendingHit - chips.normalHit : rebuild ? chips.normalHit : 0;
  const settings = ctx.cfg.comparison;
  const { players, model, comparisons } = compareLineups(hold ? null : noChip ? m.team : normal, after,
    key, savedHits, check, settings, rebuild ? m.candidates : []);
  const title = hold ? 'Projected XI and captain' : noChip ? 'Normal plan vs holding' : chips.status[key].name + ' vs normal play';
  const hidden = key === (chips.recommended || 'none') ? '' : ' hidden';
  const start = '<div class="forecast-check" data-review="' + key + '"' + hidden + '>';
  const status = check.sources.map(s => '<a href="' + esc(s.url) + '" target="_blank" rel="noopener noreferrer">' +
    esc(s.name) + '</a> · ' + (s.error ? esc(s.error) : s.count + ' matched' +
      (s.updatedAt ? ' · updated ' + esc(s.updatedAt.slice(0,16).replace('T',' ')) + ' UTC' : ''))).join(' &nbsp; ');
  if (!comparisons.length) return start + '<p class="small">External forecasts unavailable. Using the dashboard alone.</p>' +
    '<div class="sub">' + status + '</div></div>';

  const value = n => Number.isFinite(n) ? n.toFixed(2) : '—';
  const amount = n => Number.isFinite(n) ? (!hold && n > 0 ? '+' : '') + n.toFixed(2) : '—';
  const flags = players.filter(r => r.role !== 'Alternative' && (r.pointsFlag || r.minutesFlag));
  const others = players.filter(r => r.role === 'Alternative');
  const reversed = comparisons.filter(c => !hold && c.gain != null && (model > 0) !== (c.gain > 0));
  const warnings = [];
  if (reversed.length) warnings.push((model > 0 ? 'No gain projected by ' : 'A gain projected by ') +
    reversed.map(c => esc(c.source.name)).join(' and '));
  if (flags.length) warnings.push('Check ' + flags.map(r => esc(r.p.name) +
    (r.minutesFlag ? ' (minutes)' : '')).join(', '));
  const totals = ['Dashboard <b>' + amount(model) + '</b>', ...comparisons.map(c =>
    esc(c.source.name) + ' <b>' + amount(c.gain) + '</b>')];
  const cell = (text, flag) => '<td class="num' + (flag ? ' warn' : '') + '">' + text + (flag ? ' *' : '') + '</td>';
  const heading = ({source}) => '<th class="num" title="' + esc(source.name) + '"><span class="wide-label">' +
    esc(source.name) + '</span><span class="short-label">' + (source.key === 'wild' ? 'Wild' : 'Inside') + '</span></th>';
  const rows = players.map(({p, role, points, minutes, externalMinutes, minutesFlag}) => {
    const parts = p.nextParts;
    const mins = Math.round(minutes) + (Number.isFinite(externalMinutes) ? ' / ' + Math.round(externalMinutes) : '');
    return '<tr><td class="who"><b>' + esc(p.name) + '</b> <small>' + esc(p.club) + ' · ' + esc(role) + '</small></td>' +
      cell(value(p.xNext)) + points.map(x => cell(value(x), Math.abs(x - p.xNext) >= settings.pointsGap)).join('') +
      cell(mins, minutesFlag) + cell(value((parts.goals || 0) + (parts.assists || 0))) + cell(value(parts.bonus || 0)) + '</tr>';
  }).join('');
  return start + '<p class="kicker">Forecast check · GW' + check.gw + ' only</p><p><b>' + esc(title) + '</b> <span class="sub">· before edits</span></p>' +
    '<div class="check-gains">' + totals.map(t => '<span>' + t + '</span>').join('') + '</div>' +
    (warnings.length ? '<p class="small warn">' + warnings.join(' · ') + '</p>' : '') +
    (others.length ? '<p class="small">Other picks favoured by external forecasts · <b>' +
      others.map(r => esc(r.p.name) + ' (' + esc(r.p.club) + ')').join(', ') + '</b></p>' : '') +
    '<details><summary>Compare points and minutes</summary>' +
    '<p class="small">Each forecast uses the same line-ups, captain multipliers and hits. Rows show individual points before doubling. A dash means a forecast is missing.' +
    (hold ? '' : ' Only changes in who scores count towards the gain.') +
    (others.length ? ' Alternatives beat a starter in the same position in both feeds or one feed rates them well above the model. They may need other moves to fit and are excluded from the totals.' : '') + '</p>' +
    '<p class="sub short-label">Swipe across for minutes and bonus →</p>' +
    '<div class="scroll" tabindex="0" role="region" aria-label="Player forecast comparison"><table class="mini"><thead><tr><th>Player</th><th class="num">Model</th>' +
    comparisons.map(heading).join('') +
    '<th class="num">Mins</th><th class="num">Goals + assists</th><th class="num">Bonus</th></tr></thead><tbody>' + rows +
    '</tbody></table></div><p class="small">* Difference of at least ' + settings.pointsGap + ' points or ' + settings.minutesGap +
    ' minutes. Minutes show the model estimate followed by FPL Wildcard where available. Goals, assists and bonus are model points. External forecasts do not change selection.</p>' +
    '<div class="sub">' + status + '</div></details></div>';
}

module.exports = { compareLineups, forecastPanel };
