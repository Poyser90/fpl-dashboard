'use strict';

const fs = require('node:fs');
const path = require('node:path');

function inspectData(base, fetched, requested) {
  const warnings = [], issues = {};
  const completed = new Set(base.fixtures.filter(f => f.finished).map(f => f.id));
  const players = new Map(base.boot.elements.map(e => [e.id, e]));
  let missing = 0, stale = 0, incomplete = 0;
  for (const id of requested) {
    const rows = fetched.histories[id], player = players.get(id);
    if (!rows || (!rows.length && player.minutes > 0)) {
      missing++;
      issues[id] = 'Missing match history';
      continue;
    }
    if (rows.some(m => ['minutes','saves','bonus','yellow_cards','total_points','expected_goals','expected_assists']
      .some(k => m[k] == null || !Number.isFinite(Number(m[k]))))) {
      incomplete++;
      issues[id] = 'Incomplete match statistics';
      delete fetched.histories[id];
      continue;
    }
    // Compare totals only after the live gameweek has settled.
    if (base.current.finished && rows.reduce((sum,m) => sum + m.minutes, 0) !== player.minutes) {
      stale++;
      issues[id] = 'Minutes disagree with FPL totals';
    }
    fetched.histories[id] = rows.filter(m => completed.has(m.fixture));
  }
  if (missing || incomplete || stale)
    warnings.push('Player histories · ' + missing + ' missing, ' + incomplete + ' incomplete, ' + stale + ' possibly stale out of ' + requested.length + '.');
  const unassigned = base.fixtures.filter(f => !f.finished && f.event == null).length;
  if (unassigned) warnings.push(unassigned + ' unscheduled fixtures excluded. Blanks and doubles may change.');
  if (!base.fixtures.some(f => f.event === base.next.id)) warnings.push('No fixtures listed for the next gameweek. Check the schedule.');
  return { warnings, issues, missing, stale, incomplete, requested: requested.length };
}

// Empirical 10th–90th percentile errors from past single-fixture predictions.
// Match position and expected points where the sample allows it.
function errorBands(records) {
  const buckets = new Map();
  for (const r of records) {
    if (!Number.isFinite(r.actual) || !Number.isFinite(r.projected)) continue;
    for (const key of [r.pos, r.pos + Math.floor(r.projected)]) {
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(r.actual - r.projected);
    }
  }
  for (const [key, values] of buckets) {
    values.sort((a,b) => a-b);
    const quantile = q => values[Math.floor((values.length - 1) * q)];
    buckets.set(key, values.length >= 50 ? [quantile(.1), quantile(.9)] : null);
  }
  return (pos, x) => {
    const errors = buckets.get(pos + Math.floor(x)) || buckets.get(pos);
    return errors && errors.map(v => Math.round(x + v));
  };
}

function snapshot(ctx, players, now) {
  const deadline = Date.parse(ctx.next.deadline_time);
  if (!(now < deadline)) return { reason: 'Deadline missing or passed. No new forecast saved.' };
  if (ctx.data.fixtures.some(f => f.event === ctx.next.id && f.started))
    return { reason: 'A match has already started. No new forecast saved.' };
  const rows = [];
  const controls = {};
  for (const p of players) {
    const matches = ctx.data.histories[p.id];
    if (!matches?.length || ctx.health.issues[p.id] || !Number.isFinite(p.xNext)) continue;
    // A fixed, contemporaneous comparator on the very same players.
    const last = matches.slice().sort((a,b) => b.round - a.round || b.fixture - a.fixture).slice(0,5);
    const baseline = last.reduce((s,m) => s + m.total_points, 0) / last.length * p.fixtures[0].list.length;
    if (Number.isFinite(baseline)) {
      rows.push([p.id, +p.xNext.toFixed(4), +baseline.toFixed(4)]);
      if (Number.isFinite(p.noOdds)) controls[p.id] = +p.noOdds.toFixed(4);
    }
  }
  if (!rows.length || !ctx.data.fixtures.some(f => f.event === ctx.next.id))
    return { reason: 'Insufficient inputs. No new forecast saved.' };
  // The first run of each type is immutable. Early previews can't crowd
  // out a forecast made once the previous gameweek has settled.
  const close = ctx.cfg?.closeHours;
  const window = close ? (deadline-now <= close*36e5 ? '-close' : '-early') : '';
  return { season: ctx.season, gw: ctx.next.id, deadline: ctx.next.deadline_time,
    created: new Date(now).toISOString(), version: ctx.version + window, controls: Object.keys(controls).length ? controls : undefined, health: {
      ...ctx.health, issues: undefined, odds: ctx.oddsCount, scorers: ctx.scorerCount, currentFinished: ctx.current.finished,
    }, rows };
}

