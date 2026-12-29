'use strict';

// Optional comparisons only. Both feeds are public, league-wide downloads.
// Never include an entry ID, squad, odds key or cookie in a request.
const feeds = [
  { key: 'wild', name: 'FPL Wildcard', url: 'https://fplwildcard.com/projections/',
    endpoint: 'https://fplwildcard.com/api/projections/browse/', parse: wildcard },
  { key: 'inside', name: 'Inside Fantasy', url: 'https://insidefantasy.com/projections',
    endpoint: 'https://insidefantasy.com/projections.csv', parse: inside },
];

class FeedError extends Error {}

// When a key appears twice neither row is a safe match.
function unique(rows, key) {
  const result = new Map();
  for (const row of rows) {
    const id = key(row);
    result.set(id, result.has(id) ? null : row);
  }
  return result;
}

function validPoints(value, games) {
  return games > 0 && Number.isFinite(value) && value >= 0 && value <= 30 * games;
}

function wildcard(text, { gw, players, schedule }) {
  const feed = JSON.parse(text);
  if (!Array.isArray(feed.gameweeks) || feed.gameweeks[0] !== gw) throw new FeedError('Wrong gameweek');
  if (!Array.isArray(feed.players)) throw new FeedError('Unknown format');
  const rows = unique(feed.players, p => p?.id);
  const matches = new Map();
  for (const p of players) {
    const row = rows.get(p.id);
    if (!row || row.canSelect === false || row.name !== p.web_name || row.teamId !== p.team ||
        row.position !== ' GDMF'[p.element_type] || !Array.isArray(row.fixtureRoleForecasts) ||
        !Array.isArray(row.points)) continue;
    const games = schedule.get(p.team);
    const ids = new Set(row.fixtureRoleForecasts.filter(f => f?.gameweek === gw).map(f => f.fixtureId));
    if (!games || ids.size !== games.length || !games.every(id => ids.has(id))) continue;
    const wild = row.points[0], minutes = row.minutes?.[0];
    if (!validPoints(wild, games.length)) continue;
    const data = { wild };
    if (Array.isArray(row.minutes) && Number.isFinite(minutes) && minutes >= 0 && minutes <= 90 * games.length)
      data.wildMinutes = minutes;
    matches.set(p.id, data);
  }
  return matches;
}

function inside(text, { gw, players, schedule }) {
  const [header, ...lines] = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (!header.startsWith('Player,GW' + gw + ' xPts,')) throw new FeedError('Wrong gameweek or format');
  // The export has no IDs. Use exact FPL display names unique in BOTH lists.
  // Read only the first two columns, allowing quoted commas and doubled quotes.
  const rows = [];
  for (const line of lines) {
    const match = /^(?:"((?:""|[^"])*)"|([^,"]+)),([^,]*),/.exec(line);
    if (match) rows.push({ name: (match[1] ?? match[2]).replace(/""/g, '"'), points: match[3] });
  }
  const byName = unique(players, p => p.web_name);
  const matches = new Map();
  for (const [name, row] of unique(rows, r => r.name)) {
    const p = byName.get(name);
    if (!p || !row || !/^\d+(?:\.\d+)?$/.test(row.points)) continue;
    const inside = Number(row.points);
    if (validPoints(inside, schedule.get(p.team)?.length)) matches.set(p.id, { inside });
  }
  return matches;
}

async function download(feed, context, fetchImpl, now, retry = true) {
  const { key, name, url, endpoint } = feed;
  const source = { key, name, url, count: 0, error: null, updatedAt: null };
  let response;
  try {
    // A cold response from the larger JSON feed can take longer than the CSV.
    const timeout = key === 'wild' ? 45000 : 10000;
    response = await fetchImpl(endpoint, {
      credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(retry ? timeout : 5000),
    });
    if (!response.ok) throw new FeedError('Feed unavailable');
    // HTTP Date describes delivery, not model generation. Only Last-Modified
    // is suitable to display. Neither feed currently supplies a season field.
    const modified = Date.parse(response.headers.get('last-modified'));
    const dated = Date.parse(response.headers.get('date'));
    const stamp = Number.isFinite(modified) ? modified : dated;
    if (stamp < now - 48 * 36e5 || stamp > now + 5 * 6e4)
      throw new FeedError('Stale or invalid date');
    if (key === 'inside' && !Number.isFinite(stamp)) throw new FeedError('Undated CSV');
    if (Number.isFinite(modified)) source.updatedAt = new Date(modified).toISOString();

    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 8 * 1024 * 1024) throw new FeedError('Feed too large');
      chunks.push(chunk);
    }
    const matches = feed.parse(Buffer.concat(chunks).toString('utf8'), context);
    if (!matches.size) throw new FeedError('No matching projections');
    source.count = matches.size;
    return { source, matches };
  } catch (error) {
    if (response?.body?.cancel && !response.bodyUsed) await response.body.cancel().catch(() => {});
    const timedOut = error?.name === 'TimeoutError' || error?.cause?.code === 'UND_ERR_CONNECT_TIMEOUT';
    if (timedOut && retry) return download(feed, context, fetchImpl, now, false);
    // Keep third-party response text and network error details out of the page.
    source.error = error instanceof FeedError ? error.message :
      timedOut ? 'Timed out' : 'Feed unavailable';
    return { source, matches: [] };
  }
}

async function fetchForecastCheck(base, { fetchImpl = globalThis.fetch, now = Date.now() } = {}) {
  const gw = base.next?.id;
  const check = { gw, sources: [], byId: {} };
  // A gameweek number repeats every season. Require the live FPL deadline
  // window, even when a local copy of an earlier or future season is supplied.
  if (!Number.isInteger(gw) || base.next.is_next === false || !(now < Date.parse(base.next.deadline_time)) ||
      (base.current && (base.current.id !== gw - 1 || !(Date.parse(base.current.deadline_time) <= now)))) return check;
  const schedule = new Map();
  for (const fixture of base.fixtures) {
    if (fixture.event !== gw) continue;
    if (fixture.started) return check;
    for (const team of [fixture.team_h, fixture.team_a]) {
      if (!schedule.has(team)) schedule.set(team, []);
      schedule.get(team).push(fixture.id);
    }
  }
  if (!schedule.size) return check;
  const context = { gw, players: base.boot.elements, schedule };
  const results = await Promise.all(feeds.map(feed => download(feed, context, fetchImpl, +now)));
  for (const { source, matches } of results) {
    check.sources.push(source);
    for (const [id, row] of matches) Object.assign(check.byId[id] ??= {}, row);
  }
  return check;
}

module.exports = { fetchForecastCheck };