function metrics(rows, actual) {
  let n = 0, abs = 0, squared = 0, bias = 0, baseline = 0;
  for (const [id, predicted, naive] of rows) {
    if (!Number.isFinite(actual[id])) continue;
    const delta = predicted - actual[id];
    n++;
    abs += Math.abs(delta);
    squared += delta * delta;
    bias += delta;
    baseline += Math.abs(naive - actual[id]);
  }
  return n ? { n, mae: abs/n, rmse: Math.sqrt(squared/n), bias: bias/n, baseline: baseline/n } : null;
}

function writeOnce(file, data) {
  try {
    fs.writeFileSync(file, JSON.stringify(data) + '\n', { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    JSON.parse(fs.readFileSync(file, 'utf8')); // never overwrite a damaged archive
  }
}

// Separate immutable observations from forecasts. Never score live gameweeks.
// event/live contains GW totals, including zero-minute players and both legs of doubles.
async function archive(dir, season, events, getJson, forecast) {
  const folder = path.join(dir, String(season));
  fs.mkdirSync(folder, { recursive: true });
  let status = forecast?.reason || '';
  if (forecast?.rows) {
    const file = path.join(folder, 'gw' + forecast.gw + '-' + forecast.version + '.json');
    writeOnce(file, forecast);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    status = 'GW' + saved.gw + ' · ' + saved.rows.length + ' forecasts saved ' +
      saved.created.slice(0,16).replace('T',' ') + ' UTC · model ' + saved.version + '.';
  }
  const scores = [], warnings = [], settled = new Map();
  for (const name of fs.readdirSync(folder).filter(f => /^gw\d+-[\w-]+\.json$/.test(f))) {
    const saved = JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8'));
    const event = events.find(e => e.id === saved.gw);
    if (!event?.finished || event.data_checked === false || saved.season !== season) continue;
    const made = Date.parse(saved.created);
    if (!(made < Date.parse(saved.deadline) && made < Date.parse(event.deadline_time))) {
      warnings.push('GW' + event.id + ' excluded because the deadline could not be verified.');
      continue;
    }
    if (!settled.has(event.id)) settled.set(event.id, []);
    settled.get(event.id).push(saved);
  }
  // Different model versions can cover different players. Only freeze a complete result.
  for (const [gw, forecasts] of settled) {
    const file = path.join(folder, 'actual-' + gw + '.json');
    const points = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
    const complete = () => forecasts.every(s => s.rows.every(([id]) => Number.isFinite(points[id])));
    if (!complete()) {
      try {
        const live = await getJson('event/' + gw + '/live/');
        for (const p of live.elements) if (Number.isFinite(p.stats?.total_points)) points[p.id] ??= p.stats.total_points;
      } catch { warnings.push('GW' + gw + ' results unavailable. Will retry next run.'); }
      if (complete()) writeOnce(file, points);
    }
    for (const saved of forecasts) {
      const score = metrics(saved.rows, points);
      if (!score || score.n !== saved.rows.length)
        warnings.push('GW' + gw + ' has ' + (score?.n || 0) + '/' + saved.rows.length + ' results. Missing scores excluded.');
      if (score) {
        const paired = saved.rows.filter(([id])=>Number.isFinite(saved.controls?.[id]));
        const withOdds = metrics(paired,points);
        const noOdds = metrics(paired.map(([id,,naive])=>[id,saved.controls[id],naive]),points);
        scores.push({ ...score, gw, version:saved.version, created:saved.created,
          paired: withOdds && { n:withOdds.n, mae:withOdds.mae, noOdds:noOdds.mae } });
      }
    }
  }
  return { status, warnings, scores: scores.sort((a,b) => b.gw - a.gw || b.created.localeCompare(a.created)) };
}

module.exports = { inspectData, errorBands, snapshot, metrics, archive };
