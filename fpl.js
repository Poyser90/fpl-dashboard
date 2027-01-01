'use strict';
// =============================================================================
//  FPL weekly decision tool
//  Run:   node fpl.js            (or double-click run.bat)
//  Then:  open dashboard.html
//
//  It fetches the official public FPL data, projects points for the next few
//  gameweeks from expected goals, expected assists, minutes, defensive actions,
//  bonus and fixtures, and writes one HTML page. Everything it produces is an
//  ESTIMATE.
// =============================================================================

// ----------------------------- SETTINGS --------------------------------------
// Change these numbers to tune the tool. The README explains each one.
// "Tested" notes are from replaying gameweeks 4-10 of 2026/27. The page shows
// how the current settings would have done, so you can test changes yourself.
const { compareChipDates } = require('./chip-timing');
const outlook = require('./outlook');
const decisions = require('./decision-ui');
const { fetchForecastCheck } = require('./forecast-check');
const { forecastPanel } = require('./forecast-panel');
const plannerPage = require('./planner-ui');
const { createPlanner } = require('./planner');
const { inspectData, errorBands, snapshot, archive } = require('./forecasts');
const path = require('node:path');
const archiveDir = process.env.FPL_ARCHIVE_DIR || path.join(__dirname, 'forecasts');

const CONFIG = {
  modelVersion: '3', // bump when changing the prediction algorithm
  staleHours: 24,
  closeHours: 6,
  teamId: 5798790,

  // The public API does not publish free transfers, so the tool works them out
  // from your transfer history. If it ever disagrees with the FPL site, put the
  // right number here (e.g. 2). null = work it out automatically.
  freeTransfersOverride: null,
  // Same idea for the bank, in £m (e.g. 0.5). null = use the API figure.
  bankOverride: null,
  // Public data does not show if you have already activated a chip for the next
  // deadline. Override availability per chip if needed, e.g. { freehit: false }.
  chipsOverride: null,

  // How many gameweeks ahead to look, and how much each one counts.
  // First number = next gameweek. Add or remove numbers to change the horizon.
  horizonWeights: [1, 0.8, 0.65, 0.5, 0.4],

  minutes: { enabled: true, prior: 30, returnChance: 0.75, cameoWeight: 0.25 },
  // Independent checks for this deadline only. Never blended into the forecast.
  comparison: { enabled: true, pointsGap: 0.75, minutesGap: 15 },
  form: {
    // Each player is judged in three layers: his record last season -> his record
    // this season -> his recent form. The numbers say how much each layer counts.
    // How much each older match counts compared with the one after it, for recent form.
    // 1 = all matches equal, 0.6 = last week counts 60% as much as this week.
    decay: 0.6,
    // Matches' worth of his whole-season rate mixed into his recent form.
    seasonWeight: 6,
    // Weight assigned to bonus from comparable performances in this fixture.
    bonusFixtureWeight: 0.5,
    // Matches' worth of last season's rate mixed into this season's.
    lastSeasonWeight: 15,
    // For players with no Premier League minutes last season: matches' worth of
    // "average player in his position" mixed in instead.
    averageWeight: 6,
    // Set to false to ignore last season and pull everyone towards the position average.
    // In the replay of gameweeks 4-10 the two were level within the noise (see README).
    useLastSeason: true,
  },

  teams: {
    // Team strength comes from expected goals; this share comes from real goals instead.
    // Tested 0, 0.5 and 1 (with an earlier version of the player model): 0 and 0.5 were level, 1 was worse.
    realGoalsWeight: 0.5,
    priorGames: 6,          // pulls team ratings towards average while few games are played
    homeAdvantage: 1.1,     // home teams create 10% more, away teams 10% less. Tested 1.0-1.2.
    fixtureStrength: 1,     // 0 = ignore who the opponent is, 1 = full effect
  },

  // Defensive-contribution actions needed for the 2 points (from FPL's rules).
  defensive: { threshold: { GKP: 0, DEF: 10, MID: 12, FWD: 12 } },

  bench: {
    // What a bench player's projected points are worth compared with a starter's.
    // A typical figure would be about 0.1. It is set high on purpose: you want
    // a bench of regular starters, so bench quality counts for a lot.
    outfieldWeight: 0.3,
    keeperWeight: 0.05,
  },

  captain: {
    // Set to 1 for expected points only. Otherwise also favour attacking
    // returns and the simulated chances of 10+ and 15+ points.
    upsideWeight: 1.25,
    haulWeight: 5,
  },

  transfers: {
    minStartChance: 0.65,    // never suggest buying anyone less likely than this to play 60+ minutes
    minAvailability: 0.75,   // ...or below this chance of playing next gameweek
    minMatches: 3,           // ...or with fewer Premier League matches than this this season
    rollValue: 0.75,        // points of flexibility required to buy now vs next GW
    minGain: 1.5,            // a move must gain at least this many points (over the horizon) to be recommended
    hitCost: 4,              // points per transfer beyond your free ones
    // Extra bank freed by a move earns this many points per £1m over the horizon
    // (roughly half the ~1 pt per £1m slope among buyable players, because cash
    // in the bank still needs a future transfer to turn into points).
    moneyValue: 0.5,
    moneyValueCap: 3.0,      // maximum extra £m freed that earns credit, so hoarding cash can't win
    minPlayerGain: 0,        // player gain must always be positive, even with cash credit
    poolDepth: 3,            // candidates kept per position and price level
    alternativesShown: 8,
    defaultView: 'ALL',      // which tab the page opens on: 'ALL', 'GKP', 'DEF', 'MID' or 'FWD'
  },

  chips: {
    // Triple Captain soft-recommendation bars (plain expected points for your captain):
    // single-GW bar applies when no Double Gameweeks are expected before chip expiry;
    // DGW bar applies when a DGW is scheduled or still expected before expiry.
    tripleCaptainMinPoints: 7.0,
    tripleCaptainDgwMinPoints: 11.0,
    // Delay a chip if a better opportunity is visible before expiry.
    timingMargin: 0.3,
    // In the second half (GW20-38), domestic cup clashes reliably create DGWs between
    // GW26 and GW37 even before FPL confirms dates. Hold out for the DGW bar up to this
    // gameweek in Set 2 (and whenever postponed fixtures with event === null exist).
    assumeDgwUntilGw: 33,
    benchBoostMinPoints: 16.0,     // total expected points across your 4 bench players (all >=75% fit)
    freeHitMinGain: 10.0,          // 1-week XI+captain gain over normal play when future weeks look fine
    wildcardMinGain: 18.0,         // 5-GW weighted squadValue gain over normal play (scaled near GW38)
    wildcardMinFuturePerGw: 4.5,   // per-GW gap across GW+1..GW+4 separating Wildcard from Free Hit
    poolDepth: 4,                  // candidates kept per position and price level for WC/FH builders
  },

  odds: {
    // Bookmaker odds from The Odds API. The key is read from the ODDS_API_KEY
    // environment variable, or from key.txt in the same folder as this script.
    // With no key, the tool runs on its own model as before.
    enabled: true,
    // Share of each team's expected goals in a match taken from the match odds
    // (the rest comes from the model). Not tested on past gameweeks: historical
    // odds cost extra, so this is a judgement. 0 = ignore match odds.
    matchOddsWeight: 0.75,
    // Share of each player's goal threat taken from anytime goalscorer odds.
    // Also untested. 0 = ignore goalscorer odds.
    goalscorerWeight: 0.5,
    matchRegion: 'uk',          // bookmakers for match odds
    goalscorerRegion: 'us',     // goalscorer odds are only offered by US bookmakers on this service
    cacheHours: 6,              // reuse odds fetched within this many hours, to save credits
  },

  lowStartFlag: 0.6,         // squad players below this chance of playing 60+ get a warning
  backtestFrom: 4,           // first gameweek used when checking the model against real results
};

// ----------------------------- FETCHING --------------------------------------
// FPL_API_BASE is only used for testing against a local copy of the data.
const API = (typeof process !== 'undefined' && process.env && process.env.FPL_API_BASE) ||
  'https://fantasy.premierleague.com/api/';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) fpl-weekly-tool';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (msg) => { if (typeof process !== 'undefined' && process.stdout && process.stdout.write) process.stdout.write(msg); };

async function getJson(path) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(API + path, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(20000),
      });
      if (!res.ok) {
        const err = new Error('FPL returned HTTP ' + res.status + ' for ' + path);
        err.status = res.status;
        throw err;
      }
      return await res.json();
    } catch (err) {
      if (attempt >= 3 || err.status === 404) throw err;
      await sleep(1000 * attempt);
    }
  }
}

async function fetchBase(teamId) {
  const [boot, fixtures, entry, history, transfers] = await Promise.all([
    getJson('bootstrap-static/'),
    getJson('fixtures/'),
    getJson('entry/' + teamId + '/'),
    getJson('entry/' + teamId + '/history/'),
    getJson('entry/' + teamId + '/transfers/'),
  ]);
  const current = boot.events.find((e) => e.is_current);
  const next = boot.events.find((e) => e.is_next);
  if (!current) throw new Error('No gameweek has been played yet, so there are no picks to read.');
  if (!next) return { boot, current };

  let picks = await getJson('entry/' + teamId + '/event/' + current.id + '/picks/');
  let freeHitReverted = false;
  if (picks.active_chip === 'freehit' && current.id > 1) {
    // A Free Hit squad is thrown away after the gameweek, so read the squad from the week before.
    picks = await getJson('entry/' + teamId + '/event/' + (current.id - 1) + '/picks/');
    freeHitReverted = true;
  }
  return { boot, fixtures, entry, history, transfers, picks, current, next, freeHitReverted };
}

// Match-by-match history for every player who has played this season
// (about 450 players), plus their previous seasons' totals. 8 at a time to be
// polite. Takes 10-30 seconds.
async function fetchHistories(ids) {
  const histories = {}, past = {};
  for (let i = 0; i < ids.length; i += 8) {
    const batch = ids.slice(i, i + 8);
    const results = await Promise.all(batch.map((id) => getJson('element-summary/' + id + '/').catch(() => null)));
    batch.forEach((id, k) => {
      if (!Array.isArray(results[k]?.history)) return;
      histories[id] = results[k].history || [];
      past[id] = results[k].history_past || [];
    });
    if (i % 80 === 0) log('.');
  }
  log('\n');
  return { histories, past };
}

// ----------------------------- SMALL HELPERS ---------------------------------
const POS = { 1: 'GKP', 2: 'DEF', 3: 'MID', 4: 'FWD' };
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const sum = (arr) => arr.reduce((a, b) => a + b, 0);
const num = (v) => Number(v) || 0;
const money = (tenths) => '£' + (tenths / 10).toFixed(1) + 'm';
const r1 = (x) => (Math.round(x * 10) / 10).toFixed(1);
const r2 = (x) => (Math.round(x * 100) / 100).toFixed(2);
const pct = (x) => Math.round(x * 100) + '%';
const signed = (x) => (x >= 0 ? '+' : '') + r1(x);   // +1.5 or -0.4

// Free transfers for the NEXT gameweek, replayed from the season's history.
// Rules used: 1 per gameweek, unused ones roll up to the cap, and a Wildcard or
// Free Hit week neither spends nor adds any.
function countFreeTransfers(historyRows, chips, cap) {
  const chipInWeek = {};
  chips.forEach((c) => { chipInWeek[c.event] = c.name; });
  let ft = 0;
  historyRows.forEach((row, index) => {
    if (index === 0) { ft = 1; return; }                    // first week: unlimited, then 1
    const chip = chipInWeek[row.event];
    if (chip === 'wildcard' || chip === 'freehit') return;  // kept as they were
    ft = Math.min(cap, Math.max(0, ft - row.event_transfers) + 1);
  });
  return ft;
}

// Selling price: you keep half of any profit, rounded down to £0.1m.
function sellPrice(element, transfers, freeHitWeeks) {
  const bought = transfers.find((t) => t.element_in === element.id && !freeHitWeeks.has(t.event));
  const paid = bought ? bought.element_in_cost : element.now_cost - element.cost_change_start;
  const profit = element.now_cost - paid;
  return { paid, sell: profit > 0 ? paid + Math.floor(profit / 2) : element.now_cost };
}

// ----------------------------- THE MODEL -------------------------------------
// Everything in this section works only from data passed in, so the same code
// is used for the weekly projections and for replaying past gameweeks.

// Expected value of floor(count / per) when the count is random around `mean`
// (a Poisson count). Used for "1 point per 3 saves" and "-1 per 2 goals conceded".
function expectedPerBlock(mean, per) {
  let total = 0, p = Math.exp(-mean), cdf = 0;
  for (let x = 0; x <= 40; x++) {
    if (x > 0) p *= mean / x;
    cdf += p;
    if ((x + 1) % per === 0) total += 1 - cdf;   // adds P(count >= x + 1)
  }
  return total;
}

// A player's matches before `beforeRound`, oldest first.
function earlierMatches(rows, beforeRound) {
  return (rows || []).filter((m) => m.round < beforeRound)
    .sort((a, b) => a.round - b.round || String(a.kickoff_time).localeCompare(String(b.kickoff_time)));
}

// Team ratings from expected goals (blended with real goals) in finished matches.
// attack > 1 = creates more than average. leak > 1 = allows more than average.
function rateTeams(data, cfg, beforeRound) {
  const fixtureById = new Map(data.fixtures.map((f) => [f.id, f]));
  const xgIn = {};                                   // xgIn[fixtureId][teamId] = team xG in that match
  Object.values(data.histories).forEach((rows) => rows.forEach((m) => {
    const f = fixtureById.get(m.fixture);
    if (!f || m.round >= beforeRound) return;
    const team = m.was_home ? f.team_h : f.team_a;
    xgIn[f.id] = xgIn[f.id] || {};
    xgIn[f.id][team] = (xgIn[f.id][team] || 0) + num(m.expected_goals);
  }));

  const w = cfg.teams.realGoalsWeight;
  const tally = {};
  data.teams.forEach((t) => { tally[t.id] = { made: 0, allowed: 0, played: 0 }; });
  let total = 0, teamGames = 0;
  data.fixtures.forEach((f) => {
    if (!f.finished || f.event >= beforeRound || !xgIn[f.id] || f.team_h_score === null) return;
    const home = (1 - w) * (xgIn[f.id][f.team_h] || 0) + w * f.team_h_score;
    const away = (1 - w) * (xgIn[f.id][f.team_a] || 0) + w * f.team_a_score;
    tally[f.team_h].made += home; tally[f.team_h].allowed += away; tally[f.team_h].played++;
    tally[f.team_a].made += away; tally[f.team_a].allowed += home; tally[f.team_a].played++;
    total += home + away; teamGames += 2;
  });
  const average = teamGames ? total / teamGames : 1.4;
  const prior = cfg.teams.priorGames;
  const ratings = {};
  data.teams.forEach((t) => {
    const s = tally[t.id];
    ratings[t.id] = {
      played: s.played,
      attack: (s.made + prior * average) / (s.played + prior) / average,
      leak: (s.allowed + prior * average) / (s.played + prior) / average,
    };
  });
  return { ratings, average };
}

// What one fixture looks like for a team: expected goals for and against,
// plus how much easier than usual it is to attack (attackFactor).
// If bookmaker odds for the match are available (`oddsGoals`), they are blended in.
function fixtureOutlook(teamInfo, cfg, team, opp, home, oddsGoals) {
  const { ratings, average } = teamInfo;
  const s = cfg.teams.fixtureStrength;
  const h = home ? cfg.teams.homeAdvantage : 1 / cfg.teams.homeAdvantage;
  const oppLeak = Math.pow(ratings[opp].leak, s), oppAttack = Math.pow(ratings[opp].attack, s);
  const modelFor = average * ratings[team].attack * oppLeak * h;
  const modelAgainst = average * oppAttack * ratings[team].leak / h;
  let goalsFor = modelFor, goalsAgainst = modelAgainst;
  if (oddsGoals) {
    const w = cfg.odds.matchOddsWeight;
    goalsFor = (1 - w) * modelFor + w * oddsGoals.for;
    goalsAgainst = (1 - w) * modelAgainst + w * oddsGoals.against;
  }
  return {
    goalsFor, goalsAgainst, modelFor, modelAgainst, odds: oddsGoals || null,
    attackFactor: goalsFor / (average * ratings[team].attack),       // multiplies the player's own xG and xA
    pressureFactor: goalsAgainst / (average * ratings[team].leak),   // multiplies a keeper's usual saves
  };
}

// League-wide averages per position: what an unknown player is assumed to be like.
function positionAverages(data, cfg, beforeRound) {
  const acc = {};
  Object.values(POS).forEach((p) => {
    const returns = Object.fromEntries(['goal', 'assist', 'clean', 'other'].map(key => [key, { games: 0, bonus: 0 }]));
    acc[p] = { nineties: 0, xg: 0, xa: 0, saves: 0, full: 0, dc: 0, bonus: 0, played: 0, yellow: 0, returns };
  });
  Object.entries(data.histories).forEach(([id, rows]) => {
    const e = data.elements.get(Number(id));
    if (!e) return;
    const pos = POS[e.element_type], a = acc[pos], need = cfg.defensive.threshold[pos];
    rows.forEach((m) => {
      if (m.round >= beforeRound || m.minutes === 0) return;
      a.nineties += Math.min(m.minutes, 90) / 90; a.xg += num(m.expected_goals); a.xa += num(m.expected_assists); a.saves += m.saves;
      a.played++; a.yellow += m.yellow_cards;
      if (m.minutes >= 60) {
        a.full++; a.bonus += m.bonus;
        if (need && m.defensive_contribution >= need) a.dc++;
        // Count each appearance once, even one with both a goal and an assist.
        const key = pos !== 'GKP' && m.goals_scored > 0 ? 'goal'
          : pos !== 'GKP' && m.assists > 0 ? 'assist'
          : (pos === 'GKP' || pos === 'DEF') && m.clean_sheets > 0 ? 'clean' : 'other';
        a.returns[key].games++;
        a.returns[key].bonus += m.bonus;
      }
    });
  });
  const out = {};
  Object.entries(acc).forEach(([pos, a]) => {
    // Anchor sparse groups to the position average, especially early in the season.
    const bonus60 = a.full ? a.bonus / a.full : 0;
    const prior = cfg.form.averageWeight;
    const bonusByReturn = {};
    for (const [key, group] of Object.entries(a.returns)) {
      bonusByReturn[key] = group.games ? (group.bonus + prior * bonus60) / (group.games + prior) : bonus60;
    }
    out[pos] = {
      xg90: a.nineties ? a.xg / a.nineties : 0, xa90: a.nineties ? a.xa / a.nineties : 0, saves90: a.nineties ? a.saves / a.nineties : 0,
      dcRate: a.full ? a.dc / a.full : 0, bonus60, bonusByReturn, yellowRate: a.played ? a.yellow / a.played : 0,
    };
  });
  return out;
}

// Chance a Poisson count with this mean reaches `need` (for defensive contributions).
function chanceAtLeast(mean, need) {
  let p = Math.exp(-mean), below = 0;
  for (let x = 0; x < need; x++) { if (x > 0) p *= mean / x; below += p; }
  return 1 - below;
}

// The most recent past season anyone has data for (e.g. '2025/26').
function latestPastSeason(past) {
  let latest = '';
  Object.values(past).forEach((seasons) => seasons.forEach((s) => { if (s.season_name > latest) latest = s.season_name; }));
  return latest;
}

// A player's rates from last season's totals, or null if he barely played.
// Last season only has totals, so his defensive-contribution hit rate is
// estimated from his average actions per 90.
function lastSeasonRates(seasons, lastSeason, pos, cfg) {
  const s = (seasons || []).find((x) => x.season_name === lastSeason);
  if (!s || s.minutes < 270) return null;
  const nineties = s.minutes / 90, need = cfg.defensive.threshold[pos];
  return {
    xg90: num(s.expected_goals) / nineties, xa90: num(s.expected_assists) / nineties, saves90: s.saves / nineties,
    bonus60: s.bonus / Math.max(1, s.starts), yellowRate: s.yellow_cards / nineties,
    dcRate: need ? chanceAtLeast(s.defensive_contribution / nineties, need) : 0,
  };
}

// Identifies matches whose minutes reflect a suspension rather than selection:
// - a red-card match cut short before 60 minutes, plus up to 3 immediately following 0-minute matches,
// - 0-minute matches immediately following a yellow-card accumulation threshold
//   (5th yellow on/before GW19 = 1 match; 10th on/before GW32 = 2 matches; 15th = 3 matches).
function suspensionMask(matches) {
  const skip = new Array(matches.length).fill(false);
  let yellows = 0;
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    if (m.red_cards > 0) {
      if (m.minutes < 60) skip[i] = true;
      for (let k = 1; k <= 3 && i + k < matches.length; k++) {
        if (matches[i + k].minutes === 0) skip[i + k] = true;
        else break;
      }
    }
    const prev = yellows;
    yellows += num(m.yellow_cards);
    let ban = 0;
    if (prev < 5 && yellows >= 5 && m.round <= 19) ban = 1;
    else if (prev < 10 && yellows >= 10 && m.round <= 32) ban = 2;
    else if (prev < 15 && yellows >= 15) ban = 3;
    for (let k = 1; k <= ban && i + k < matches.length; k++) {
      if (matches[i + k].minutes === 0) skip[i + k] = true;
      else break;
    }
  }
  return skip;
}

// A player's underlying rates, in three layers:
//   1. a starting point: his rates last season (or the position average if he has none),
//   2. this season's matches, which move him away from that starting point,
//   3. recent matches (newer ones count more), which move him again.
// Minutes come from recent non-suspended matches (excluding red-card dismissals before 60'
// and subsequent suspended games), so a player who has lost his place drops fast without
// penalising returning regulars for bans.
function playerRates(e, rows, seasons, lastSeason, posAverage, cfg, beforeRound, returning = false) {
  const pos = POS[e.element_type];
  const need = cfg.defensive.threshold[pos];
  const matches = earlierMatches(rows, beforeRound);
  const tally = () => ({ weight: 0, full: 0, short: 0, nineties: 0, xg: 0, xa: 0, saves: 0, dc: 0, bonus: 0, played: 0, yellow: 0 });
  const recent = tally(), season = tally();
  matches.forEach((m, i) => {
    [[recent, Math.pow(cfg.form.decay, matches.length - 1 - i)], [season, 1]].forEach(([t, w]) => {
      t.weight += w;
      t.nineties += w * Math.min(m.minutes, 90) / 90;
      t.xg += w * num(m.expected_goals); t.xa += w * num(m.expected_assists); t.saves += w * m.saves;
      if (m.minutes > 0) { t.played += w; t.yellow += w * m.yellow_cards; }
      if (m.minutes >= 60) { t.full += w; t.bonus += w * m.bonus; if (need && m.defensive_contribution >= need) t.dc += w; }
      else if (m.minutes > 0) t.short += w;
    });
  });

  const skip = suspensionMask(matches);
  const eligible = matches.filter((_, i) => !skip[i]);
  // Don't mistake an active, dated absence for being dropped. Limit the
  // correction so an old role doesn't automatically survive a long injury.
  if (returning) {
    for (let i=0; i<4 && eligible.at(-1)?.minutes === 0; i++) eligible.pop();
  }
  const mins = tally();
  // Only relax the last interruption in a run of starts once a return has
  // actually happened. FPL's current news can't tell us why a player missed
  // an earlier start. Repeated spells on the bench still count in full.
  const fullStart = m => m.starts === 1 && m.minutes >= 60;
  const lastBreak = eligible.findLastIndex(m => !fullStart(m));
  const sub = eligible[lastBreak];
  const cameoWeight = clamp(cfg.minutes?.cameoWeight ?? 1, 0, 1);
  const cameo = cameoWeight < 1 && lastBreak >= 5 && lastBreak < eligible.length - 1 &&
    sub.starts === 0 && sub.minutes > 0 && sub.minutes < 60 &&
    eligible.slice(lastBreak - 5, lastBreak).every(fullStart);
  eligible.forEach((m, i) => {
    const w = Math.pow(cfg.form.decay, eligible.length - 1 - i) * (cameo && i === lastBreak ? cameoWeight : 1);
    mins.weight += w;
    mins.nineties += w * Math.min(m.minutes, 90) / 90;
    if (m.minutes >= 60) mins.full += w;
    else if (m.minutes > 0) mins.short += w;
  });

  const last = cfg.form.useLastSeason ? lastSeasonRates(seasons, lastSeason, pos, cfg) : null;
  const startWeight = last ? cfg.form.lastSeasonWeight : cfg.form.averageWeight;
  const k = cfg.form.seasonWeight;
  // `key` names the rate; `count` and `base` say what to divide by (e.g. xG per 90 minutes).
  const layered = (key, count, base) => {
    const start = last ? last[key] : posAverage[key];
    const seasonRate = (season[count] + startWeight * start) / (season[base] + startWeight);
    return (recent[count] + k * seasonRate) / (recent[base] + k);
  };
  return {
    matches: matches.length,
    cameoRound: cameo ? sub.round : null,
    hasLastSeason: !!last,
    p60: mins.weight ? mins.full / mins.weight : 0,           // chance he plays 60+ minutes
    pShort: mins.weight ? mins.short / mins.weight : 0,       // chance he plays 1-59 minutes
    pPlay: mins.weight ? Math.min(1, (mins.full + mins.short) / mins.weight) : 0,
    mins90: mins.weight ? mins.nineties / mins.weight : 0,    // expected share of 90 minutes
    xg90: layered('xg90', 'xg', 'nineties'),
    xa90: layered('xa90', 'xa', 'nineties'),
    saves90: layered('saves90', 'saves', 'nineties'),
    dcRate: layered('dcRate', 'dc', 'full'),        // chance of defensive contribution points when he plays 60+
    bonus60: layered('bonus60', 'bonus', 'full'),
    bonusByReturn: posAverage.bonusByReturn,
    bonusFixtureWeight: cfg.form.bonusFixtureWeight,
    yellowRate: layered('yellowRate', 'yellow', 'played'),
  };
}

// Expected points for one fixture, split into the parts FPL scores.
// `scorer` (optional) carries anytime goalscorer odds: his expected goals if he plays.
function savePoints(r, look) {
  // Condition the nonlinear saves threshold on minutes before averaging.
  const { fullTime, shortTime } = outlook.playTime(r);
  const rate = r.saves90 * look.pressureFactor;
  return r.p60 * expectedPerBlock(rate*fullTime, 3) + r.pShort * expectedPerBlock(rate*shortTime, 3);
}

// Estimate the bonus in a 60+ appearance. Mix personal form with the position's
// bonus in each mutually exclusive outcome, using this fixture's scoring odds.
function fixtureBonus(r, pos, look, goals, assists) {
  const personal = clamp(r.bonus60, 0, 3);
  const rates = r.bonusByReturn;
  if (!r.p60 || !rates || !r.bonusFixtureWeight) return r.p60 * personal;
  const { fullTime, shortTime } = outlook.playTime(r);
  const scale = fullTime / (r.p60 * fullTime + r.pShort * shortTime);
  const noGoal = pos === 'GKP' ? 1 : Math.exp(-goals * scale);
  const noAssist = pos === 'GKP' ? 1 : Math.exp(-assists * scale);
  const clean = pos === 'GKP' || pos === 'DEF' ? Math.exp(-look.goalsAgainst) : 0;
  const withoutAttack = clean * rates.clean + (1 - clean) * rates.other;
  const fixture = (1 - noGoal) * rates.goal
    + noGoal * ((1 - noAssist) * rates.assist + noAssist * withoutAttack);
  const weight = clamp(r.bonusFixtureWeight, 0, 1);
  return r.p60 * clamp((1 - weight) * personal + weight * fixture, 0, 3);
}

function fixturePoints(r, pos, sc, look, scorer) {
  let goalsInMatch = r.xg90 * r.mins90 * look.attackFactor;   // the model's expected goals for him
  if (scorer && r.pPlay > 0) {
    // Goalscorer bets are void if he doesn't play, so compare like with like: goals per appearance.
    const modelPerAppearance = goalsInMatch / r.pPlay;
    goalsInMatch = r.pPlay * ((1 - scorer.weight) * modelPerAppearance + scorer.weight * scorer.goalsPerAppearance);
  }
  const assistsInMatch = r.xa90 * r.mins90 * look.attackFactor;
  const parts = {
    appearance: r.p60 * sc.long_play + r.pShort * sc.short_play,
    goals: goalsInMatch * sc.goals_scored[pos],
    assists: assistsInMatch * sc.assists,
    cleanSheet: r.p60 * Math.exp(-look.goalsAgainst) * sc.clean_sheets[pos],
    conceded: r.p60 * expectedPerBlock(look.goalsAgainst, 2) * sc.goals_conceded[pos],
    saves: pos === 'GKP' ? savePoints(r, look) * sc.saves : 0,
    defensive: r.p60 * r.dcRate * sc.defensive_contribution[pos],
    bonus: fixtureBonus(r, pos, look, goalsInMatch, assistsInMatch),
    cards: r.pPlay * r.yellowRate * sc.yellow_cards,
  };
  return { parts, total: sum(Object.values(parts)) };
}

// Chance of playing next gameweek from the FPL injury flag.
function availability(e) {
  let avail = e.status === 'a' ? 1 : e.status === 'd' ? 0.5 : 0;
  if (e.chance_of_playing_next_round !== null && e.chance_of_playing_next_round !== undefined) avail = e.chance_of_playing_next_round / 100;
  return avail;
}

// ----------------------------- BOOKMAKER ODDS --------------------------------
// Optional. Turns bookmaker prices into numbers the model understands:
//   match odds      -> each team's expected goals in that match
//   goalscorer odds -> each player's expected goals if he plays
const ODDS_API = (typeof process !== 'undefined' && process.env && process.env.ODDS_API_BASE) ||
  'https://api.the-odds-api.com/v4/sports/soccer_epl/';

// The key comes from the ODDS_API_KEY environment variable or key.txt next to this script.
function readOddsKey() {
  if (typeof process === 'undefined' || typeof require === 'undefined') return null;
  if (process.env.ODDS_API_KEY) return process.env.ODDS_API_KEY.trim();
  const fs = require('fs'), path = require('path');
  const file = path.join(__dirname, 'key.txt');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() || null : null;
}

async function getOdds(pathAndQuery) {
  const res = await fetch(ODDS_API + pathAndQuery, { signal: AbortSignal.timeout(20000) });
  const left = res.headers.get('x-requests-remaining');
  if (!res.ok) {
    // The service explains itself in the reply, e.g. when the month's credits are used up.
    let said = '';
    try { const body = await res.json(); said = [body.error_code, body.message].filter(Boolean).join(' '); } catch (err) { /* no details */ }
    const outOfCredits = /quota|credit|usage/i.test(said) || left === '0';
    const why = outOfCredits ? 'this month\'s free credits are used up (they reset at the start of your next monthly cycle)'
      : res.status === 401 ? 'the key was rejected' : res.status === 429 ? 'too many requests at once' : 'HTTP ' + res.status;
    throw new Error('The Odds API: ' + why + (said && !outOfCredits ? ' (' + said + ')' : ''));
  }
  return { body: await res.json(), left: left === null ? null : Number(left) };
}

// Team names differ between FPL ("Man City") and bookmakers ("Manchester City").
const TEAM_ALIASES = {
  'man city': 'manchester city', 'man utd': 'manchester united', 'spurs': 'tottenham hotspur',
  "nott'm forest": 'nottingham forest', 'wolves': 'wolverhampton wanderers',
};
const LETTERS = { 'ø': 'o', 'æ': 'ae', 'ß': 'ss', 'ł': 'l', 'đ': 'd', 'ı': 'i', 'þ': 'th' };   // letters accents-stripping misses
const cleanName = (s) => String(s || '').toLowerCase().replace(/[øæßłđıþ]/g, (c) => LETTERS[c]).normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/&/g, ' and ').replace(/[^a-z ]/g, ' ').replace(/\b(fc|afc)\b/g, ' ').replace(/\s+/g, ' ').trim();
function sameTeam(fplTeam, oddsName) {
  const a = cleanName(TEAM_ALIASES[fplTeam.name.toLowerCase()] || fplTeam.name), b = cleanName(oddsName);
  return a === b || b.startsWith(a + ' ') || a.startsWith(b + ' ');
}

// Pair each bookmaker event with an FPL fixture: same teams, kick-off within two days.
function matchEvents(events, fixtures, teams) {
  const byId = new Map(teams.map((t) => [t.id, t]));
  const paired = {}, unmatched = [];
  events.forEach((ev) => {
    const f = fixtures.find((fx) => fx.kickoff_time && !fx.finished &&
      sameTeam(byId.get(fx.team_h), ev.home_team) && sameTeam(byId.get(fx.team_a), ev.away_team) &&
      Math.abs(new Date(fx.kickoff_time) - new Date(ev.commence_time)) < 2 * 864e5);
    if (f) paired[f.id] = ev; else unmatched.push(ev.home_team + ' v ' + ev.away_team);
  });
  return { paired, unmatched };
}

// Downloads odds (or reuses a recent copy saved in odds-cache.json).
// Costs about 2 credits for match odds plus 1 per match with goalscorer odds.
async function fetchOdds(cfg, base) {
  if (!cfg.odds.enabled) return { status: 'off', reason: 'switched off in CONFIG' };
  const key = readOddsKey();
  if (!key) return { status: 'off', reason: 'no key found (set ODDS_API_KEY, or put key.txt next to fpl.js)' };
  const fs = require('fs'), path = require('path');
  const cacheFile = path.join(__dirname, 'odds-cache.json');
  try {
    const cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    if (cache.nextGw === base.next.id && cache.savedAt <= Date.now() && Date.now() - cache.savedAt < cfg.odds.cacheHours * 36e5) return Object.assign(cache, { status: 'ok', fromCache: true });
  } catch (err) { /* no usable cache */ }

  try {
    const q = '&oddsFormat=decimal&apiKey=' + encodeURIComponent(key);
    const matches = await getOdds('odds/?regions=' + cfg.odds.matchRegion + '&markets=h2h,totals' + q);
    let left = matches.left;
    // Goalscorer odds only for next gameweek's matches (they are priced one match at a time).
    const { paired } = matchEvents(matches.body, base.fixtures, base.boot.teams);
    const scorers = {};
    for (const [fixtureId, ev] of Object.entries(paired)) {
      const fx = base.fixtures.find((f) => f.id === Number(fixtureId));
      if (fx.event !== base.next.id) continue;
      try {
        const r = await getOdds('events/' + ev.id + '/odds/?regions=' + cfg.odds.goalscorerRegion + '&markets=player_goal_scorer_anytime' + q);
        scorers[ev.id] = r.body;
        if (r.left !== null) left = r.left;
      } catch (err) { /* one match missing is fine */ }
    }
    const result = { savedAt: Date.now(), nextGw: base.next.id, matches: matches.body, scorers, left };
    fs.writeFileSync(cacheFile, JSON.stringify(result));
    return Object.assign(result, { status: 'ok', fromCache: false });
  } catch (err) {
    return { status: 'error', reason: err.message };
  }
}

// --- turning prices into goals ---
const poissonChance = (k, mean) => { let p = Math.exp(-mean); for (let i = 1; i <= k; i++) p *= mean / i; return p; };
function chanceOver(line, mean) {
  let below = 0;
  for (let k = 0; k <= Math.floor(line); k++) below += poissonChance(k, mean);
  return 1 - below;
}
// Chance the home side wins minus chance the away side wins, for given expected goals.
function winEdge(homeGoals, awayGoals) {
  let edge = 0;
  for (let h = 0; h <= 10; h++) for (let a = 0; a <= 10; a++) {
    if (h === a) continue;
    edge += (h > a ? 1 : -1) * poissonChance(h, homeGoals) * poissonChance(a, awayGoals);
  }
  return edge;
}
// Simple search for the x where f(x) = target, f increasing between lo and hi.
function solve(f, target, lo, hi) {
  for (let i = 0; i < 50; i++) { const mid = (lo + hi) / 2; if (f(mid) < target) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}

// One match's odds -> expected goals for each side.
// Prices are turned into chances with the bookmaker's margin removed, averaged
// over bookmakers. The over/under price fixes the total goals; the win/draw/loss
// prices fix how that total splits between the teams.
function goalsFromMatchOdds(ev, fallbackTotal) {
  const results = [], overs = {};
  (ev.bookmakers || []).forEach((bk) => (bk.markets || []).forEach((mk) => {
    if (mk.key === 'h2h') {
      const price = (name) => (mk.outcomes.find((o) => o.name === name) || {}).price;
      const ph = price(ev.home_team), pa = price(ev.away_team), pd = price('Draw');
      if (!ph || !pa || !pd) return;
      const total = 1 / ph + 1 / pa + 1 / pd;
      results.push({ home: 1 / ph / total, away: 1 / pa / total });
    }
    if (mk.key === 'totals') {
      const over = mk.outcomes.find((o) => o.name === 'Over'), under = mk.outcomes.find((o) => o.name === 'Under');
      if (!over || !under || over.point !== under.point) return;
      (overs[over.point] = overs[over.point] || []).push((1 / over.price) / (1 / over.price + 1 / under.price));
    }
  }));
  if (!results.length) return null;
  const pHome = sum(results.map((r) => r.home)) / results.length, pAway = sum(results.map((r) => r.away)) / results.length;
  // Use the most-quoted goals line (usually 2.5).
  const line = Object.keys(overs).sort((a, b) => overs[b].length - overs[a].length)[0];
  const total = line !== undefined
    ? solve((m) => chanceOver(Number(line), m), sum(overs[line]) / overs[line].length, 0.3, 7)
    : fallbackTotal;
  const share = solve((s) => winEdge(s * total, (1 - s) * total), pHome - pAway, 0.02, 0.98);
  return { home: share * total, away: (1 - share) * total, books: results.length };
}

// Which FPL player does a bookmaker name like "Erling Haaland" mean? Only players of the two teams are considered.
function findPlayer(name, candidates) {
  const n = cleanName(name), parts = n.split(' '), last = parts[parts.length - 1];
  const full = (e) => [cleanName(e.first_name + ' ' + e.second_name), cleanName(e.known_name), cleanName(e.web_name)];
  let hit = candidates.filter((e) => full(e).includes(n));
  if (hit.length === 1) return hit[0];
  hit = candidates.filter((e) => cleanName(e.second_name).split(' ').includes(last) || cleanName(e.web_name).split(' ').pop() === last);
  if (hit.length > 1) hit = hit.filter((e) => cleanName(e.first_name)[0] === n[0]);
  if (hit.length === 1) return hit[0];
  // Bookmakers often use full legal names ("Ogochukwu Onyeka Frank" for Frank Onyeka),
  // or drop hyphens ("Gannondoak"). Try those forms, accepting only a single clear match.
  const words = parts, squash = (s) => cleanName(s).replace(/ /g, '');
  hit = candidates.filter((e) => [squash(e.first_name + e.second_name), squash(e.known_name), squash(e.web_name)].includes(n.replace(/ /g, '')));
  if (hit.length === 1) return hit[0];
  hit = candidates.filter((e) => { const short = cleanName(e.web_name).split(' ').pop(); return short.length >= 4 && words.includes(short); });
  if (hit.length === 1) return hit[0];
  hit = candidates.filter((e) => cleanName(e.second_name).split(' ').some((t) => t.length >= 4 && words.includes(t)) &&
    cleanName(e.first_name).split(' ').some((t) => words.includes(t)));
  return hit.length === 1 ? hit[0] : null;
}

// Anytime goalscorer odds for one match -> each player's expected goals if he plays.
// The bookmaker's margin is removed by scaling each team's players down so that,
// allowing for who is likely to play, they add up to the team's expected goals.
function goalsFromScorerOdds(body, fx, teamGoals, players, ratesFor) {
  const chances = {};   // bookmaker name -> list of implied chances
  (body.bookmakers || []).forEach((bk) => (bk.markets || []).forEach((mk) => {
    if (mk.key !== 'player_goal_scorer_anytime') return;
    mk.outcomes.forEach((o) => {
      const yes = o.name === 'Yes' || (o.name === 'Over' && o.point === 0.5);
      if (yes && o.description && o.price > 1) (chances[o.description] = chances[o.description] || []).push(1 / o.price);
    });
  }));
  const candidates = players.filter((e) => e.team === fx.team_h || e.team === fx.team_a);
  const out = {}, missing = [], byTeam = {};
  Object.entries(chances).forEach(([name, list]) => {
    const e = findPlayer(name, candidates);
    if (!e) { missing.push(name); return; }
    const p = Math.min(0.95, sum(list) / list.length);
    out[e.id] = { name, rawChance: p, goals: -Math.log(1 - p) };   // chance of 1+ goals -> expected goals
    (byTeam[e.team] = byTeam[e.team] || []).push(e);
  });
  Object.entries(byTeam).forEach(([team, list]) => {
    const target = teamGoals[team] * 0.97;   // about 3% of goals are own goals
    const implied = sum(list.map((e) => out[e.id].goals * ratesFor(e).pPlay));
    const scale = implied > 0 ? clamp(target / implied, 0.6, 1) : 1;   // only ever removes margin
    list.forEach((e) => { out[e.id].goals *= scale; });
  });
  return { players: out, missing };
}

// Puts the odds into the shape the model uses, and writes a short status line for the page.
function interpretOdds(raw, ctx) {
  const empty = { goals: {}, scorers: {}, status: '' };
  if (raw.status === 'off') return Object.assign(empty, { status: 'Bookmaker odds are not used: ' + raw.reason + '.' });
  if (raw.status === 'error') return Object.assign(empty, { status: 'Bookmaker odds could not be fetched (' + raw.reason + '), so this run uses the model alone.' });

  const fixtures = ctx.data.fixtures, horizon = new Set(ctx.weeks.map((w) => w.gw));
  const { paired, unmatched } = matchEvents(raw.matches, fixtures, [...ctx.teams.values()]);
  const goals = {};
  Object.entries(paired).forEach(([id, ev]) => {
    const fx = fixtures.find((f) => f.id === Number(id));
    const model = fixtureOutlook(ctx.teamInfo, ctx.cfg, fx.team_h, fx.team_a, true);
    const g = goalsFromMatchOdds(ev, model.goalsFor + model.goalsAgainst);
    if (g) goals[id] = g;
  });

  const scorers = {}, missing = [];
  let scorerMatches = 0, scorerPlayers = 0;
  const players = [...ctx.elements.values()];
  const ratesFor = (e) => playerRates(e, ctx.data.histories[e.id], ctx.data.past[e.id], ctx.data.lastSeason, ctx.posAverages[POS[e.element_type]], ctx.cfg, ctx.next.id);
  Object.entries(paired).forEach(([id, ev]) => {
    const body = raw.scorers && raw.scorers[ev.id];
    if (!body) return;
    const fx = fixtures.find((f) => f.id === Number(id));
    const model = fixtureOutlook(ctx.teamInfo, ctx.cfg, fx.team_h, fx.team_a, true, goals[id] ? { for: goals[id].home, against: goals[id].away } : null);
    const teamGoals = { [fx.team_h]: model.goalsFor, [fx.team_a]: model.goalsAgainst };
    const res = goalsFromScorerOdds(body, fx, teamGoals, players, ratesFor);
    if (!Object.keys(res.players).length) return;
    scorers[id] = res.players; scorerMatches++; scorerPlayers += Object.keys(res.players).length; missing.push(...res.missing);
  });

  const notFound = [...new Set(missing)];
  const inHorizon = fixtures.filter((f) => horizon.has(f.event)).length;
  const withOdds = Object.keys(goals).filter((id) => horizon.has(fixtures.find((f) => f.id === Number(id)).event)).length;
  const nextCount = fixtures.filter((f) => f.event === ctx.next.id).length;
  const when = new Date(raw.savedAt).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' });
  let status = 'Bookmaker odds (fetched ' + when + (raw.fromCache ? ', reused from the saved copy' : '') + '): match odds for ' + withOdds + ' of ' + inHorizon + ' fixtures in the next ' + ctx.weeks.length + ' gameweeks';
  status += scorerMatches
    ? '; anytime goalscorer odds for ' + scorerMatches + ' of ' + nextCount + ' gameweek ' + ctx.next.id + ' matches (' + scorerPlayers + ' players' + (notFound.length ? '; not matched to an FPL player: ' + notFound.slice(0, 8).join(', ') + (notFound.length > 8 ? ' and ' + (notFound.length - 8) + ' more' : '') : '') + ')'
    : '; no anytime goalscorer odds yet for gameweek ' + ctx.next.id + ' (bookmakers usually publish them a few days before kick-off; run it again nearer the deadline)';
  if (unmatched.length) status += '. Bookmaker matches not paired with an FPL fixture: ' + unmatched.slice(0, 5).join(', ');
  if (raw.left !== null && raw.left !== undefined) status += '. Credits left this month: ' + raw.left;
  return { goals, scorers, status: status + '.' };
}

// ----------------------------- CHECKING THE MODEL ----------------------------
// Replays past gameweeks: for each one, projects every player using only the
// matches before it, then compares with what he actually scored.
// Injury news from the time isn't available, so everyone is treated as fit.
// Last season's totals are used too: they were known before this season began.
function backtest(data, cfg, rounds, minutes = outlook.minutesModel(cfg.minutes)) {
  const fixtureById = new Map(data.fixtures.map((f) => [f.id, f]));
  const records = [];
  const horizon = Math.max(5,cfg.horizonWeights.length);
  const origins = new Map();
  rounds.forEach((g) => {
    const settled = [];
    const teamInfo = rateTeams(data, cfg, g), posAvg = positionAverages(data, cfg, g);
    Object.entries(data.histories).forEach(([id, rows]) => {
      const e = data.elements.get(Number(id));
      const before = earlierMatches(rows, g);
      if (!e || before.length < 3) return;
      const pos = POS[e.element_type];
      const r = playerRates(e, rows, data.past[id], data.lastSeason, posAvg[pos], cfg, g);
      const regular = before.filter((m) => m.minutes >= 60).length / before.length >= 0.6;
      const adjusted = minutes.adjust(pos,r,0);
      if (regular) origins.set(id + '/' + g, r);
      const last = before.slice(-5);
      const form = sum(last.map(x=>x.total_points))/last.length;
      rows.filter((m) => m.round === g).forEach((m) => {
        const f = fixtureById.get(m.fixture);
        if (!f) return;
        const team = m.was_home ? f.team_h : f.team_a, opp = m.was_home ? f.team_a : f.team_h;
        const look=fixtureOutlook(teamInfo,cfg,team,opp,m.was_home);
        const pts=fixturePoints(adjusted,pos,data.scoring,look);
        const stats=regular ? outlook.distributionStats(
          outlook.fixtureDistribution(adjusted,pos,data.scoring,look,pts.parts,1)) : null;
        records.push({ g, regular, pos, projected:pts.total, actual:m.total_points, form, stats });
        for (let lead=0;lead<horizon;lead++) {
          const start = origins.get(id + '/' + (g-lead));
          if (start) settled.push([pos,start,lead,m]);
        }
      });
    });
    // No current-week outcomes are available during that week's prediction.
    for (const args of settled) minutes.observe(...args);
  });
  return records;
}

// Two plain measures from the replay, both for regular starters (the players you'd actually pick):
// how well projections line up with real scores, and how the top 20 each week really did.
function summariseBacktest(records) {
  const reg = records.filter((r) => r.regular);
  if (reg.length < 50) return null;
  const n = reg.length, mp = sum(reg.map((r) => r.projected)) / n, ma = sum(reg.map((r) => r.actual)) / n;
  const cov = sum(reg.map((r) => (r.projected - mp) * (r.actual - ma)));
  const vp = sum(reg.map((r) => (r.projected - mp) ** 2)), va = sum(reg.map((r) => (r.actual - ma) ** 2));
  const weeks = [...new Set(reg.map((r) => r.g))];
  const top = sum(weeks.map((g) => {
    const best = reg.filter((r) => r.g === g).sort((a, b) => b.projected - a.projected).slice(0, 20);
    return sum(best.map((r) => r.actual)) / best.length;
  })) / weeks.length;
  const tail = threshold => ({
    predicted:sum(reg.map(r=>threshold===10 ? r.stats.ten : r.stats.fifteen))/n,
    observed:reg.filter(r=>r.actual>=threshold).length/n,
  });
  return { weeks, n, ten:tail(10), fifteen:tail(15), mae: sum(reg.map(r=>Math.abs(r.projected-r.actual)))/n,
    formMae: sum(reg.map(r=>Math.abs(r.form-r.actual)))/n, correlation: cov / Math.sqrt(vp * va), topAverage: top, average: ma, projectedAverage: mp };
}

// ----------------------------- PREPARE ---------------------------------------
const CHIP_KEYS = ['3xc', 'bboost', 'freehit', 'wildcard'];
const CHIP_NAMES = { '3xc': 'Triple Captain', bboost: 'Bench Boost', freehit: 'Free Hit', wildcard: 'Wildcard' };
const DEFAULT_CHIP_WINDOWS = [
  { name: 'wildcard', number: 1, start_event: 2, stop_event: 19 },
  { name: 'wildcard', number: 1, start_event: 20, stop_event: 38 },
  { name: 'freehit', number: 1, start_event: 2, stop_event: 19 },
  { name: 'freehit', number: 1, start_event: 20, stop_event: 38 },
  { name: 'bboost', number: 1, start_event: 1, stop_event: 19 },
  { name: 'bboost', number: 1, start_event: 20, stop_event: 38 },
  { name: '3xc', number: 1, start_event: 1, stop_event: 19 },
  { name: '3xc', number: 1, start_event: 20, stop_event: 38 },
];

// Which chips are available for `nextGw` given FPL's two-set chip windows (`boot.chips`),
// prior usage (`history.chips`), and whether any Double Gameweek is scheduled or still
// expected before each chip's window expires.
function chipAvailability(boot, history, fixtures, nextGw, cfg) {
  const windows = (boot && Array.isArray(boot.chips) && boot.chips.length) ? boot.chips : DEFAULT_CHIP_WINDOWS;
  const usedRows = (history && history.chips) || [];
  const gwCounts = {};
  (fixtures || []).forEach((f) => {
    if (f.event === null || f.event === undefined) return;
    const m = (gwCounts[f.event] = gwCounts[f.event] || {});
    m[f.team_h] = (m[f.team_h] || 0) + 1;
    m[f.team_a] = (m[f.team_a] || 0) + 1;
  });
  const isDgwRound = (gw) => Object.values(gwCounts[gw] || {}).some((c) => c >= 2);
  const unscheduledFixtures = (fixtures || []).filter((f) => !f.finished && (f.event === null || f.event === undefined)).length;
  const isDgwThisWeek = isDgwRound(nextGw);

  const out = {};
  CHIP_KEYS.forEach((key) => {
    const win = windows.find((c) => c.name === key && nextGw >= c.start_event && nextGw <= c.stop_event);
    const nextWin = win ? null : windows.filter((c) => c.name === key && c.start_event > nextGw).sort((a, b) => a.start_event - b.start_event)[0];
    const startEvent = win ? win.start_event : (nextWin ? nextWin.start_event : 1);
    const stopEvent = win ? win.stop_event : (nextWin ? nextWin.stop_event : 38);
    let available = false, used = false, usedEvent = null, weeksLeft = null, badge = nextWin ? 'GW' + nextWin.start_event + '+' : 'Unavailable';

    if (win) {
      const usages = usedRows.filter((u) => u.name === key && u.event >= win.start_event && u.event <= win.stop_event);
      used = usages.length >= (win.number || 1);
      usedEvent = used ? usages[usages.length - 1].event : null;
      weeksLeft = win.stop_event - nextGw + 1;
      available = !used;
      badge = used ? 'Used GW' + usedEvent : 'Available';
    }

    let overridden = false;
    const ov = cfg.chipsOverride && cfg.chipsOverride[key];
    if (typeof ov === 'boolean') {
      available = ov;
      overridden = true;
      badge = available ? 'Available' : (usedEvent ? 'Used GW' + usedEvent : 'Unavailable');
    }

    if (key === 'freehit' && usedRows.some(c => c.name === key && c.event === nextGw - 1)) {
      available = false;
      badge = 'No consecutive Free Hits';
    }
    let hasScheduledDgw = false;
    for (let g = nextGw; g <= stopEvent; g++) if (isDgwRound(g)) { hasScheduledDgw = true; break; }
    const dgwExpected = hasScheduledDgw || (stopEvent > 19 && (unscheduledFixtures > 0 || nextGw <= cfg.chips.assumeDgwUntilGw));

    out[key] = {
      key, name: CHIP_NAMES[key], available, used, usedEvent, startEvent, stopEvent, weeksLeft,
      badge, overridden, isDgwThisWeek, hasScheduledDgw, unscheduledFixtures, dgwExpected,
    };
  });
  return out;
}

// Turns the raw API data into the facts the model needs.
function prepare(base, fetched, oddsRaw, cfg, health) {
  const { boot, fixtures, entry, history, transfers, picks, current, next } = base;
  const elements = new Map(boot.elements.map((e) => [e.id, e]));
  const teams = new Map(boot.teams.map((t) => [t.id, t]));
  const data = {
    fixtures, histories: fetched.histories, past: fetched.past, lastSeason: latestPastSeason(fetched.past),
    teams: boot.teams, elements, scoring: boot.game_config.scoring,
  };

  // Gameweeks in the horizon, and each team's fixtures in them.
  const lastWeek = Math.max(...boot.events.map((e) => e.id));
  const planWeeks = Array.from({ length: Math.min(lastWeek - next.id + 1, Math.max(5, cfg.horizonWeights.length)) },
    (_, i) => ({ gw: next.id + i, weight: cfg.horizonWeights[i] ?? 0 }));
  const weeks = planWeeks.slice(0, cfg.horizonWeights.length);
  const fixturesFor = {};   // fixturesFor[gw][teamId] = [{ opp, home }]
  planWeeks.forEach((x) => { fixturesFor[x.gw] = {}; });
  fixtures.forEach((f) => {
    if (!fixturesFor[f.event]) return;
    const week = fixturesFor[f.event];
    (week[f.team_h] = week[f.team_h] || []).push({ opp: f.team_a, home: true, fixtureId: f.id, kickoff: f.kickoff_time });
    (week[f.team_a] = week[f.team_a] || []).push({ opp: f.team_h, home: false, fixtureId: f.id, kickoff: f.kickoff_time });
  });

  for (const week of Object.values(fixturesFor)) for (const list of Object.values(week))
    list.sort((a,b)=>String(a.kickoff).localeCompare(String(b.kickoff)));
  const { squadIds, bank, pendingCount } = currentSquad(base, cfg);
  const cap = 1 + ((boot.game_settings && boot.game_settings.max_extra_free_transfers) ?? 4);
  const rawFt = countFreeTransfers(history.current, history.chips, cap);
  const derivedFt = Math.max(0, rawFt - pendingCount);
  const freeTransfers = cfg.freeTransfersOverride !== null ? cfg.freeTransfersOverride : derivedFt;
  if (!Number.isInteger(freeTransfers) || freeTransfers < 0 || freeTransfers > cap || !Number.isInteger(bank) || bank < 0)
    throw Error('Invalid bank or free transfer count. Check FPL and your overrides.');
  const pendingHit = cfg.freeTransfersOverride !== null ? 0 : Math.max(0, pendingCount - rawFt) * cfg.transfers.hitCost;

  const freeHitWeeks = new Set(history.chips.filter((c) => c.name === 'freehit').map((c) => c.event));
  const prices = {};
  squadIds.forEach((id) => { prices[id] = sellPrice(elements.get(id), transfers, freeHitWeeks); });

  if (Object.values(prices).some(p => !Number.isSafeInteger(p.paid) || !Number.isSafeInteger(p.sell)))
    throw Error('Missing selling prices. Refresh FPL transfer history.');

  // Replay finished gameweeks to show how the model has done this season.
  const lastFinished = current.finished ? current.id : current.id - 1;
  const rounds = [];
  for (let g = cfg.backtestFrom; g <= lastFinished; g++) rounds.push(g);

  const minutes = outlook.minutesModel(cfg.minutes);
  const records = backtest(data, cfg, rounds, minutes);
  const season = seasonOf(boot);
  if (!/^[a-zA-Z0-9_-]+$/.test(cfg.modelVersion)) throw Error('Use a simple model version label.');
  const version = cfg.modelVersion + '-' + require('node:crypto').createHash('sha256')
    .update(JSON.stringify([cfg.form, cfg.minutes, cfg.teams, cfg.defensive, cfg.backtestFrom, cfg.odds.matchOddsWeight, cfg.odds.goalscorerWeight, data.scoring]))
    .digest('hex').slice(0, 8);
  const revert = pendingCount ? {
    ids: picks.picks.map(p => p.element), bank: picks.entry_history.bank,
    sell: Object.fromEntries(picks.picks.map(({ element: id }) => [id,
      sellPrice(elements.get(id), transfers.filter(t => t.event < next.id), freeHitWeeks).sell])),
  } : null;
  const chipOptions = planWeeks.map(({ gw }) => {
    const status = chipAvailability(boot, history, fixtures, gw, cfg);
    return CHIP_KEYS.filter(k => status[k].available).map(chip => {
      const { startEvent, stopEvent, overridden } = status[chip];
      const win = boot.chips?.find(c => c.name === chip && c.start_event === startEvent);
      const used = history.chips.filter(c => c.name === chip && c.event >= startEvent && c.event <= stopEvent).length;
      return { chip, key: chip + startEvent, remaining: overridden ? 1 : (win?.number || 1) - used, stopEvent };
    });
  });
  const ctx = {
    season, version, health, minutes, planWeeks, chipOptions, revert, band: errorBands(records),
    banked: cfg.freeTransfersOverride == null ? rawFt : Math.min(cap, freeTransfers + pendingCount),
    maxMoves: boot.game_settings?.transfers_cap || 20, previousChip: history.chips.find(c => c.event === current.id)?.name,
    cfg, data, elements, teams, weeks, fixturesFor, squadIds, bank, freeTransfers, cap, prices,
    ftOverridden: cfg.freeTransfersOverride !== null, pendingCount, pendingHit,
    chipStatus: chipAvailability(boot, history, fixtures, next.id, cfg),
    teamInfo: rateTeams(data, cfg, next.id), posAverages: positionAverages(data, cfg, next.id),
    track: summariseBacktest(records),
    entry, current, next, freeHitReverted: base.freeHitReverted,
    teamLimit: (boot.game_settings && boot.game_settings.squad_team_limit) || 3,
  };
  ctx.odds = interpretOdds(oddsRaw || { status: 'off', reason: 'not requested' }, ctx);
  const upcoming = fixtures.filter(f => f.event === next.id);
  ctx.oddsCount = upcoming.filter(f => ctx.odds.goals[f.id]).length;
  ctx.oddsTime = oddsRaw?.savedAt;
  ctx.scorerCount = upcoming.filter(f=>ctx.odds.scorers[f.id]).length;
  if (ctx.oddsCount && cfg.odds.matchOddsWeight) ctx.version += '-match';
  if (ctx.scorerCount && cfg.odds.goalscorerWeight) ctx.version += '-scorer';
  if (oddsRaw?.status === 'error') health.warnings.push('Odds unavailable. Using model estimates only.');
  if (oddsRaw?.status === 'ok' && (ctx.oddsCount < upcoming.length || upcoming.some(f => !ctx.odds.scorers[f.id])))
    health.warnings.push('Partial odds coverage. See How it works for match and scorer counts.');
  return ctx;
}

// Squad: last deadline's picks, plus any transfers already made for next week.
function currentSquad(base, cfg) {
  const pending = base.transfers.filter((t) => t.event === base.next.id).reverse();   // oldest first
  let squadIds = base.picks.picks.map((p) => p.element);
  let bank = base.picks.entry_history.bank;
  pending.forEach((t) => {
    squadIds = squadIds.filter((id) => id !== t.element_out).concat(t.element_in);
    bank += t.element_out_cost - t.element_in_cost;
  });
  if (cfg.bankOverride !== null) bank = Math.round(cfg.bankOverride * 10);
  return { squadIds, bank, pendingCount: pending.length };
}

// ----------------------------- PROJECTION ------------------------------------
// Projected points for one player over the horizon.
function project(ctx, e) {
  const pos = POS[e.element_type];
  const back = outlook.returnDate(e.news, ctx.next.deadline_time);
  const rawRates = playerRates(e, ctx.data.histories[e.id], ctx.data.past[e.id], ctx.data.lastSeason, ctx.posAverages[pos], ctx.cfg, ctx.next.id, !!back && e.status !== 'a');
  const flag = availability(e);
  const nextParts = {};
  let scorerOdds = null;

  const cap = [];
  const planning = ctx.planWeeks.map((week, i) => {
    let upside = 0;
    const r = ctx.minutes.adjust(pos,rawRates,i);
    let dist = new Map([[0,1]]);
    const list = (ctx.fixturesFor[week.gw][e.team] || []).map((fx,leg) => {
      const chance = outlook.fixtureAvailability(e, flag, back, fx.kickoff, i, ctx.cfg.minutes, leg);
      const match = ctx.odds.goals[fx.fixtureId];
      const oddsGoals = match && (fx.home ? { for: match.home, against: match.away } : { for: match.away, against: match.home });
      const look = fixtureOutlook(ctx.teamInfo, ctx.cfg, e.team, fx.opp, fx.home, oddsGoals);
      const odds = ctx.odds.scorers[fx.fixtureId] && ctx.odds.scorers[fx.fixtureId][e.id];
      const scorer = odds && { goalsPerAppearance: odds.goals, weight: ctx.cfg.odds.goalscorerWeight };
      const pts = fixturePoints(r, pos, ctx.data.scoring, look, scorer);
      const mass = outlook.fixtureDistribution(r,pos,ctx.data.scoring,look,pts.parts,chance);
      dist = outlook.convolve(dist,mass);
      upside += (pts.parts.goals + pts.parts.assists + pts.parts.bonus) * chance;
      if (i === 0) {
        Object.entries(pts.parts).forEach(([k, v]) => { nextParts[k] = (nextParts[k] || 0) + v * chance; });
        if (odds) scorerOdds = odds;
      }
      return { opp: ctx.teams.get(fx.opp).short_name, home: fx.home, look, chance, points: pts.total * chance };
    });
    const x = sum(list.map(f => f.points));
    const stats = outlook.distributionStats(dist);
    cap.push(outlook.rankScore(x,upside,stats,ctx.cfg.captain));
    const avail = list.length ? Math.max(...list.map(f=>f.chance)) : flag;
    return { gw: week.gw, list, x, stats, avail, rates: r };
  });
  const { rates: r, avail } = planning[0];
  const fixtures = planning.slice(0, ctx.weeks.length);
  const x = fixtures.map((f) => f.x);
  const issue = ctx.health.issues[e.id] || (r.matches < 5 ? 'Limited history' : avail < 1 ? 'Availability doubt' : r.p60 < ctx.cfg.lowStartFlag ? 'Minutes risk' : '');
  const range = !ctx.health.issues[e.id] && fixtures[0].list.length === 1 ? ctx.band(pos, x[0]) : null;

  return {
    id: e.id, name: e.web_name, team: e.team, club: ctx.teams.get(e.team).short_name, pos,
    cost: e.now_cost, status: e.status, news: e.news || '', penalties: e.penalties_order,
    rates: r, avail, back, fixtures, planning, cap, issue, range, nextParts, scorerOdds,
    x, xNext: x[0] || 0, xHorizon: sum(x.map((v, i) => v * ctx.weeks[i].weight)),
  };
}

// ----------------------------- TEAM SELECTION --------------------------------
// Best legal eleven for horizon week i: 1 GKP, 3-5 DEF, 2-5 MID, 1-3 FWD.
function bestEleven(squad, i) {
  const by = { GKP: [], DEF: [], MID: [], FWD: [] };
  squad.forEach((p) => by[p.pos].push(p));
  Object.values(by).forEach((list) => list.sort((a, b) => b.x[i] - a.x[i] || a.id - b.id));
  let best = null;
  for (let d = 3; d <= 5; d++) for (let m = 2; m <= 5; m++) {
    const f = 10 - d - m;
    if (f < 1 || f > 3) continue;
    const xi = [by.GKP[0], ...by.DEF.slice(0, d), ...by.MID.slice(0, m), ...by.FWD.slice(0, f)];
    const total = sum(xi.map((p) => p.x[i]));
    if (!best || total > best.total) best = { xi, total };
  }
  const bench = squad.filter((p) => !best.xi.includes(p)).sort((a, b) => b.x[i] - a.x[i]);
  const captain = best.xi.reduce((best,p)=>captainCompare(p,best,i)<0 ? p : best);
  return { xi: best.xi, bench, total: best.total, captain };
}

// All optimisers pay the selected captain's real xPts. Only selection uses
// the preference score. Stable ties keep the planner and fast search in sync.
function captainCompare(a,b,i=0) {
  return (b.cap?.[i] ?? b.x[i]) - (a.cap?.[i] ?? a.x[i]) || b.x[i]-a.x[i] || a.id-b.id;
}
function captainScore(p) { return p.cap?.[0] ?? p.xNext; }
function pointsXI(squad,i) {
  const team = bestEleven(squad,i);
  return team.total + team.captain.x[i];
}

// One number for a whole 15-man squad over the horizon:
// starters + captain's extra points + a weighted share of the bench.
function squadValue(ctx, squad) {
  const b = ctx.cfg.bench;
  let value = 0;
  ctx.weeks.forEach((week, i) => {
    const team = bestEleven(squad, i);
    const captain = team.captain.x[i];
    const bench = sum(team.bench.map((p) => p.x[i] * (p.pos === 'GKP' ? b.keeperWeight : b.outfieldWeight)));
    value += week.weight * (team.total + captain + bench);
  });
  return value;
}

// ----------------------------- TRANSFERS -------------------------------------
// Is this player allowed to be suggested as a buy at all?
function buyable(ctx, p) {
  const t = ctx.cfg.transfers;
  return Number.isSafeInteger(p.cost) && p.status !== 'u' && p.rates.matches >= t.minMatches && p.rates.p60 >= t.minStartChance && p.avail >= t.minAvailability;
}

// Keep a player only if fewer than `depth` better players cost the same or less.
function efficientPool(players, depth) {
  const pool = { GKP: [], DEF: [], MID: [], FWD: [] };
  players.slice().sort((a, b) => b.xHorizon - a.xHorizon).forEach((p) => {
    if (pool[p.pos].filter((k) => k.cost <= p.cost).length < depth) pool[p.pos].push(p);
  });
  return pool;
}

function clubCounts(squad) {
  const counts = {};
  squad.forEach((p) => { counts[p.team] = (counts[p.team] || 0) + 1; });
  return counts;
}

// Compare the same completed move(s) on either side of one deadline. The
// squads, bank and subsequent XIs then match. Only GW0 and the hits differ.
function transferTiming(ctx, count, xiGain) {
  const t = ctx.cfg.transfers, ft = ctx.freeTransfers;
  const hit = Math.max(0,count-ft)*t.hitCost;
  const laterHit = Math.max(0,count-Math.min(ctx.cap,ft+1))*t.hitCost;
  const canWait = ctx.weeks.length > 1;
  const edge = xiGain - hit + laterHit;
  const hurdle = ft >= ctx.cap ? 0 : t.rollValue;
  return { hit, laterHit, xiGain, canWait, edge, hurdle, wait: canWait && edge < hurdle };
}

function findTransfers(ctx, squad, pool) {
  const t = ctx.cfg.transfers;
  const baseValue = squadValue(ctx, squad), baseXI = pointsXI(squad,0);
  const sell = (p) => ctx.prices[p.id].sell;
  const legalClubs = (newSquad) => Object.values(clubCounts(newSquad)).every((n) => n <= ctx.teamLimit);
  // Split each move's score into player-projection gain and credit for extra bank freed (capped).
  const scoreMove = (newSquad, left, count) => {
    const playerGain = squadValue(ctx, newSquad) - baseValue;
    const freed = Math.max(0, left - ctx.bank) / 10;   // extra £m freed compared with now
    const moneyGain = Math.min(freed, t.moneyValueCap) * t.moneyValue;
    const timing = transferTiming(ctx,count,pointsXI(newSquad,0)-baseXI);
    return { playerGain, moneyGain, freed, timing, gain: playerGain + moneyGain };
  };

  const singles = [];
  squad.forEach((out) => pool[out.pos].forEach((inn) => {
    const left = ctx.bank + sell(out) - inn.cost;
    if (left < 0 || ctx.pendingCount + 1 > ctx.maxMoves) return;
    const newSquad = squad.map((p) => (p === out ? inn : p));
    if (!legalClubs(newSquad)) return;
    singles.push(Object.assign({ moves: [{ out, inn }], left, newSquad }, scoreMove(newSquad, left, 1)));
  }));
  // Keep moves that clear the player-projection floor ahead of cash-only downgrades.
  const ok = (m) => m.playerGain > 0 && m.playerGain >= t.minPlayerGain ? 1 : 0;
  const priority = m => ok(m) && !m.timing.wait && (m.gain-m.timing.hit >= t.minGain || (ctx.freeTransfers >= ctx.cap && m.gain>0)) ? 2 : ok(m);
  const compare = (a,b)=>priority(b)-priority(a) || b.gain-a.gain;
  singles.sort(compare);

  // Best pair overall, and the best pair that buys at least one player in each position.
  const bestPairs = { ALL: null, GKP: null, DEF: null, MID: null, FWD: null };
  for (let a = 0; a < squad.length; a++) for (let b = a + 1; b < squad.length; b++) {
    const out1 = squad[a], out2 = squad[b];
    const funds = ctx.bank + sell(out1) + sell(out2);
    pool[out1.pos].forEach((in1) => pool[out2.pos].forEach((in2) => {
      if (in1 === in2 || ctx.pendingCount + 2 > ctx.maxMoves) return;
      const left = funds - in1.cost - in2.cost;
      if (left < 0) return;
      const newSquad = squad.map((p) => (p === out1 ? in1 : p === out2 ? in2 : p));
      if (!legalClubs(newSquad)) return;
      const scored = scoreMove(newSquad, left, 2);
      if (!ok(scored)) return;
      ['ALL', in1.pos, in2.pos].forEach((key) => {
        if (bestPairs[key] && compare(scored,bestPairs[key]) >= 0) return;
        bestPairs[key] = Object.assign({ moves: [{ out: out1, inn: in1 }, { out: out2, inn: in2 }], left, newSquad }, scored);
      });
    }));
  }
  return { singles, bestPairs, baseValue };
}

// A sentence or two of reasoning for one swap, built from the same inputs the model used.
function explainMove(ctx, move, newSquad) {
  const { out, inn } = move;
  const run = (p) => p.fixtures.slice(0, 3).map((f) => f.list.map((x) => x.opp + (x.home ? ' (H)' : ' (A)')).join(' + ') || 'blank').join(', ');
  const ri = inn.rates, ro = out.rates;
  let why = inn.name + ' projects ' + r1(inn.xHorizon) + ' weighted points over the next ' + ctx.weeks.length + ' gameweeks against ' +
    r1(out.xHorizon) + ' for ' + out.name + '. He plays 60+ minutes ' + pct(ri.p60) + ' of the time (v ' + pct(ro.p60) + ')';
  if (inn.pos === 'GKP') why += ', makes ' + r1(ri.saves90) + ' saves per 90 (v ' + r1(ro.saves90) + ')';
  else why += ', with xG + xA of ' + r2(ri.xg90 + ri.xa90) + ' per 90 (v ' + r2(ro.xg90 + ro.xa90) + ')';
  if (inn.pos === 'DEF' || (ri.dcRate + ro.dcRate) > 0.4) why += ' and defensive contribution points in ' + pct(ri.dcRate) + ' of full games (v ' + pct(ro.dcRate) + ')';
  why += '.';
  if (out.avail < 1) why += ' ' + out.name + ' is flagged at ' + pct(out.avail) + ' to play.';
  why += ' Next fixtures: ' + run(inn) + ' (his) v ' + run(out) + '. ';
  why += bestEleven(newSquad, 0).xi.includes(inn) ? 'He would go straight into your eleven.' : 'He would be a playing option on your bench.';
  return why;
}

// ----------------------------- CHIPS -----------------------------------------
// Effective selling-price budget for Wildcard and Free Hit: keeping a player
// you already own costs his selling price rather than his current market price.
function chipBudget(ctx) {
  const owned = new Set(ctx.squadIds);
  const total = ctx.bank + sum(ctx.squadIds.map((id) => (ctx.prices[id] ? ctx.prices[id].sell : ctx.elements.get(id).now_cost)));
  const cost = (p) => (owned.has(p.id) && ctx.prices[p.id] ? ctx.prices[p.id].sell : p.cost);
  return { owned, total, cost };
}

function efficientPoolBy(players, depth, scoreFn, costFn) {
  const pool = { GKP: [], DEF: [], MID: [], FWD: [] };
  players.slice().sort((a, b) => scoreFn(b) - scoreFn(a) || costFn(a) - costFn(b)).forEach((p) => {
    if (pool[p.pos].filter((k) => costFn(k) <= costFn(p)).length < depth) pool[p.pos].push(p);
  });
  return pool;
}

// Allocation-light equivalent of squadValue() used inside the Wildcard search loop.
function fastSquadValue(ctx, squad) {
  const b = ctx.cfg.bench;
  const gks = [], defs = [], mids = [], fwds = [];
  for (let i = 0; i < 15; i++) {
    const p = squad[i];
    if (p.pos === 'GKP') gks.push(p);
    else if (p.pos === 'DEF') defs.push(p);
    else if (p.pos === 'MID') mids.push(p);
    else fwds.push(p);
  }
  const byW = (arr, k) => arr.sort((x, y) => y.x[k] - x.x[k] || x.id - y.id);
  let value = 0;
  for (let i = 0; i < ctx.weeks.length; i++) {
    const g0 = gks[0].x[i], g1 = gks[1].x[i];
    const gkTop = g0 >= g1 ? g0 : g1, gkBot = g0 >= g1 ? g1 : g0;
    byW(defs, i); byW(mids, i); byW(fwds, i);
    const d0 = defs[0].x[i], d1 = d0 + defs[1].x[i], d2 = d1 + defs[2].x[i], d3 = d2 + defs[3].x[i], d4 = d3 + defs[4].x[i];
    const m0 = mids[0].x[i], m1 = m0 + mids[1].x[i], m2 = m1 + mids[2].x[i], m3 = m2 + mids[3].x[i], m4 = m3 + mids[4].x[i];
    const f0 = fwds[0].x[i], f1 = f0 + fwds[1].x[i], f2 = f1 + fwds[2].x[i];
    const dP = [0, d0, d1, d2, d3, d4], mP = [0, m0, m1, m2, m3, m4], fP = [0, f0, f1, f2];
    let bestTotal = -1e9, bestBenchOut = 0, nd=0, nm=0, nf=0;
    for (let d = 3; d <= 5; d++) for (let m = 2; m <= 5; m++) {
      const f = 10 - d - m;
      if (f < 1 || f > 3) continue;
      const tot = gkTop + dP[d] + mP[m] + fP[f];
      if (tot > bestTotal) {
        bestTotal = tot; nd=d; nm=m; nf=f;
        bestBenchOut = (d4 - dP[d]) + (m4 - mP[m]) + (f2 - fP[f]);
      }
    }
    let captain = g0 > g1 || (g0 === g1 && gks[0].id < gks[1].id) ? gks[0] : gks[1];
    for (let k=0; k<nd; k++) if (captainCompare(defs[k],captain,i)<0) captain=defs[k];
    for (let k=0; k<nm; k++) if (captainCompare(mids[k],captain,i)<0) captain=mids[k];
    for (let k=0; k<nf; k++) if (captainCompare(fwds[k],captain,i)<0) captain=fwds[k];
    const cap = captain.x[i];
    value += ctx.weeks[i].weight * (bestTotal + cap + gkBot * b.keeperWeight + bestBenchOut * b.outfieldWeight);
  }
  return value;
}

function weekSquadValue(ctx, squad, i) {
  const b = ctx.cfg.bench;
  const team = bestEleven(squad, i);
  const cap = team.captain.x[i];
  const bench = sum(team.bench.map((p) => p.x[i] * (p.pos === 'GKP' ? b.keeperWeight : b.outfieldWeight)));
  return team.total + cap + bench;
}

// Search every formation for XI + captain points. Only after selecting the XI
// do we use the remaining budget to optimise the four reserves together.
function buildFreeHitSquad(ctx, squad, candidates) {
  const { owned, total: totalBudget, cost: effCost } = chipBudget(ctx);
  const allBuyable = squad.concat(candidates).filter(p => buyable(ctx, p));
  const buyByPos = { GKP: [], DEF: [], MID: [], FWD: [] };
  allBuyable.forEach((p) => buyByPos[p.pos].push(p));
  if (buyByPos.GKP.length < 1 || buyByPos.DEF.length < 3 || buyByPos.MID.length < 2 || buyByPos.FWD.length < 1) return null;

  const projMap = new Map(squad.concat(candidates).map((p) => [p.id, p]));
  const cheapPool = { GKP: [], DEF: [], MID: [], FWD: [] };
  [...ctx.elements.values()].filter((e) => e.status !== 'u' && Number.isSafeInteger(e.now_cost)).forEach((e) => {
    const pos = POS[e.element_type];
    let p = projMap.get(e.id) || ctx.projections?.get(e.id);
    if (!p && ctx.data.histories[e.id]) p = project(ctx, e);
    if (!p) {
      p = {
        id: e.id, name: e.web_name, team: e.team, club: ctx.teams.get(e.team).short_name, pos,
        cost: e.now_cost, status: e.status, news: e.news || '', penalties: e.penalties_order,
        rates: { matches: 0, hasLastSeason: false, p60: 0, pShort: 0, pPlay: 0, mins90: 0, xg90: 0, xa90: 0, saves90: 0, dcRate: 0, bonus60: 0, yellowRate: 0 },
        avail: availability(e), fixtures: ctx.weeks.map((w) => ({ gw: w.gw, list: [], x: 0 })),
        nextParts: {}, scorerOdds: null, x: ctx.weeks.map(() => 0), xNext: 0, xHorizon: 0,
      };
    }
    cheapPool[pos].push(p);
  });
  Object.values(cheapPool).forEach((arr) => arr.sort((a, b) => effCost(a) - effCost(b) || b.avail - a.avail || b.xNext - a.xNext));

  const nextPool = efficientPoolBy(
    allBuyable,
    Math.max(6, ctx.cfg.chips.poolDepth + 2),
    (p) => p.xNext + 1e-4 * captainScore(p),
    effCost
  );
  squad.filter((p) => buyable(ctx, p)).forEach((p) => {
    if (!nextPool[p.pos].includes(p)) nextPool[p.pos].push(p);
  });

  const regular = new Set(allBuyable.filter(p => p.pos !== 'GKP' && p.xNext > 0).map(p => p.id));
  const cover = p => regular.has(p.id) ? 1 : 0;
  const reservePoints = p => p.xNext * (p.pos === 'GKP' ? 0.05 : 1);

  function fillBench(xi, remBudget, upgrade) {
    const counts = { GKP: 2, DEF: 5, MID: 5, FWD: 3 };
    xi.forEach((p) => { counts[p.pos]--; });
    const used = new Set(xi.map((p) => p.id));
    const clubs = clubCounts(xi);
    const slots = ['DEF', 'MID', 'FWD', 'GKP'].flatMap(pos => Array(counts[pos]).fill(pos));
    const pool = upgrade ? {} : cheapPool;
    const minCost = [0, 0, 0, 0, 0], maxPoints = [0, 0, 0, 0, 0], maxCover = [0, 0, 0, 0, 0];
    // Optimistic bounds ignore competing for the same player or club slot.
    // During the XI search we only need one feasible completion, cheapest first.
    for (let i = 3; i >= 0; i--) {
      const pos = slots[i];
      if (upgrade && !pool[pos]) {
        // The planner picks its XI again from all 15. Don't let a speculative
        // reserve bypass the starting filters or change captain via a new formation.
        const maxBenched = { GKP: 1, DEF: 2, MID: 3, FWD: 2 };
        const replaceable = xi.filter(p => pos === p.pos || (pos !== 'GKP' && counts[p.pos] < maxBenched[p.pos]));
        const ceiling = Math.min(...replaceable.map(p => p.xNext));
        pool[pos] = cheapPool[pos].filter(p => !used.has(p.id) && p.xNext <= ceiling && (clubs[p.team] || 0) < ctx.teamLimit)
          .sort((a,b) => cover(b) - cover(a) || b.xNext - a.xNext || effCost(a) - effCost(b));
      }
      if (!pool[pos].length) return null;
      minCost[i] = minCost[i + 1] + effCost(cheapPool[pos][0]);
      if (upgrade) {
        maxPoints[i] = maxPoints[i + 1] + Math.max(...pool[pos].map(reservePoints));
        maxCover[i] = maxCover[i + 1] + cover(pool[pos][0]);
      }
    }
    if (remBudget < minCost[0]) return null;

    const bench = [];
    let best = null;
    function search(i, from, cost, regulars, points) {
      const pos = slots[i], options = pool[pos];
      for (let j = from; j < options.length; j++) {
        const p = options[j], nextCost = cost + effCost(p);
        if (nextCost + minCost[i + 1] > remBudget) {
          if (!upgrade) break;
          continue;
        }
        if (used.has(p.id) || (clubs[p.team] || 0) >= ctx.teamLimit) continue;
        const n = regulars + cover(p), score = points + reservePoints(p);
        // The keeper is last. Maximise outfield cover first, then weighted
        // points across all four places, then leave any surplus in the bank.
        const possible = n + maxCover[i + 1];
        if (best && (possible < best.regulars ||
            (possible === best.regulars && score + maxPoints[i + 1] < best.points - 1e-9))) break;
        if (pos === 'GKP') {
          if (!best || n > best.regulars || score > best.points + 1e-9 ||
              (Math.abs(score - best.points) < 1e-9 && nextCost < best.benchCost)) {
            // Equal projections can still change the planner's XI on a tie.
            if (upgrade && bestEleven([...xi, ...bench, p], 0).xi.some(q => !used.has(q.id))) continue;
            best = { bench: [...bench,p], benchCost: nextCost, regulars: n, points: score };
          }
          break; // First affordable keeper is best for this outfield combination.
        }
        bench.push(p);
        clubs[p.team] = (clubs[p.team] || 0) + 1;
        // Same-position choices use increasing indices, avoiding duplicate picks and permutations.
        search(i + 1, slots[i + 1] === pos ? j + 1 : 0, nextCost, n, score);
        clubs[p.team]--;
        bench.pop();
        if (!upgrade && best) return;
      }
    }
    search(0, 0, 0, 0, 0);
    return best;
  }

  const scoreXI = (arr) => {
    let total = 0, captain = arr[0], notOwned = 0;
    for (let i = 0; i < arr.length; i++) {
      const p = arr[i];
      total += p.xNext;
      if (captainCompare(p,captain)<0) captain=p;
      if (!owned.has(p.id)) notOwned++;
    }
    return total + captain.xNext - 1e-7 * notOwned;
  };

  // A cheap completion is enough to explore a seed. Keep intermediate XIs
  // in case a later upgrade only fits with a reserve who would start.
  const choices = new Map();
  function climbXI(seedXi) {
    const xi = seedXi.slice();
    const used = new Set(xi.map((p) => p.id));
    const clubs = clubCounts(xi);
    let xiCost = sum(xi.map(effCost));
    if (!fillBench(xi, totalBudget - xiCost, false)) return;
    let curSc = scoreXI(xi);
    for (let step = 0; ; step++) {
      const key = xi.map(p => p.id).sort((a,b) => a-b).join(',');
      choices.set(key, { xi: xi.slice(), xiCost, sc: curSc });
      if (step >= 40) return;
      let b1 = null;
      for (let i = 0; i < 11; i++) {
        const out = xi[i];
        for (const inn of nextPool[out.pos]) {
          if (used.has(inn.id)) continue;
          if (inn.team !== out.team && (clubs[inn.team] || 0) >= ctx.teamLimit) continue;
          const cand = xi.slice(); cand[i] = inn;
          const sc = scoreXI(cand);
          if (sc <= curSc + 1e-6 || (b1 && sc <= b1.sc)) continue;
          const nc = xiCost - effCost(out) + effCost(inn);
          if (!fillBench(cand, totalBudget - nc, false)) continue;
          b1 = { i, out, inn, nc, sc };
        }
      }
      if (b1) {
        used.delete(b1.out.id); used.add(b1.inn.id);
        clubs[b1.out.team]--; clubs[b1.inn.team] = (clubs[b1.inn.team] || 0) + 1;
        xi[b1.i] = b1.inn; xiCost = b1.nc; curSc = b1.sc;
        continue;
      }
      let b2 = null;
      for (let i = 0; i < 11; i++) for (let j = i + 1; j < 11; j++) {
        const o1 = xi[i], o2 = xi[j];
        for (const i1 of nextPool[o1.pos]) {
          if (used.has(i1.id)) continue;
          for (const i2 of nextPool[o2.pos]) {
            if (i1.id === i2.id || used.has(i2.id)) continue;
            const cand = xi.slice(); cand[i] = i1; cand[j] = i2;
            const sc = scoreXI(cand);
            if (sc <= curSc + 1e-6 || (b2 && sc <= b2.sc)) continue;
            clubs[o1.team]--; clubs[o2.team]--;
            const ok = (clubs[i1.team] || 0) + 1 <= ctx.teamLimit && (clubs[i2.team] || 0) + (i1.team === i2.team ? 2 : 1) <= ctx.teamLimit;
            clubs[o1.team]++; clubs[o2.team]++;
            if (!ok) continue;
            const nc = xiCost - effCost(o1) - effCost(o2) + effCost(i1) + effCost(i2);
            if (!fillBench(cand, totalBudget - nc, false)) continue;
            b2 = { i, j, o1, o2, i1, i2, nc, sc };
          }
        }
      }
      if (!b2) return;
      used.delete(b2.o1.id); used.delete(b2.o2.id); used.add(b2.i1.id); used.add(b2.i2.id);
      clubs[b2.o1.team]--; clubs[b2.o2.team]--;
      clubs[b2.i1.team] = (clubs[b2.i1.team] || 0) + 1;
      clubs[b2.i2.team] = (clubs[b2.i2.team] || 0) + 1;
      xi[b2.i] = b2.i1; xi[b2.j] = b2.i2; xiCost = b2.nc; curSc = b2.sc;
    }
  }

  for (let d = 3; d <= 5; d++) for (let m = 2; m <= 5; m++) {
    const f = 10 - d - m;
    if (f < 1 || f > 3) continue;
    const slots = ['GKP', ...Array(d).fill('DEF'), ...Array(m).fill('MID'), ...Array(f).fill('FWD')];
    const seed1 = [], used1 = new Set(), clubs1 = {};
    let ok1 = true;
    for (const pos of slots) {
      const p = buyByPos[pos].slice().sort((a, b) => effCost(a) - effCost(b) || b.xNext - a.xNext)
        .find((x) => !used1.has(x.id) && (clubs1[x.team] || 0) < ctx.teamLimit);
      if (!p) { ok1 = false; break; }
      seed1.push(p); used1.add(p.id); clubs1[p.team] = (clubs1[p.team] || 0) + 1;
    }
    if (ok1) climbXI(seed1);

    const sqBy = { GKP: [], DEF: [], MID: [], FWD: [] };
    squad.filter((p) => buyable(ctx, p)).sort((a, b) => b.xNext - a.xNext).forEach((p) => sqBy[p.pos].push(p));
    if (sqBy.GKP.length >= 1 && sqBy.DEF.length >= d && sqBy.MID.length >= m && sqBy.FWD.length >= f) {
      const seed2 = [sqBy.GKP[0], ...sqBy.DEF.slice(0, d), ...sqBy.MID.slice(0, m), ...sqBy.FWD.slice(0, f)];
      climbXI(seed2);
    }
  }
  let best, fb;
  for (const choice of [...choices.values()].sort((a,b) => b.sc - a.sc)) {
    fb = fillBench(choice.xi, totalBudget - choice.xiCost, true);
    if (fb) { best = choice; break; }
  }
  if (!best) return null;
  const gkSub = fb.bench.find((p) => p.pos === 'GKP');
  const bench = [gkSub, ...fb.bench.filter((p) => p !== gkSub).sort((a, b) => b.xNext - a.xNext)].filter(Boolean);
  const fhSquad = [...best.xi, ...bench];
  const team = bestEleven(fhSquad,0);
  const order = team.xi.slice().sort(captainCompare);
  const gw0Total = team.total + team.captain.xNext;
  const left = totalBudget - best.xiCost - fb.benchCost;
  const fhIds = new Set(fhSquad.map((p) => p.id));

  return {
    squad: fhSquad, xi: team.xi, bench: team.bench, team,
    captain: order[0], vice: order[1], captainOptions: order.slice(0, 4),
    gw0Total, left,
    kept: fhSquad.filter((p) => owned.has(p.id)),
    ins: fhSquad.filter((p) => !owned.has(p.id)),
    outs: squad.filter((p) => !fhIds.has(p.id)),
  };
}

// Five-week Wildcard optimizer: builds the 15-man squad maximising full-horizon
// squadValue (starters + captain + bench weights, all 15 regular starters).
function buildWildcardSquad(ctx, squad, candidates) {
  const { owned, total: totalBudget, cost: effCost } = chipBudget(ctx);
  const allBuyable = squad.filter((p) => buyable(ctx, p)).concat(candidates);
  const byPos = { GKP: [], DEF: [], MID: [], FWD: [] };
  allBuyable.forEach((p) => byPos[p.pos].push(p));
  if (byPos.GKP.length < 2 || byPos.DEF.length < 5 || byPos.MID.length < 5 || byPos.FWD.length < 3) return null;

  const wcPairPool = efficientPoolBy(allBuyable, ctx.cfg.chips.poolDepth, (p) => p.xHorizon, effCost);
  squad.filter((p) => buyable(ctx, p)).forEach((p) => {
    if (!wcPairPool[p.pos].includes(p)) wcPairPool[p.pos].push(p);
  });

  const scoreSquad = (sq) => {
    let own = 0;
    for (let i = 0; i < 15; i++) if (owned.has(sq[i].id)) own++;
    return fastSquadValue(ctx, sq) + 1e-7 * own;
  };

  function climbSquad(seed) {
    const cur = seed.slice();
    let curCost = sum(cur.map(effCost));
    if (curCost > totalBudget) return null;
    const inSq = new Set(cur.map((p) => p.id));
    const clubs = clubCounts(cur);
    let curScore = scoreSquad(cur), improved = true, steps = 0;
    while (improved && steps < 50) {
      improved = false; steps++;
      let b1 = null;
      for (let i = 0; i < 15; i++) {
        const out = cur[i];
        for (const inn of byPos[out.pos]) {
          if (inSq.has(inn.id)) continue;
          const nc = curCost - effCost(out) + effCost(inn);
          if (nc > totalBudget || (inn.team !== out.team && (clubs[inn.team] || 0) >= ctx.teamLimit)) continue;
          const cand = cur.slice(); cand[i] = inn;
          const sc = scoreSquad(cand);
          if (sc > curScore + 1e-6 && (!b1 || sc > b1.sc)) b1 = { i, out, inn, nc, sc };
        }
      }
      if (b1) {
        inSq.delete(b1.out.id); inSq.add(b1.inn.id);
        clubs[b1.out.team]--; clubs[b1.inn.team] = (clubs[b1.inn.team] || 0) + 1;
        cur[b1.i] = b1.inn; curCost = b1.nc; curScore = b1.sc; improved = true;
        continue;
      }
      let b2 = null;
      for (let i = 0; i < 15; i++) for (let j = i + 1; j < 15; j++) {
        const o1 = cur[i], o2 = cur[j];
        for (const i1 of wcPairPool[o1.pos]) {
          if (inSq.has(i1.id)) continue;
          for (const i2 of wcPairPool[o2.pos]) {
            if (i1.id === i2.id || inSq.has(i2.id)) continue;
            const nc = curCost - effCost(o1) - effCost(o2) + effCost(i1) + effCost(i2);
            if (nc > totalBudget) continue;
            clubs[o1.team]--; clubs[o2.team]--;
            const ok = (clubs[i1.team] || 0) + 1 <= ctx.teamLimit && (clubs[i2.team] || 0) + (i1.team === i2.team ? 2 : 1) <= ctx.teamLimit;
            clubs[o1.team]++; clubs[o2.team]++;
            if (!ok) continue;
            const cand = cur.slice(); cand[i] = i1; cand[j] = i2;
            const sc = scoreSquad(cand);
            if (sc > curScore + 1e-6 && (!b2 || sc > b2.sc)) b2 = { i, j, o1, o2, i1, i2, nc, sc };
          }
        }
      }
      if (b2) {
        inSq.delete(b2.o1.id); inSq.delete(b2.o2.id); inSq.add(b2.i1.id); inSq.add(b2.i2.id);
        clubs[b2.o1.team]--; clubs[b2.o2.team]--;
        clubs[b2.i1.team] = (clubs[b2.i1.team] || 0) + 1;
        clubs[b2.i2.team] = (clubs[b2.i2.team] || 0) + 1;
        cur[b2.i] = b2.i1; cur[b2.j] = b2.i2; curCost = b2.nc; curScore = b2.sc; improved = true;
      }
    }
    return { squad: cur, cost: curCost, score: curScore };
  }

  const NEED = { GKP: 2, DEF: 5, MID: 5, FWD: 3 };
  const seed1 = [], used1 = new Set(), clubs1 = {};
  for (const pos of ['GKP', 'DEF', 'MID', 'FWD']) {
    for (const p of byPos[pos].slice().sort((a, b) => effCost(a) - effCost(b) || b.xHorizon - a.xHorizon)) {
      if (seed1.filter((x) => x.pos === pos).length >= NEED[pos]) break;
      if (used1.has(p.id) || (clubs1[p.team] || 0) >= ctx.teamLimit) continue;
      seed1.push(p); used1.add(p.id); clubs1[p.team] = (clubs1[p.team] || 0) + 1;
    }
  }
  let best = seed1.length === 15 ? climbSquad(seed1) : null;

  // Seed 2: repair current squad by replacing non-buyable players, then climb from there.
  const seed2 = squad.filter((p) => buyable(ctx, p));
  const used2 = new Set(seed2.map((p) => p.id));
  const clubs2 = clubCounts(seed2);
  for (const pos of ['GKP', 'DEF', 'MID', 'FWD']) {
    for (const p of byPos[pos].slice().sort((a, b) => effCost(a) - effCost(b) || b.xHorizon - a.xHorizon)) {
      if (seed2.filter((x) => x.pos === pos).length >= NEED[pos]) break;
      if (used2.has(p.id) || (clubs2[p.team] || 0) >= ctx.teamLimit) continue;
      seed2.push(p); used2.add(p.id); clubs2[p.team] = (clubs2[p.team] || 0) + 1;
    }
  }
  if (seed2.length === 15) {
    const r2 = climbSquad(seed2);
    if (r2 && (!best || r2.score > best.score)) best = r2;
  }
  if (!best) return null;

  const wcSquad = best.squad;
  const team = bestEleven(wcSquad, 0);
  const order = team.xi.slice().sort(captainCompare);
  const gkSub = team.bench.find((p) => p.pos === 'GKP');
  const bench = [gkSub, ...team.bench.filter((p) => p !== gkSub)].filter(Boolean);
  const horizonVal = squadValue(ctx, wcSquad);
  const left = totalBudget - best.cost;
  const wcIds = new Set(wcSquad.map((p) => p.id));
  const byWeek = ctx.weeks.map((w, i) => ({ gw: w.gw, weight: w.weight, val: weekSquadValue(ctx, wcSquad, i) }));

  return {
    squad: wcSquad, team, bench, captain: order[0], vice: order[1], captainOptions: order.slice(0, 4),
    horizonVal, left, byWeek,
    kept: wcSquad.filter((p) => owned.has(p.id)),
    ins: wcSquad.filter((p) => !owned.has(p.id)),
    outs: squad.filter((p) => !wcIds.has(p.id)),
  };
}

function evaluateTripleCaptain(ctx, normalSquad, candidates, foundSingles, status) {
  const cfg = ctx.cfg;
  const team = bestEleven(normalSquad, 0);
  const order = team.xi.slice().sort(captainCompare);
  const captain = order[0], vice = order[1];
  const bar = status.dgwExpected ? cfg.chips.tripleCaptainDgwMinPoints : cfg.chips.tripleCaptainMinPoints;
  const freeBuy = (foundSingles || []).filter((m) => m.moves[0].inn.xNext >= captain.xNext + 0.4 && m.playerGain >= cfg.transfers.minPlayerGain)
    .filter((m) => ctx.freeTransfers >= 1)
    .sort((a, b) => b.moves[0].inn.xNext - a.moves[0].inn.xNext)[0];
  const transferTarget = freeBuy ? freeBuy.moves[0] : null;

  // Use the same captain as the planner for a given future squad.
  let bestFuture = null;
  for (let i=1;i<ctx.weeks.length && ctx.weeks[i].gw<=status.stopEvent;i++) {
    const p=bestEleven(normalSquad,i).captain;
    if (!bestFuture || p.x[i]>bestFuture.points) bestFuture={
      player:p, points:p.x[i], gw:ctx.weeks[i].gw,
      opp:p.fixtures[i].list.map(x=>x.opp+(x.home?' (H)':' (A)')).join(', ') || 'Blank',
    };
  }
  const clearsBar = captain.xNext >= bar;
  const margin = cfg.chips.timingMargin || 0;
  const heldBackBy = (clearsBar && bestFuture && bestFuture.points >= captain.xNext + margin) ? bestFuture : null;

  return {
    captain, vice, options: order.slice(0, 4),
    gain: captain.xNext, tripled: captain.xNext * 3, bar, clearsBar, bestFuture, heldBackBy,
    dgwExpected: status.dgwExpected, hasScheduledDgw: status.hasScheduledDgw, isDgwThisWeek: status.isDgwThisWeek,
    qualifies: status.available && clearsBar && !heldBackBy,
    transferTarget,
  };
}

function evaluateBenchBoost(ctx, squad, normalSquad, pool, normalGw0All15, status) {
  const cfg = ctx.cfg;
  const team = bestEleven(normalSquad, 0);
  const gkSub = team.bench.find((p) => p.pos === 'GKP');
  const bench = [gkSub, ...team.bench.filter((p) => p !== gkSub)].filter(Boolean);
  const gain = sum(bench.map((p) => p.xNext));
  const total15 = normalGw0All15;
  const allFit = bench.length === 4 && bench.every((p) => p.avail >= 0.75);

  let bestMove = null;
  if (ctx.freeTransfers >= 1) {
    squad.forEach((out) => pool[out.pos].forEach((inn) => {
      const left = ctx.bank + ctx.prices[out.id].sell - inn.cost;
      if (left < 0) return;
      const newSq = squad.map((p) => (p === out ? inn : p));
      if (!Object.values(clubCounts(newSq)).every((n) => n <= ctx.teamLimit)) return;
      const newTeam = bestEleven(newSq, 0);
      const newAll15 = sum(newSq.map((p) => p.xNext)) + newTeam.captain.xNext - ctx.pendingHit;
      const gain15 = newAll15 - normalGw0All15;
      if (gain15 >= 1.0 && (!bestMove || gain15 > bestMove.gain15)) {
        bestMove = { out, inn, gain15, newBenchGain: sum(newTeam.bench.map((p) => p.xNext)), newTotal15: newAll15, left };
      }
    }));
  }

  return {
    bench, gain, total15, allFit,
    bar: cfg.chips.benchBoostMinPoints,
    qualifies: status.available && allFit && gain >= cfg.chips.benchBoostMinPoints,
    bestMove,
  };
}

function applyPlanMoves(squad, plan) {
  if (!plan) return squad;
  const map = new Map(plan.moves.map((m) => [m.out.id, m.inn]));
  return squad.map((p) => map.get(p.id) || p);
}

// Project future chip squads from that week's roster and selling prices.
// Re-use fixture projections so the optimizer and browser see identical xPts.
function futureBuilder(ctx, fh, wc) {
  const shifted = new Map();
  return (chip,i,state) => {
    if (i===0) return (chip==='freehit'?fh:wc)?.squad;
    const weeks=ctx.weeks.slice(i).map((w,j)=>({ ...w, weight:ctx.cfg.horizonWeights[j] }));
    if (!shifted.has(i)) {
      const players=new Map();
      for (const p of ctx.projections.values()) {
        const planning=p.planning.slice(i), x=p.x.slice(i);
        players.set(p.id,{...p, planning, fixtures:planning.slice(0,weeks.length),
          x, cap:p.cap.slice(i), xNext:x[0], rates:planning[0].rates, avail:planning[0].avail,
          xHorizon:sum(x.map((v,j)=>v*weeks[j].weight))});
      }
      shifted.set(i,players);
    }
    const projections=shifted.get(i);
    const prices=Object.fromEntries(state.ids.map(id=>[id,{sell:state.sell[id]}]));
    const future={...ctx, projections, weeks, bank:state.bank, prices, squadIds:state.ids};
    const squad=state.ids.map(id=>projections.get(id));
    const candidates=[...projections.values()].filter(p=>!prices[p.id] && !ctx.health.issues[p.id] && buyable(future,p));
    const build=chip==='freehit'?buildFreeHitSquad:buildWildcardSquad;
    return build(future,squad,candidates)?.squad;
  };
}

function analyseChips(ctx, squad, candidates, pool, found, viewsAll) {
  const cfg = ctx.cfg, status = ctx.chipStatus;
  const activePlan = viewsAll.pick === 'two' ? viewsAll.two : viewsAll.pick === 'one' ? viewsAll.one : null;
  const normalSquad = applyPlanMoves(squad, activePlan);
  const normalHit = (activePlan ? activePlan.hit : 0) + ctx.pendingHit;

  const normTeam0 = bestEleven(normalSquad, 0);
  const normalGw0 = normTeam0.total + normTeam0.captain.xNext - normalHit;
  const normalGw0All15 = sum(normalSquad.map((p) => p.x[0])) + normTeam0.captain.xNext - normalHit;
  const normalVal5 = squadValue(ctx, normalSquad) - normalHit;
  const normalByWeek = ctx.weeks.map((w, i) => ({ gw: w.gw, weight: w.weight, val: weekSquadValue(ctx, normalSquad, i) }));

  const tc = evaluateTripleCaptain(ctx, normalSquad, candidates, found.singles, status['3xc']);
  const bb = evaluateBenchBoost(ctx, squad, normalSquad, pool, normalGw0All15, status.bboost);
  const fh = status.freehit.available ? buildFreeHitSquad(ctx, squad, candidates) : null;
  const wc = status.wildcard.available ? buildWildcardSquad(ctx, squad, candidates) : null;

  const fhGain = fh ? fh.gw0Total - normalGw0 : 0;
  const wcGain = wc ? wc.horizonVal - normalVal5 : 0;
  let futureGap = 0, futureWeights = 0;
  if (wc && ctx.weeks.length > 1) {
    for (let i = 1; i < ctx.weeks.length; i++) {
      futureGap += ctx.weeks[i].weight * (wc.byWeek[i].val - normalByWeek[i].val);
      futureWeights += ctx.weeks[i].weight;
    }
  }
  const wcFuturePerGw = futureWeights > 0 ? futureGap / futureWeights : 0;
  const fullW = sum(cfg.horizonWeights), curW = sum(ctx.weeks.map((w) => w.weight));
  const wcBar = cfg.chips.wildcardMinGain * (fullW > 0 ? curW / fullW : 1);

  const wcQualifies = !!wc && status.wildcard.available && wcGain >= wcBar && (ctx.weeks.length === 1 || wcFuturePerGw >= cfg.chips.wildcardMinFuturePerGw);
  const fhFutureRough = wcFuturePerGw >= cfg.chips.wildcardMinFuturePerGw;
  const fhQualifies = !!fh && status.freehit.available && fhGain >= cfg.chips.freeHitMinGain && !wcQualifies && (!status.wildcard.available || !fhFutureRough);
  const tcQualifies = tc.qualifies;
  const bbQualifies = bb.qualifies;

  const qualifying = [];
  if (wcQualifies) qualifying.push('wildcard');
  if (fhQualifies) qualifying.push('freehit');
  if (tcQualifies) qualifying.push('3xc');
  if (bbQualifies) qualifying.push('bboost');

  const timing = compareChipDates(ctx,activePlan,qualifying,bestEleven,futureBuilder(ctx,fh,wc));
  const first = timing.selected.plan[0].chip;
  const recommended = first==='none' ? null : first;
  const schedule = timing.selected.plan.flatMap((w,i)=>w.chip==='none' ? [] :
    [CHIP_NAMES[w.chip] + ' in GW' + ctx.weeks[i].gw + (w.chip==='3xc'?' on '+timing.selected.captains[i]:'')]);
  const headline = recommended ? 'Play ' + CHIP_NAMES[recommended] + (first==='3xc'?' on '+tc.captain.name:'')
    : timing.rows.length ? 'Hold your chips this week' : 'No chips left in this set';
  let verdict = schedule.length ? schedule.join(' · ') + ' · ' + signed(timing.gain) +
    ' projected points over ' + ctx.weeks.length + ' gameweek' + (ctx.weeks.length===1?'':'s') + ' against the same plan without chips.'
    : timing.rows.length ? 'No available chip improves the plan enough to use this week.' : 'All chips in this window have been used.';
  if (timing.rows.length===1 && timing.rows[0].expires && timing.rows[0].scores[0]) {
    const row=timing.rows[0];
    const later=row.scores.slice(1).filter(Boolean).sort((a,b)=>b.gain-a.gain)[0];
    if (later) verdict+= ' GW' + ctx.next.id + ' projects ' + r1(Math.abs(row.scores[0].gain-later.gain)) +
      (row.scores[0].gain>=later.gain ? ' more' : ' fewer') + ' points than GW' + later.gw + '.';
  }
  if (first==='freehit' && activePlan && timing.selected.plan[1]?.groups.length && timing.selected.plan[1].chip!=='wildcard')
    verdict += ' In GW' + ctx.weeks[1].gw + ', ' + activePlan.moves.map(m=>m.out.name+' → '+m.inn.name).join(' and ') + '.';
  if (first==='freehit' || first==='wildcard') verdict += ' Captain ' + timing.selected.captains[0] + ' in GW' + ctx.next.id + '.';
  return {
    status, normalSquad, normalHit, normalGw0, normalVal5, normalByWeek,
    tc, bb,
    fh: fh ? Object.assign(fh, { gain: fhGain }) : null,
    wc: wc ? Object.assign(wc, { gain: wcGain, futurePerGw: wcFuturePerGw, bar: wcBar }) : null,
    fhGain, wcGain, wcFuturePerGw, wcBar,
    recommended, qualifying, timing, headline, verdict,
  };
}

// ----------------------------- ANALYSE ---------------------------------------
const VIEW_KEYS = ['ALL', 'GKP', 'DEF', 'MID', 'FWD'];
const VIEW_NAMES = { ALL: 'Best overall', GKP: 'Goalkeeper', DEF: 'Defender', MID: 'Midfielder', FWD: 'Forward' };
function analyse(ctx) {
  const cfg = ctx.cfg, t = cfg.transfers;
  const projected = [...ctx.elements.values()].filter(e => POS[e.element_type] && ctx.teams.has(e.team)).map(e => project(ctx, e));
  // Isolate bookmaker impact using the same histories, flags and prices.
  if (ctx.oddsCount || ctx.scorerCount) {
    const control = {...ctx, odds:{goals:{},scorers:{}}};
    for (const p of projected) {
      const affected = (ctx.cfg.odds.matchOddsWeight && p.fixtures[0].list.some(f=>f.look.odds)) ||
        (ctx.cfg.odds.goalscorerWeight && p.scorerOdds);
      if (affected && ctx.data.histories[p.id]) p.noOdds = project(control,ctx.elements.get(p.id)).xNext;
    }
  }
  const byId = new Map(projected.map(p => [p.id, p]));
  ctx.projections = byId;
  const squad = ctx.squadIds.map(id => byId.get(id));
  const candidates = Object.keys(ctx.data.histories).map(Number)
    .filter((id) => !ctx.squadIds.includes(id) && ctx.elements.has(id))
    .map(id => byId.get(id))
    .filter(p => p && !ctx.health.issues[p.id] && buyable(ctx, p));
  const pool = efficientPool(candidates, t.poolDepth);

  const team = bestEleven(squad, 0);
  const order = team.xi.slice().sort(captainCompare);
  const keeperSub = team.bench.find((p) => p.pos === 'GKP');
  const bench = [keeperSub, ...team.bench.filter((p) => p !== keeperSub)].filter(Boolean);

  const found = findTransfers(ctx, squad, pool);
  const describe = (plan) => plan && {
    moves: plan.moves.map((m) => ({ out: m.out, inn: m.inn, sell: ctx.prices[m.out.id].sell, why: explainMove(ctx, m, plan.newSquad) })),
    timing: plan.timing, gain: plan.gain, playerGain: plan.playerGain, moneyGain: plan.moneyGain, freed: plan.freed,
    hit: plan.timing.hit, net: plan.gain - plan.timing.hit, left: plan.left,
  };
  // Decide what to recommend from a best single and a best pair: nothing, one move, or two.
  // A move must also clear minPlayerGain on its own, so freeing cash alone can never trigger a recommendation.
  const atCap = ctx.freeTransfers >= ctx.cap;
  const decide = (one, two) => {
    let pick = 'roll', verdict;
    const oneOk = one && !one.timing.wait && one.playerGain > 0 && one.playerGain >= t.minPlayerGain;
    const twoOk = two && !two.timing.wait && two.playerGain > 0 && two.playerGain >= t.minPlayerGain;
    if (oneOk && (one.net >= t.minGain || (atCap && one.gain > 0))) pick = 'one';
    if (twoOk && two.net >= t.minGain && two.net >= (pick === 'one' ? one.net : 0) + t.minGain) pick = 'two';
    if (pick === 'roll') {
      verdict = one?.timing.wait && one.net >= t.minGain ? 'Keep the transfer. Buying now offers too little advantage over waiting.' :
        'No move clears the bar of +' + t.minGain + ' points, so the model would save the transfer' +
        (ctx.freeTransfers < ctx.cap ? ' and carry ' + Math.min(ctx.cap, ctx.freeTransfers + 1) + ' into the following week.' : '.');
    } else if (pick === 'one') {
      verdict = 'Make the single transfer.' + (one.hit ? ' It costs a ' + one.hit + '-point hit, already taken off the net gain.' : '') +
        (atCap && one.net < t.minGain ? ' The gain is small, but you are at the cap of ' + ctx.cap + ' free transfers, so saving one would waste it.' : '') +
        (two && ctx.freeTransfers >= 2 ? ' The second transfer adds less than +' + t.minGain + ' on top, so the model would keep it.' : '');
    } else {
      verdict = 'Make both transfers.' + (two.hit ? ' That includes a ' + two.hit + '-point hit, already taken off the net gain.' : '');
    }
    return { pick, verdict };
  };

  // One view for "best overall" and one per position you might want to buy.
  const views = {};
  VIEW_KEYS.forEach((key) => {
    const singles = key === 'ALL' ? found.singles : found.singles.filter((plan) => plan.moves[0].inn.pos === key);
    const one = describe(singles[0]);
    const two = describe(found.bestPairs[key]);
    views[key] = Object.assign({ one, two, alternatives: singles.slice(0, t.alternativesShown).map(describe) }, decide(one, two));
  });
  const { one, two, pick, verdict } = views.ALL;
  const chips = analyseChips(ctx, squad, candidates, pool, found, views.ALL);

  // Shortlist for the fixture grid: every player the transfer views suggested, best projection first.
  const seen = new Set();
  const shortlist = [];
  VIEW_KEYS.forEach((key) => {
    const v = views[key];
    [v.one, v.two, ...v.alternatives].filter(Boolean).forEach((plan) => plan.moves.forEach((mv) => {
      if (!seen.has(mv.inn.id)) { seen.add(mv.inn.id); shortlist.push(mv.inn); }
    }));
  });
  shortlist.sort((a, b) => b.xHorizon - a.xHorizon);

  return {
    ctx, squad, team, bench, captain: order[0], vice: order[1], captainOptions: order.slice(0, 4), one, two, pick, verdict, views, chips,
    projected, candidates, shortlist: shortlist.slice(0, 10), poolSize: candidates.length, generated: new Date(),
  };
}

// ----------------------------- HTML ------------------------------------------
// The page has four tabs including Planner: This week (captain, transfers, team on a pitch),
// Fixtures & targets (heat map plus a transfer comparison you can play with),
// and How it works (every input, the track record and the odds status).
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const jsonForScript = (v) => JSON.stringify(v).replace(/</g, '\\u003c');   // safe inside a <script> tag

// Fixture colours from the team's expected goals for minus against: blue = kinder, orange = harder.
function heat(look) {
  const edge = look.goalsFor - look.goalsAgainst;
  if (edge >= 0.8) return { bg: '#1D4E89', fg: '#FFFFFF' };
  if (edge >= 0.3) return { bg: '#9CC3E6', fg: '#0F2A4A' };
  if (edge > -0.3) return { bg: '#E6E1D4', fg: '#0B1F4D' };
  if (edge > -0.8) return { bg: '#F2B27A', fg: '#3A1A00' };
  return { bg: '#A84A0C', fg: '#FFFFFF' };
}
function fixtureTitle(gw, x) {
  let t = 'GW' + gw + ': expected goals ' + r1(x.look.goalsFor) + ' for, ' + r1(x.look.goalsAgainst) + ' against. Clean sheet chance ' + pct(Math.exp(-x.look.goalsAgainst)) + '.';
  if (x.look.odds) t += ' Bookmakers ' + r1(x.look.odds.for) + '–' + r1(x.look.odds.against) + ', model ' + r1(x.look.modelFor) + '–' + r1(x.look.modelAgainst) + '; shown blended.';
  return t;
}
// One player's fixtures as plain data, colours worked out here (used by the grid and the comparison).
function fixtureWeeks(p) {
  return p.fixtures.map((f) => ({
    gw: f.gw,
    list: f.list.map((x) => Object.assign({ t: x.opp + ' ' + (x.home ? 'H' : 'A'), g: r1(x.look.goalsFor) + '–' + r1(x.look.goalsAgainst), odds: !!x.look.odds, title: fixtureTitle(f.gw, x) }, heat(x.look))),
  }));
}
function gridCells(p) {
  return fixtureWeeks(p).map((w) => {
    if (!w.list.length) return '<td class="cell blank">Blank</td>';
    const c = w.list[0];
    return '<td class="cell' + (c.odds ? ' odds' : '') + '" style="background:' + c.bg + ';color:' + c.fg + '" title="' + esc(w.list.map((x) => x.title).join(' ')) + '">' +
      w.list.map((x) => '<b>' + esc(x.t) + '</b><span>' + x.g + '</span>').join('') + '</td>';
  }).join('');
}

// ---- details tab: the full inputs table (unchanged content from earlier versions) ----
function fixtureChips(p) {
  return fixtureWeeks(p).map((w) => !w.list.length ? '<span class="fx" style="background:#E6E1D4">blank</span>'
    : w.list.map((x) => '<span class="fx' + (x.odds ? ' odds' : '') + '" style="background:' + x.bg + ';color:' + x.fg + '" title="' + esc(x.title) + '">' + esc(x.t) + ' <b>' + x.g + '</b></span>').join('')).join(' ');
}
function inputCells(m, p) {
  const r = p.rates, flag = p.avail < 1 ? ' class="num warn"' : ' class="num"';
  const defence = p.pos === 'GKP' ? r1(r.saves90) + ' saves' : pct(r.dcRate);
  return '<td class="num">' + pct(r.p60) + ' <small>(' + r.matches + ')</small></td>' +
    '<td class="num">' + r2(r.xg90) + '</td><td class="num">' + r2(r.xa90) + '</td>' +
    '<td class="num">' + defence + '</td><td class="num">' + r2(p.nextParts.bonus || 0) + '</td>' +
    '<td' + flag + '>' + pct(p.avail) + '</td>' +
    '<td class="fxs">' + fixtureChips(p) + '</td>' +
    '<td class="num strong">' + r1(p.xNext) + '</td><td class="num strong">' + r1(p.xHorizon) + '</td>';
}
const INPUT_HEAD = '<th class="num" title="Chance he plays 60+ minutes, from recent matches (matches played this season in brackets)">Plays 60+</th>' +
  '<th class="num" title="Expected goals per 90 minutes">xG/90</th>' +
  '<th class="num" title="Expected assists per 90 minutes">xA/90</th>' +
  '<th class="num" title="Outfield: how often he earns defensive contribution points in a full game. Keeper: saves per 90.">DC / saves</th>' +
  '<th class="num" title="Expected bonus for the next gameweek, including minutes and fixture quality">GW bonus</th>' +
  '<th class="num" title="Chance of playing next gameweek, from the FPL injury flag">Avail</th>' +
  '<th>Fixtures (team goals for–against)</th>' +
  '<th class="num">Next GW</th><th class="num">Weighted</th>';
const PART_NAMES = { appearance: 'Mins', goals: 'Goals', assists: 'Assists', cleanSheet: 'CS', conceded: 'Conceded', saves: 'Saves', defensive: 'DC', bonus: 'Bonus', cards: 'Cards' };
function breakdown(p) {
  const parts = Object.entries(p.nextParts).filter(([, v]) => Math.abs(v) >= 0.05)
    .map(([k, v]) => PART_NAMES[k] + ' ' + (v < 0 ? '−' : '') + r1(Math.abs(v))).join(' · ') || '—';
  return p.scorerOdds ? '<span class="oddsnote">Odds: scores ' + pct(1 - Math.exp(-p.scorerOdds.goals)) + ' if he plays</span><br>' + parts : parts;
}
function trackRecord(ctx) {
  const t = ctx.track;
  if (!t) return 'Not enough finished gameweeks yet to check the model against real results.';
  return '<b>Historical replay · GW' + t.weeks[0] + '–' + t.weeks.at(-1) + '</b> · ' + t.n +
    ' regular-starter results. Mean absolute error was <b>' + r2(t.mae) + '</b> against ' + r2(t.formMae) +
    ' for recent form. The weekly top 20 averaged <b>' + r2(t.topAverage) + '</b> points against ' +
    r2(t.average) + ' for all regulars. Correlation was ' + r2(t.correlation) +
    '. The model estimated 10+ points in ' + r1(100*t.ten.predicted) + '% of cases (actual ' +
    r1(100*t.ten.observed) + '%) and 15+ in ' + r1(100*t.fifteen.predicted) + '% (actual ' +
    r1(100*t.fifteen.observed) + '%). These rare outcomes have small samples. Each week uses earlier results only. Historical injury news and bookmaker prices are unavailable.';
}

// ---- this week tab ----
function nextOpp(p) {
  return (p.fixtures[0] && p.fixtures[0].list.map((x) => x.opp + ' (' + (x.home ? 'H' : 'A') + ')').join(', ')) || 'Blank';
}
function pitchCard(m, p) {
  const badge = p === m.captain ? '<span class="badge">C</span>' : p === m.vice ? '<span class="badge">V</span>' : '';
  const flag = p.avail < 1 ? '<span class="doubt">' + pct(p.avail) + ' fit</span>' : '';
  return '<div class="card">' + badge + '<span class="pn">' + esc(p.name) + '</span><span class="po">' + esc(nextOpp(p)) + '</span><span class="px">' + r1(p.xNext) + '</span>' + flag + '</div>';
}
function armband(m) {
  const options = m.captainOptions.map(p=>({...p, stats:p.planning[0].stats, nextOpp:nextOpp(p),
    gaShare:p.xNext>0 ? clamp(((p.nextParts.goals||0)+(p.nextParts.assists||0))/p.xNext,0,1) : 0,
    nextFx:p.fixtures[0].list.length===1 ? {goals:r1(p.fixtures[0].list[0].look.goalsFor)+'–'+r1(p.fixtures[0].list[0].look.goalsAgainst)} : null,
    scorerPct:p.scorerOdds ? pct(1-Math.exp(-p.scorerOdds.goals)) : null}));
  return '<div class="armband" id="armband-box">' +
    decisions.captainPanel(options,'none',m.ctx.cfg.captain,esc) + '</div>';
}
function moveTiming(plan, ctx) {
  const t=plan.timing;
  if (!t.canWait) return '';
  const detail=t.wait ? 'Waiting preserves flexibility.' : 'Buying now meets the timing threshold.';
  return '<div class="move-timing"><div><small>GW' + ctx.next.id + ' XI + captain</small><b>' + signed(t.xiGain) +
    '</b></div><div><small>Now vs next week</small><b>' + signed(t.edge) + '</b></div>' +
    '<p>' + detail + ' Hits cost ' + t.hit + ' now or ' + t.laterHit + ' next week. Threshold ' +
    t.hurdle.toFixed(2) + ' pts.</p></div>';
}

function moveBlock(mv) {
  return '<div class="move"><div class="side"><span class="lab out">Out</span><span class="nm">' + esc(mv.out.name) + '</span><span class="sub">' + mv.out.club + ' ' + mv.out.pos + ' · sells ' + money(mv.sell) + '</span></div>' +
    '<div class="side"><span class="lab in">In</span><span class="nm">' + esc(mv.inn.name) + '</span><span class="sub">' + mv.inn.club + ' ' + mv.inn.pos + ' · ' + money(mv.inn.cost) + '</span></div></div>' +
    '<details><summary>Why, and the inputs</summary><p>' + esc(mv.why) + '</p><div class="scroll"><table class="mini"><tr><th>Player</th>' + INPUT_HEAD + '</tr>' +
    '<tr><td>' + esc(mv.out.name) + '</td>' + inputCells(null, mv.out) + '</tr><tr><td>' + esc(mv.inn.name) + '</td>' + inputCells(null, mv.inn) + '</tr></table></div></details>';
}
function lockButton(moves) {
  const pairs = JSON.stringify(moves.map((mv) => [mv.out.id, mv.inn.id]));
  const label = moves.length > 1 ? 'Lock in these transfers' : 'Lock in this transfer';
  return '<button type="button" class="btn dark lock-btn" data-lock="' + esc(pairs) + '" data-label="' + label + '">' + label + '</button>';
}
function transferView(m, key) {
  const v = m.views[key], pos = VIEW_NAMES[key].toLowerCase();
  const plan = v.pick === 'two' ? v.two : v.pick === 'one' ? v.one : null;
  let html = ['freehit','wildcard'].includes(m.chips.recommended) ?
    '<p class="small"><b>Without a chip</b> · Use this advice only if you skip the suggested chip this week.</p>' : '';
  if (plan) {
    html += '<div class="planhead"><p class="kicker">' + (key === 'ALL' ? (plan.moves.length > 1 ? 'Transfers of the week' : 'Transfer of the week') : 'Best way to buy a ' + pos) + '</p><p class="gain">' + signed(plan.net) + ' pts</p></div>';
    html += plan.moves.map(moveBlock).join('') + moveTiming(plan,m.ctx);
    const split = 'Players ' + signed(plan.playerGain) + ', money freed ' + signed(plan.moneyGain) + (plan.freed > 0 ? ' (+£' + r1(plan.freed) + 'm extra)' : '') + '. ';
    html += '<p class="small">' + split + (plan.hit ? 'Includes a ' + plan.hit + '-point hit. ' : 'No hit. ') + 'Leaves ' + money(plan.left) + ' in the bank. Gain over the next ' + m.ctx.weeks.length + ' gameweeks, bench counted at ' + m.ctx.cfg.bench.outfieldWeight + '.</p>';
    html += lockButton(plan.moves);
  } else {
    html += '<div class="planhead"><p class="kicker">' + (key === 'ALL' ? 'Transfer advice' : 'Buying a ' + pos) + '</p><p class="gain">Save it</p></div><p>' + esc(v.verdict) + '</p>';
    if (v.one) {
      const split = 'players ' + signed(v.one.playerGain) + ', money freed ' + signed(v.one.moneyGain);
      html += '<p class="small">Best single move if you want one anyway (' + signed(v.one.net) + ' net · ' + split + ' · hit ' + v.one.hit + '):</p>' + v.one.moves.map(moveBlock).join('') + moveTiming(v.one,m.ctx) + lockButton(v.one.moves);
    }
  }
  if (key !== 'ALL' && m.views.ALL.one && v.one) html += '<p class="small">For comparison, the best single move in any position gains ' + signed(m.views.ALL.one.net) + '.</p>';
  const alts = v.alternatives.slice(plan && plan.moves.length === 1 ? 1 : 0, 6);
  if (alts.length) {
    html += '<p class="kicker" style="margin-top:14px">' + (key === 'ALL' ? 'Other single moves' : 'Other ' + pos + ' buys') + '</p><ul class="alts">' +
      alts.map((a) => {
        const timing = a.timing.canWait ? '<small class="move-edge">' +
          (a.timing.wait ? 'Wait · ' : '') + signed(a.timing.edge) + ' now vs next week</small>' : '';
        const detail = a.moneyGain > 0 ? ' <small>incl. ' + r1(a.moneyGain) + ' cash</small>' : '';
        return '<li><span>' + esc(a.moves[0].out.name) + ' → <b>' + esc(a.moves[0].inn.name) + '</b> <small>' +
          a.moves[0].inn.club + ' · ' + money(a.moves[0].inn.cost) + '</small>' + timing +
          '</span><span class="' + (a.net >= 0 ? 'pos' : 'neg') + '">' + signed(a.net) + detail + '</span></li>';
      }).join('') + '</ul>';
  }
  return '<div class="view view-' + key + '">' + html + '</div>';
}

function chipListNames(list, limit) {
  if (!list || !list.length) return 'None';
  const shown = list.slice(0, limit).map((p) => esc(p.name) + ' <small>(' + p.club + ')</small>');
  if (list.length > limit) shown.push('+' + (list.length - limit) + ' more');
  return shown.join(', ');
}

function tripleCaptainPane(m) {
  const c = m.chips, tc = c.tc, cap = tc.captain;
  const f = cap.fixtures[0] && cap.fixtures[0].list[0];
  const barNote = tc.dgwExpected
    ? (tc.hasScheduledDgw ? 'DGW scheduled before expiry' : 'holding out for expected Set 2 DGWs')
    : 'no DGW expected before expiry';
  const runners = tc.options.slice(1, 4).map((p) => '<li><span><b>' + esc(p.name) + '</b> <small>' + p.club + ' · ' + esc(nextOpp(p)) + '</small></span><span>' + r1(p.xNext) + ' <small>(' + r1(p.xNext * 3) + ' ×3)</small></span></li>').join('');
  const ftNote = tc.transferTarget
    ? '<p class="small"><b>1-FT option outside squad:</b> bringing in <b>' + esc(tc.transferTarget.inn.name) + '</b> (' + tc.transferTarget.inn.club + ') projects ' + r1(tc.transferTarget.inn.xNext) + ' pts (' + r1(tc.transferTarget.inn.xNext * 3) + ' tripled).</p>'
    : '';
  let futureNote = '';
  if (tc.heldBackBy) {
    futureNote = '<p class="small"><b>Held for better horizon option:</b> ' + esc(cap.name) + ' clears the ' + r1(tc.bar) + '-pt bar, but <b>' + esc(tc.heldBackBy.player.name) + '</b> (' + tc.heldBackBy.player.club + ') projects <b>' + r1(tc.heldBackBy.points) + '</b> pts in <b>GW' + tc.heldBackBy.gw + '</b> (' + esc(tc.heldBackBy.opp) + ').</p>';
  } else if (tc.bestFuture && tc.bestFuture.points > tc.gain + 0.3) {
    futureNote = '<p class="small"><b>Best upcoming spot in horizon before expiry:</b> <b>' + esc(tc.bestFuture.player.name) + '</b> (' + tc.bestFuture.player.club + ') in <b>GW' + tc.bestFuture.gw + '</b> (' + esc(tc.bestFuture.opp) + ' · ' + r1(tc.bestFuture.points) + ' pts).</p>';
  }
  return '<div class="chip-pane" data-pane="3xc" style="display:none">' +
    '<div class="planhead"><p class="kicker">Triple Captain target</p><p class="gain">' + r1(tc.tripled) + ' pts (3×)</p></div>' +
    '<p><b>' + esc(cap.name) + '</b> (' + cap.club + ' · ' + (f ? esc(nextOpp(cap)) : 'No fixture') + ') projects <b>' + r1(tc.gain) + '</b> pts — Triple Captain adds <b>+' + r1(tc.gain) + '</b> extra points over regular 2× captaincy. Bar: ' + r1(tc.bar) + ' pts (' + barNote + ').</p>' +
    futureNote + ftNote +
    (runners ? '<p class="kicker" style="margin-top:8px">Other Triple Captain candidates</p><ul class="alts">' + runners + '</ul>' : '') +
    '<p class="small" style="margin-top:8px;color:#4A5878">The team sheet and armband below now preview Triple Captain (TC) on your active squad.</p></div>';
}

function benchBoostPane(m) {
  const c = m.chips, bb = c.bb;
  const rows = bb.bench.map((p, i) => '<tr><td>' + (p.pos === 'GKP' ? 'GK' : 'Sub ' + i) + '</td><td><b>' + esc(p.name) + '</b> <small>' + p.club + ' ' + p.pos + '</small></td>' +
    '<td>' + esc(nextOpp(p)) + '</td><td class="num' + (p.avail < 0.75 ? ' warn' : '') + '">' + pct(p.avail) + '</td><td class="num strong">' + r1(p.xNext) + '</td></tr>').join('');
  const ftNote = bb.bestMove
    ? '<p class="small"><b>1-FT Bench Boost move:</b> ' + esc(bb.bestMove.out.name) + ' → <b>' + esc(bb.bestMove.inn.name) + '</b> gains +' + r1(bb.bestMove.gain15) + ' pts across all 15 this week (bench +' + r1(bb.bestMove.newBenchGain) + ' pts, leaves ' + money(bb.bestMove.left) + ').</p>'
    : '';
  return '<div class="chip-pane" data-pane="bboost" style="display:none">' +
    '<div class="planhead"><p class="kicker">Bench Boost preview</p><p class="gain">+' + r1(bb.gain) + ' pts</p></div>' +
    '<p>Your four bench players project <b>+' + r1(bb.gain) + '</b> pts in GW' + m.ctx.next.id + ' (bar +' + r1(bb.bar) + '), lifting your 15-man total to <b>' + r1(bb.total15) + '</b> pts.' + (bb.allFit ? '' : ' Note: one or more bench players are below 75% fit.') + '</p>' +
    '<div class="scroll"><table class="mini" style="min-width:460px"><tr><th>Slot</th><th>Player</th><th>Fixture</th><th class="num">Avail</th><th class="num">Next GW</th></tr>' + rows + '</table></div>' +
    ftNote +
    '<p class="small" style="margin-top:8px;color:#4A5878">The pitch bench row below highlights your active Bench Boost.</p></div>';
}

function freeHitPane(m) {
  const c = m.chips, fh = c.fh;
  if (!fh) return '';
  const sales = sum(fh.outs.map(p => m.ctx.prices[p.id].sell));
  const purchases = sum(fh.ins.map(p => p.cost));
  const reserve = fh.bench.find(p => p.pos === 'GKP');
  return '<div class="chip-pane" data-pane="freehit" style="display:none">' +
    '<div class="planhead"><p class="kicker">Free Hit · GW' + m.ctx.next.id + ' only</p><p class="gain">' + signed(fh.gain) + ' pts</p></div>' +
    '<div class="chip-figs">' +
    '<div><b>' + r1(fh.gw0Total) + '</b><span>FH XI + C</span></div>' +
    '<div><b>' + r1(c.normalGw0) + '</b><span>Normal XI + C</span></div>' +
    '<div><b>' + signed(fh.gain) + '</b><span>1-GW gain</span></div>' +
    '<div><b>' + money(fh.left) + '</b><span>Bank left</span></div></div>' +
    '<p class="small"><b>Draft budget</b> · ' + money(m.ctx.bank) + ' in the bank + ' + money(sales) +
    ' in sales − ' + money(purchases) + ' in purchases = <b>' + money(fh.left) + ' left</b>. Retained players stay in place at no cost.</p>' +
    '<p class="small"><b>Kept (' + fh.kept.length + '):</b> ' + chipListNames(fh.kept, 15) + '.</p>' +
    '<p class="small"><b>Sell (' + fh.outs.length + ')</b> · ' + (fh.outs.map(p => esc(p.name) + ' ' + money(m.ctx.prices[p.id].sell)).join(', ') || 'None') + '.</p>' +
    '<p class="small"><b>Brought in (' + fh.ins.length + '):</b> ' + fh.ins.map((p) => '<b>' + esc(p.name) + '</b> <small>(' + p.club + ' ' + p.pos + ' · ' + money(p.cost) + ' · ' + r1(p.xNext) + ')</small>').join(', ') + '.</p>' +
    '<p class="small" style="color:#4A5878">The search prioritises the starting XI and captain, then regular outfield substitutes. It values reserve keeper points at 5% when comparing benches. Your squad reverts next gameweek.</p>' +
    (reserve && !buyable(m.ctx, reserve) ? '<p class="small warn">Limited keeper cover · ' + esc(reserve.name) + ' may miss out.</p>' : '') + '</div>';
}

function wildcardPane(m) {
  const c = m.chips, wc = c.wc, ctx = m.ctx;
  if (!wc) return '';
  const weekRows = ctx.weeks.map((w, i) => {
    const nVal = c.normalByWeek[i].val, wVal = wc.byWeek[i].val, diff = wVal - nVal;
    return '<tr><td><b>GW' + w.gw + '</b> <small>(×' + w.weight + ')</small></td><td class="num">' + r1(nVal) + '</td><td class="num strong">' + r1(wVal) + '</td><td class="num ' + (diff >= 0 ? 'pos' : 'neg') + '">' + signed(diff) + '</td></tr>';
  }).join('');
  const wcOrder = [...['GKP', 'DEF', 'MID', 'FWD'].flatMap((pos) => wc.team.xi.filter((p) => p.pos === pos)), ...wc.bench];
  const gwHeads = ctx.weeks.map((w) => '<th class="c">GW' + w.gw + '</th>').join('');
  const wcGridRows = wcOrder.map((p) => {
    const role = p === wc.captain ? 'C' : p === wc.vice ? 'V' : wc.team.xi.includes(p) ? '' : 'Bench';
    const ownedTag = ctx.squadIds.includes(p.id) ? '' : ' <span class="tag in">NEW</span>';
    return '<tr' + (wc.team.xi.includes(p) ? '' : ' class="benchrow"') + '><td class="who"><b>' + esc(p.name) + '</b>' + ownedTag + ' <small>' + p.pos + ' · ' + p.club + ' · ' + money(p.cost) + '</small> <span class="role">' + role + '</span></td>' +
      gridCells(p) + '<td class="num strong">' + r1(p.xNext) + '</td><td class="num">' + r1(p.xHorizon) + '</td></tr>';
  }).join('');
  return '<div class="chip-pane" data-pane="wildcard" style="display:none">' +
    '<div class="planhead"><p class="kicker">Wildcard · ' + ctx.weeks.length + '-GW squad</p><p class="gain">' + signed(wc.gain) + ' pts</p></div>' +
    '<div class="chip-figs">' +
    '<div><b>' + r1(wc.horizonVal) + '</b><span>Wildcard (' + ctx.weeks.length + ' GW)</span></div>' +
    '<div><b>' + r1(c.normalVal5) + '</b><span>Normal (' + ctx.weeks.length + ' GW)</span></div>' +
    '<div><b>' + signed(wc.futurePerGw) + '</b><span>Future pts/GW</span></div>' +
    '<div><b>' + money(wc.left) + '</b><span>Bank left</span></div></div>' +
    '<p class="small"><b>Kept (' + wc.kept.length + '):</b> ' + chipListNames(wc.kept, 15) + '.</p>' +
    '<p class="small"><b>Out (' + wc.outs.length + '):</b> ' + chipListNames(wc.outs, 15) + ' · <b>In (' + wc.ins.length + '):</b> ' + chipListNames(wc.ins, 15) + '.</p>' +
    '<div class="scroll"><table class="mini" style="min-width:420px"><tr><th>Gameweek</th><th class="num">Normal</th><th class="num">Wildcard</th><th class="num">Gain</th></tr>' + weekRows + '</table></div>' +
    '<details><summary>Wildcard 15-man squad &amp; ' + ctx.weeks.length + '-GW fixtures</summary><div class="grid scroll"><table><thead><tr><th>Player</th>' + gwHeads + '<th class="num">Next</th><th class="num">' + ctx.weeks.length + ' GW</th></tr></thead><tbody>' + wcGridRows + '</tbody></table></div></details>' +
    '<p class="small" style="color:#4A5878">Built over the full ' + ctx.weeks.length + '-GW weighted horizon with bench quality counted (' + ctx.cfg.bench.outfieldWeight + ' outfield, ' + ctx.cfg.bench.keeperWeight + ' GK).</p></div>';
}

function chipsBox(m) {
  const c = m.chips, st = c.status, ctx = m.ctx;
  const setLabel = ctx.next.id <= 19 ? 'Set 1 (use by GW19)' : 'Set 2 (GW20–38)';
  const weeksLeft = ctx.next.id <= 19 ? (19 - ctx.next.id + 1) : (38 - ctx.next.id + 1);
  const recCls = c.recommended ? 'chip-rec active' : 'chip-rec';
  const pills = [
    '<button type="button" class="chip-pill active" data-chip="none"><span class="cp-name">No chip</span><small class="cp-sub">Normal squad</small></button>',
    ...CHIP_KEYS.map((key) => {
      const s = st[key];
      if (!s.available) {
        return '<button type="button" class="chip-pill used" disabled aria-disabled="true"><span class="cp-name">' + esc(s.name) + '</span><small class="cp-sub">' + esc(s.badge) + '</small></button>';
      }
      let sub = '';
      if (key === '3xc') sub = r1(c.tc.gain) + ' pts (' + r1(c.tc.tripled) + ' ×3)';
      else if (key === 'bboost') sub = '+' + r1(c.bb.gain) + ' bench';
      else if (key === 'freehit') sub = c.fh ? signed(c.fhGain) + ' pts (1 GW)' : 'Unavailable';
      else if (key === 'wildcard') sub = c.wc ? signed(c.wcGain) + ' pts (' + ctx.weeks.length + ' GW)' : 'Unavailable';
      const sug = c.recommended === key ? ' <span class="cp-tag">Suggested</span>' : '';
      return '<button type="button" class="chip-pill' + (c.recommended === key ? ' rec' : '') + '" data-chip="' + key + '"><span class="cp-name">' + esc(s.name) + sug + '</span><small class="cp-sub">' + esc(sub) + '</small></button>';
    }),
  ].join('');

  const panes = [
    st['3xc'].available ? tripleCaptainPane(m) : '',
    st.bboost.available ? benchBoostPane(m) : '',
    st.freehit.available ? freeHitPane(m) : '',
    st.wildcard.available ? wildcardPane(m) : '',
  ].join('');
  const reviews = ['none', ...CHIP_KEYS.filter(key => st[key].available)]
    .map(key => forecastPanel(m, key, bestEleven, esc)).join('');

  return '<section class="box chips-box" id="chips-box">' +
    '<div class="chips-head"><div><p class="kicker">Chips · ' + setLabel + ' · ' + weeksLeft + ' GW' + (weeksLeft === 1 ? '' : 's') + ' left</p><h2>Chip strategy</h2></div></div>' +
    '<div class="' + recCls + '"><p class="kicker">' + (c.recommended ? 'Soft chip recommendation' : 'Chip advice') + '</p><h3>' + esc(c.headline) + '</h3><p class="small">' + esc(c.verdict) + '</p></div>' +
    reviews +
    decisions.timingPanel(m,signed,esc) +
    '<div class="chip-pills" role="group" aria-label="Preview a chip">' + pills + '</div>' +
    '<p class="small">Chip figures use the model’s drafts. The pitch follows your plan. Free Hit and Wildcard load the latest draft and replace this week’s moves. Undo restores them.</p>' +
    '<div class="draft-difference" hidden></div><div id="chip-detail">' + panes + '</div></section>';
}

// ---- fixtures tab ----
function gridRow(m, p, kind) {
  const role = p === m.captain ? 'C' : p === m.vice ? 'V' : kind === 'bench' ? 'Bench' : '';
  const price = kind === 'target' ? ' · ' + money(p.cost) : '';
  const button = kind === 'target'
    ? '<button type="button" class="btn dark" data-in="' + p.id + '" aria-label="Compare ' + esc(p.name) + '">Compare</button>'
    : '<button type="button" class="btn" data-out="' + p.id + '" aria-label="Swap out ' + esc(p.name) + '">Swap out</button>';
  return '<tr><td class="who"><b>' + esc(p.name) + '</b> <small>' + p.pos + ' · ' + p.club + price + '</small> <span class="role">' + role + '</span></td>' +
    gridCells(p) + '<td class="num strong">' + r1(p.xNext) + '</td><td class="num">' + r1(p.xHorizon) + '</td><td>' + button + '</td></tr>';
}
// The page and the small Pages update check must identify the same build.
function dashboardBuild(m) {
  return { teamId: m.ctx.entry.id, season: m.ctx.season, gw: m.ctx.next.id, generated: m.generated.getTime() };
}

// Everything the comparison and transfer lock-in need, for your squad and every regular starter who could be bought.
function compareData(m) {
  const ctx = m.ctx, c = m.chips;
  const pack = (p, inSquad) => {
    const f = p.fixtures[0] && p.fixtures[0].list[0];
    const ga = (p.nextParts.goals || 0) + (p.nextParts.assists || 0);
    return {
      id: p.id, name: p.name, pos: p.pos, club: p.club, team: p.team, squad: inSquad,
      cost: p.cost, sell: inSquad ? ctx.prices[p.id].sell : p.cost,
      issue: p.issue, range: p.range, unavailable: p.status === 'u' || !Number.isSafeInteger(p.cost),
      x: p.planning.map(w => w.x), cap: p.cap,
      schedule: p.planning.map(w => w.list.map(f => f.opp + (f.home ? ' H' : ' A'))),
      stats: p.planning[0].stats, futureStats: p.planning.map(w=>[w.stats.ten,w.stats.fifteen,w.stats.blank,w.stats.ceiling]),
      xNext: p.xNext,
      gaShare: p.xNext > 0 ? clamp(ga / p.xNext, 0, 1) : 0,
      avail: p.avail, nextOpp: nextOpp(p),
      nextFx: f && p.fixtures[0].list.length===1 ? { opp: f.opp, home: f.home, goals: r1(f.look.goalsFor) + '–' + r1(f.look.goalsAgainst) } : null,
      scorerPct: p.scorerOdds ? pct(1 - Math.exp(-p.scorerOdds.goals)) : null,
      next: r1(p.xNext), horizon: Math.round(p.xHorizon * 10) / 10,
      weeks: fixtureWeeks(p).map((w) => w.list.map((x) => ({ t: x.t, g: x.g, bg: x.bg, fg: x.fg }))),
    };
  };
  const players = m.projected.map(p => pack(p, ctx.squadIds.includes(p.id)));
  const best = m.views.ALL.one;   // the best single move: affordable on its own
  return {
    ...dashboardBuild(m), captainSettings: ctx.cfg.captain,
    suggestedPlan: c.timing.selected.plan.slice(0,5),
    bank: ctx.bank, teamLimit: ctx.teamLimit, gws: ctx.planWeeks.slice(0,5).map(w => w.gw),
    ft: ctx.freeTransfers, cap: ctx.cap, banked: ctx.banked, pendingHit: ctx.pendingHit,
    hitCost: ctx.cfg.transfers.hitCost, pending: ctx.pendingCount, maxMoves: ctx.maxMoves,
    chipOptions: ctx.chipOptions, chipNames: CHIP_NAMES, previousChip: ctx.previousChip, revert: ctx.revert,
    deadline: ctx.next.deadline_time, staleHours: ctx.cfg.staleHours,
    oddsTime: ctx.oddsTime, oddsHours: ctx.cfg.odds.cacheHours,
    squadIds: m.squad.map((p) => p.id),
    players,
    start: best ? { out: best.moves[0].out.id, inn: best.moves[0].inn.id } : null,
    chips: {
      recommended: c.recommended,
      available: CHIP_KEYS.filter((k) => c.status[k].available),
      fhIds: c.status.freehit.available && c.fh ? c.fh.squad.map((p) => p.id) : null,
      fhXiIds: c.status.freehit.available && c.fh ? c.fh.xi.map((p) => p.id) : null,
      fhBank: c.status.freehit.available && c.fh ? c.fh.left : null,
      wcIds: c.status.wildcard.available && c.wc ? c.wc.squad.map((p) => p.id) : null,
      wcBank: c.status.wildcard.available && c.wc ? c.wc.left : null,
    },
  };
}
// Embedded in the dashboard. A check never reloads the page or touches a plan.
function setupUpdates(current) {
  if (location.protocol !== 'https:' && location.protocol !== 'http:') return;
  const button = document.getElementById('check-updates');
  const status = document.getElementById('update-status');
  const load = document.getElementById('load-update');
  button.hidden = false;
  button.onclick = async () => {
    button.disabled = true;
    load.hidden = true;
    status.textContent = 'Checking for updates…';
    try {
      const url = new URL('build.json', location.href);
      url.searchParams.set('check', Date.now());
      const response = await fetch(url, { cache: 'no-store', mode: 'same-origin', signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw Error();
      const next = await response.json();
      if (next.teamId !== current.teamId || !Number.isInteger(next.season) ||
          !Number.isInteger(next.gw) || next.gw < 1 || next.gw > 38 ||
          !Number.isSafeInteger(next.generated) || next.generated <= 0) throw Error();
      if (next.generated < current.generated || next.season < current.season ||
          (next.season === current.season && next.gw < current.gw)) {
        status.textContent = 'The server returned an older dashboard. Try again shortly.';
      } else if (next.generated === current.generated) {
        status.textContent = 'You’re viewing the latest published dashboard.';
      } else {
        const page = new URL(location.href);
        page.searchParams.set('build', next.generated);
        // A previous load may have reached a cache before the new HTML arrived.
        if (page.href === location.href) page.searchParams.set('retry', Date.now());
        load.href = page.href;
        load.hidden = false;
        status.textContent = 'GW' + next.gw + ' update available.';
      }
    } catch {
      status.textContent = 'Couldn’t check for updates. Try again shortly.';
    } finally {
      button.disabled = false;
    }
  };
}

// Plain JavaScript for the comparison panel, chip previews, and locking in transfers in the browser.
// Locking in a transfer or previewing a chip updates the starting eleven, bench, armband and bank
// right on the page without needing to re-run the script or spend odds credits.
const COMPARE_SCRIPT = `
(function () {
  var D = JSON.parse(document.getElementById('fpl-data').textContent);
  (${setupUpdates})(D);
  var byId = {}; D.players.forEach(function (p) { byId[p.id] = p; });
  var outSel = document.getElementById('cmp-out'), inSel = document.getElementById('cmp-in');
  var lockCmpBtn = document.getElementById('cmp-lock');
  var engine = (${createPlanner})(D, (function () {
    const sum = ${sum};
    const captainCompare = ${captainCompare};
    return ${bestEleven};
  })());
  var planner = (${plannerPage.plannerUI})(D, engine, byId, renderSquad, esc, money, r1);
  var activeChip;
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function money(t) { return '£' + (t / 10).toFixed(1) + 'm'; }
  function r1(x) { return (Math.round(x * 10) / 10).toFixed(1); }
  function pct(x) { return Math.round(x * 100) + '%'; }
  const captainPanel = ${decisions.captainPanel};
  function renderArmband(order, chip, focus=0) {
    const box = document.getElementById('armband-box');
    box.innerHTML = captainPanel(order,chip,D.captainSettings,esc,focus);
    box.querySelectorAll('[data-dist]').forEach(btn=>btn.onclick=()=>{
      renderArmband(order,chip,+btn.dataset.dist);
      box.querySelectorAll('[data-dist]')[+btn.dataset.dist].focus({preventScroll:true});
    });
  }

  function renderPitch(team, cap, vice, chip) {
    var form = ['DEF', 'MID', 'FWD'].map(function (pos) { return team.xi.filter(function (p) { return p.pos === pos; }).length; }).join('-');
    var chipName = { '3xc': 'Triple Captain', bboost: 'Bench Boost', freehit: 'Free Hit squad', wildcard: 'Wildcard squad' }[chip];
    document.getElementById('sheet-head').textContent = 'Team sheet · ' + form + (chipName ? ' · ' + chipName : '');
    function card(p) {
      var capTag = chip === '3xc' ? 'TC' : 'C';
      var badge = p === cap ? '<span class="badge">' + capTag + '</span>' : p === vice ? '<span class="badge">V</span>' : '';
      var flag = p.avail < 1 ? '<span class="doubt">' + pct(p.avail) + ' fit</span>' : '';
      return '<div class="card">' + badge + '<span class="pn">' + esc(p.name) + '</span><span class="po">' + esc(p.nextOpp) + '</span><span class="px">' + r1(p.xNext) + '</span>' + flag + '</div>';
    }
    function line(pos) { return '<div class="line">' + team.xi.filter(function (p) { return p.pos === pos; }).map(card).join('') + '</div>'; }
    var bbTotal = team.bench.reduce(function (s, p) { return s + p.xNext; }, 0);
    var benchCls = 'benchrow-p' + (chip === 'bboost' ? ' bb-active' : '');
    var benchLbl = chip === 'bboost' ? 'Bench Boost (+' + r1(bbTotal) + ')' : 'Bench';
    var benchHtml = team.bench.map(function (p, i) {
      return '<div class="bp"><small>' + (p.pos === 'GKP' ? 'GK' : i) + '</small> <b>' + esc(p.name) + '</b>' +
        (p.avail < 1 ? ' <small class="doubtb">' + pct(p.avail) + ' fit</small>' : '') + ' <span>' + r1(p.xNext) + '</span></div>';
    }).join('');
    document.getElementById('pitch-box').innerHTML = line('FWD') + line('MID') + line('DEF') + line('GKP') + '<div class="' + benchCls + '"><span class="lbl">' + benchLbl + '</span>' + benchHtml + '</div>';
  }

  function syncChipUI(state) {
    const different = engine.differsFromDraft(state);
    document.querySelectorAll('.draft-difference').forEach(function (box) {
      box.hidden = !different;
      if (!different) return;
      const name = D.chipNames[activeChip];
      box.innerHTML = '<span>Your ' + esc(name) + ' squad differs from the latest model draft. ' +
        'Your pitch projects <b>' + r1(state.net) + ' pts</b> with ' + money(state.bank) + ' left.</span>' +
        '<button type="button" class="btn dark">Load latest ' + esc(name) + ' draft</button>';
      box.querySelector('button').onclick = function () { planner.selectChip(activeChip); };
    });
    document.getElementById('sheet-note').textContent = different ? 'Your saved squad · GW' + D.gw :
      engine.draftIds(activeChip) ? 'Model draft · GW' + D.gw : 'Projected points next gameweek';
    const review = activeChip === 'none' ? D.chips.recommended || 'none' : activeChip;
    document.querySelectorAll('[data-review]').forEach(panel => { panel.hidden = panel.dataset.review !== review; });
    document.querySelectorAll('[data-chip]').forEach(function (btn) {
      var k = btn.getAttribute('data-chip');
      if (k === activeChip) btn.classList.add('active');
      else btn.classList.remove('active');
    });
    document.querySelectorAll('[data-pane]').forEach(function (pane) {
      pane.style.display = pane.getAttribute('data-pane') === activeChip ? 'flex' : 'none';
    });
  }

  // Refresh the "Swap out" dropdown in Compare a transfer so it always reflects the active squad.
  function syncOutOptions(team, state) {
    var prev = outSel.value;
    var ordered = [];
    ['GKP', 'DEF', 'MID', 'FWD'].forEach(function (pos) {
      team.xi.filter(function (p) { return p.pos === pos; }).forEach(function (p) { ordered.push(p); });
    });
    team.bench.forEach(function (p) { ordered.push(p); });
    outSel.innerHTML = ordered.map(function (p) {
      return '<option value="' + p.id + '">' + esc(p.name) + ' · ' + p.pos + ' · ' + p.club + ' · sells ' + money(state.sell[p.id]) + '</option>';
    }).join('');
    if (state.ids.indexOf(Number(prev)) !== -1) outSel.value = prev;
    else if (!state.count && D.start && state.ids.indexOf(D.start.out) !== -1) outSel.value = D.start.out;
    else {
      var inP = byId[inSel.value];
      var samePos = inP && ordered.find(function (p) { return p.pos === inP.pos; });
      if (samePos) outSel.value = samePos.id;
    }
  }

  function renderSquad() {
    var state = planner.first(), applied = planner.groups().flat();
    activeChip = state.chip;
    var bar = document.getElementById('locked-bar');
    var names = applied.map(function (pr) { return byId[pr[0]].name + ' → ' + byId[pr[1]].name; }).join(', ');
    document.getElementById('locked-text').textContent = (D.chipNames[activeChip] || 'GW' + D.gw) +
      ' · ' + (names ? names + ' · ' : '') + state.left + ' free left · ' + state.hit + ' hit points · ' + state.nextFt + ' free next week';
    bar.style.display = applied.length || activeChip !== 'none' || state.hit ? 'flex' : 'none';
    var displayTeam = state.team;
    var gk = displayTeam.bench.find(p => p.pos === 'GKP');
    displayTeam.bench = [gk].concat(displayTeam.bench.filter(p => p !== gk));
    document.getElementById('hdr-bank').textContent = money(state.bank);
    document.getElementById('hdr-ft').textContent = state.left;
    document.getElementById('hdr-note').textContent = state.hit + ' hit pts · ' + state.nextFt + ' free next GW';
    var order = displayTeam.xi.slice().sort(${captainCompare});
    renderArmband(order, activeChip);
    renderPitch(displayTeam, order[0], order[1], activeChip);
    syncOutOptions(displayTeam, state);
    document.querySelectorAll('[data-out]').forEach(btn => {
      btn.disabled = !state.ids.includes(+btn.dataset.out);
      btn.textContent = btn.disabled ? 'Sold' : 'Swap out';
    });
    syncChipUI(state);
    var curKey = JSON.stringify(applied);
    document.querySelectorAll('[data-lock]').forEach(function (btn) {
      const chipSquad = activeChip==='freehit' || activeChip==='wildcard';
      btn.disabled = chipSquad;
      if (chipSquad) {
        btn.textContent='Select No chip for the regular transfer';
        return;
      }
      var isSame = btn.getAttribute('data-lock') === curKey;
      var count = JSON.parse(btn.dataset.lock).length;
      var hit = D.pendingHit + Math.max(0, count-D.ft)*D.hitCost;
      btn.textContent = isSame ? 'Locked in ✓' : (applied.length ? 'Replace GW' + D.gw + ' moves' : btn.dataset.label) + ' · ' + hit + ' hit pts';
    });
    planner.render();
    update();
  }

  function row(p, tag) {
    var cells = p.weeks.map(function (w) {
      if (!w.length) return '<td class="cell blank">Blank</td>';
      return '<td class="cell" style="background:' + w[0].bg + ';color:' + w[0].fg + '">' + w.map(function (x) { return '<b>' + esc(x.t) + '</b><span>' + x.g + '</span>'; }).join('') + '</td>';
    }).join('');
    return '<tr><td class="who"><span class="tag ' + tag.toLowerCase() + '">' + tag + '</span> <b>' + esc(p.name) + '</b> <small>' + p.pos + ' · ' + p.club + '</small></td>' + cells +
      '<td class="num strong">' + p.next + '</td><td class="num big">' + p.horizon.toFixed(1) + '</td></tr>';
  }
  function update() {
    var state = planner.first();
    var o = byId[outSel.value], i = byId[inSel.value];
    if (!o || !i) { lockCmpBtn.disabled = true; return; }
    var diff = i.horizon - o.horizon, left = state.bank + state.sell[o.id] - i.cost;
    document.getElementById('cmp-rows').innerHTML = row(o, 'OUT') + row(i, 'IN');
    var d = document.getElementById('cmp-diff'); d.textContent = (diff >= 0 ? '+' : '−') + Math.abs(diff).toFixed(1); d.className = 'fig ' + (diff >= 0 ? 'pos' : 'neg');
    var b = document.getElementById('cmp-bank'); b.textContent = left >= 0 ? money(left) : 'Short ' + money(-left); b.className = 'fig ' + (left >= 0 ? '' : 'neg');
    var info = planner.preview(0,[o.id,i.id]);
    document.getElementById('cmp-warn').textContent = info.error;
    document.getElementById('cmp-cost').textContent = info.error ? '' : info.text;
    lockCmpBtn.disabled = !!info.error;
  }

  outSel.addEventListener('change', update); inSel.addEventListener('change', update);
  document.querySelectorAll('[data-out]').forEach(function (btn) { btn.addEventListener('click', function () { outSel.value = btn.getAttribute('data-out'); update(); document.getElementById('compare').scrollIntoView({ behavior: 'smooth' }); }); });
  document.querySelectorAll('[data-in]').forEach(function (btn) { btn.addEventListener('click', function () { inSel.value = btn.getAttribute('data-in'); update(); document.getElementById('compare').scrollIntoView({ behavior: 'smooth' }); }); });
  document.querySelectorAll('[data-chip]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      if (btn.disabled) return;
      planner.selectChip(btn.dataset.chip);
    });
  });
  document.querySelectorAll('[data-lock]').forEach(function (btn) {
    btn.onclick = function () {
      if (planner.replace(JSON.parse(btn.dataset.lock)))
        document.getElementById('locked-bar').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    };
  });
  lockCmpBtn.onclick = function () {
    if (!lockCmpBtn.disabled && planner.append([+outSel.value,+inSel.value])) {
      document.getElementById('t-week').checked = true;
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };
  if (D.start) { outSel.value = D.start.out; inSel.value = D.start.inn; }
  renderSquad();
})();`;

function renderForecasts(ctx) {
  const rows = ctx.archive.scores;
  const health = ctx.health;
  const summaries = [...new Set(rows.map(s => s.version))].map(version => {
    const series = rows.filter(s => s.version === version);
    const n = sum(series.map(s => s.n));
    const mean = key => sum(series.map(s => s[key] * s.n)) / n;
    const improvement = mean('baseline') - mean('mae');
    const paired = series.map(s=>s.paired).filter(Boolean);
    const covered = sum(paired.map(p=>p.n));
    const error = key => sum(paired.map(p=>p[key]*p.n))/covered;
    const comparison = covered ? '<br>Same ' + covered + ' player scores · MAE with odds ' +
      r2(error('mae')) + ' · without odds ' + r2(error('noOdds')) : '';
    return '<p><b>' + esc(version) + '</b> · ' + series.length + ' GW · ' + n + ' player scores · MAE ' +
      r2(mean('mae')) + ' · ' + r2(Math.abs(improvement)) + (improvement >= 0 ? ' below' : ' above') + ' form MAE' + comparison + '</p>';
  }).join('');
  return '<section class="box"><h2>Forecast record</h2><p>' + esc(ctx.archive.status) + '</p>' +
    '<p class="small">Checked ' + health.requested + ' player histories · ' + health.missing + ' missing · ' +
    health.incomplete + ' incomplete · ' + health.stale + ' possibly stale. Free transfers and selling prices are estimates. Check FPL before confirming.</p>' +
    summaries + (rows.length ? '<div class="scroll"><table><thead><tr><th>GW</th><th>Model</th><th>Saved UTC</th><th>Players</th><th>MAE</th><th>Form MAE</th><th>RMSE</th><th>Bias</th></tr></thead><tbody>' +
      rows.map(s => '<tr><td class="who">' + s.gw + '</td><td>' + esc(s.version) + '</td><td>' + esc(s.created.slice(5,16).replace('T',' ')) + '</td><td>' + s.n + '</td><td><b>' +
        r2(s.mae) + '</b></td><td>' + r2(s.baseline) + '</td><td>' + r2(s.rmse) + '</td><td>' + r2(s.bias) + '</td></tr>').join('') +
      '</tbody></table></div>' : '<p>Waiting for final results from the first archived week.</p>') +
    '<p class="small">Early runs and runs in the last ' + ctx.cfg.closeHours + ' hours (close) are scored separately. Match and scorer runs also record a simultaneous forecast without odds. Each row compares a pre-deadline forecast with final GW points. Lower mean absolute error (MAE) and root mean squared error (RMSE) are better. Positive bias means overprediction. Form uses points per match from the last five fixtures times the number scheduled. Compare across several weeks because player coverage and fixtures change.</p>' +
    '<p class="small">Typical ranges show the middle 80% of historical single-match errors added to the projection, rounded to whole points. The replay groups by position and projected point band, falling back to position only with fewer than 50 examples. No range for blanks, doubles or insufficient data. Injuries and rotation add uncertainty.</p></section>';
}

function renderHtml(m) {
  const ctx = m.ctx, cfg = ctx.cfg, e = ctx.entry;
  const when = (d) => new Date(d).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' });
  const formation = ['DEF', 'MID', 'FWD'].map((pos) => m.team.xi.filter((p) => p.pos === pos).length).join('-');
  const line = (pos) => '<div class="line">' + m.team.xi.filter((p) => p.pos === pos).map((p) => pitchCard(m, p)).join('') + '</div>';
  const bench = m.bench.map((p, i) => '<div class="bp"><small>' + (p.pos === 'GKP' ? 'GK' : i) + '</small> <b>' + esc(p.name) + '</b>' + (p.avail < 1 ? ' <small class="doubtb">' + pct(p.avail) + ' fit</small>' : '') + ' <span>' + r1(p.xNext) + '</span></div>').join('');

  const startView = VIEW_KEYS.includes(cfg.transfers.defaultView) ? cfg.transfers.defaultView : 'ALL';
  const viewButtons = VIEW_KEYS.map((key) => '<input type="radio" name="view" id="v-' + key + '"' + (key === startView ? ' checked' : '') + '><label for="v-' + key + '">' + (key === 'ALL' ? 'Best overall' : key) + '</label>').join('');

  const squadOrder = [...['GKP', 'DEF', 'MID', 'FWD'].flatMap((pos) => m.team.xi.filter((p) => p.pos === pos)), ...m.bench];
  const option = (p, inSquad) => '<option value="' + p.id + '">' + esc(p.name) + ' · ' + p.pos + ' · ' + p.club + ' · ' + (inSquad ? 'sells ' + money(ctx.prices[p.id].sell) : money(p.cost)) + '</option>';
  const targetOptions = ['GKP', 'DEF', 'MID', 'FWD'].map((pos) => '<optgroup label="' + VIEW_NAMES[pos] + 's">' +
    m.candidates.filter((p) => p.pos === pos).sort((a, b) => b.xHorizon - a.xHorizon).map((p) => option(p, false)).join('') + '</optgroup>').join('');
  const gwHeads = ctx.weeks.map((w) => '<th class="c">GW' + w.gw + '</th>').join('');

  const squadRows = squadOrder.map((p) => {
    const notes = [];
    if (p.issue) notes.push(esc(p.issue));
    if (p.range) notes.push('Typical range ' + p.range.join(' to '));
    if (p.news) notes.push(esc(p.news));
    if (p.rates.cameoRound) notes.push('Reduced minutes weight for an isolated substitute appearance in GW' + p.rates.cameoRound);
    if (p.rates.matches === 0 && !ctx.health.issues[p.id]) notes.push('No Premier League matches yet this season, so the model has nothing to go on');
    else if (p.rates.matches && p.rates.p60 < cfg.lowStartFlag) notes.push('Rarely plays 60 minutes: not a reliable starter');
    const role = p === m.captain ? 'Captain' : p === m.vice ? 'Vice' : m.team.xi.includes(p) ? 'Start' : 'Bench';
    return '<tr' + (m.team.xi.includes(p) ? '' : ' class="benchrow"') + '><td>' + role + '</td><td><b>' + esc(p.name) + '</b>' + (p.penalties === 1 ? ' <span class="pens">Pens</span>' : '') +
      (notes.length ? '<div class="note">' + notes.join('. ') + '</div>' : '') + '</td><td>' + p.club + '</td><td>' + p.pos + '</td>' +
      '<td class="num">' + money(p.cost) + '</td><td class="num">' + money(ctx.prices[p.id].sell) + '</td>' + inputCells(m, p) + '<td class="parts">' + breakdown(p) + '</td></tr>';
  }).join('');

  const warnings = [], healthWarnings = ctx.health.warnings.concat(ctx.archive.warnings);
  if (!ctx.current.finished) healthWarnings.push('Gameweek ' + ctx.current.id + ' is still in progress, so the numbers will change before the deadline. Run this again once it has finished.');
  if (ctx.freeHitReverted) warnings.push('You played a Free Hit in gameweek ' + ctx.current.id + ', so the squad shown is the one you revert to.');
  if (ctx.pendingCount) warnings.push(ctx.pendingCount + ' transfer(s) you have already made for gameweek ' + ctx.next.id + ' are included in the squad, bank and free transfers.');
  const ftNote = ctx.ftOverridden ? 'set by you' : 'worked out, check FPL';

  const css = `
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;background:#F4F1EA;color:#0B1F4D;font:15px/1.45 Inter,"Segoe UI",system-ui,sans-serif}
.disp{font-family:Anton,Impact,"Arial Narrow",sans-serif;font-weight:400;text-transform:uppercase}
.wrap{max-width:1180px;margin:0 auto;padding:0 24px}
.tabs-in,.views>input{position:absolute;opacity:0;pointer-events:none}
header{background:#0B1F4D;color:#F4F1EA;padding-top:26px}
.top{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-end;gap:16px}
.kick{margin:0;font-size:13px;font-weight:600;letter-spacing:.14em;text-transform:uppercase;color:#F2C230}
h1{margin:4px 0 0;font-size:68px;line-height:.95}
.gw{margin:0;font-size:96px;line-height:.85;color:#F2C230;text-align:right}
.dl{margin:4px 0 0;font-size:14px;color:#D5DCEB;text-align:right}
.gameweek{display:flex;flex-direction:row-reverse;align-items:center;gap:24px}
header .btn{border-color:#8796B6;color:#F4F1EA;font-size:13px}
header .btn:hover,header .btn:focus-visible{border-color:#F2C230;color:#F2C230}
#check-updates svg{vertical-align:middle;margin-right:6px;color:#F2C230}
.updates{display:flex;align-items:center;justify-content:flex-end;gap:12px;font-size:14px}
#update-status:not(:empty){margin-top:10px}
#load-update:not([hidden]){display:inline-flex;align-items:center;flex-shrink:0;min-height:44px;margin-top:10px;padding:0 14px;background:#F2C230;color:#0B1F4D;font-weight:700;text-decoration:none}
.stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));border-top:2px solid #F2C230;margin-top:20px}
.stats div{padding:12px 0;display:flex;flex-direction:column}
.stats span{font-size:12px;letter-spacing:.1em;text-transform:uppercase;color:#D5DCEB}
.stats b{font-family:Anton,Impact,sans-serif;font-weight:400;font-size:30px}
.stats small{font-size:11px;color:#D5DCEB}
nav.tabs{display:flex;gap:4px;flex-wrap:wrap}
nav.tabs label{font-weight:700;font-size:15px;min-height:48px;padding:0 20px;display:flex;align-items:center;cursor:pointer;color:#D5DCEB}
#t-plan:checked~header label[for=t-plan],#t-week:checked~header label[for=t-week],#t-fix:checked~header label[for=t-fix],#t-how:checked~header label[for=t-how]{background:#F4F1EA;color:#0B1F4D}
.tabs-in:focus-visible~header nav.tabs{outline:2px solid #F2C230}
.panel{display:none}
#t-plan:checked~main .p-plan,#t-week:checked~main .p-week,#t-fix:checked~main .p-fix,#t-how:checked~main .p-how{display:flex}
main{padding:30px 0 56px}
.panel{flex-direction:column;gap:30px}
.alert{background:#FFF;border:2px solid #C8102E;padding:10px 14px;font-weight:600}
.row2{display:flex;flex-wrap:wrap;gap:20px;align-items:flex-start}
.armband{flex:1 1 400px;background:#C8102E;color:#FFF;padding:26px;display:flex;flex-direction:column;gap:10px}
.armband h2{margin:0;font-family:Anton,Impact,sans-serif;font-weight:400;font-size:84px;line-height:.9;text-transform:uppercase}
.armband p{margin:0;font-size:16px}
.kicker{margin:0;font-size:13px;font-weight:700;letter-spacing:.14em;text-transform:uppercase}
.small{font-size:14px!important;line-height:1.5}
.xfer{flex:1 1 400px;background:#FFF;border:2px solid #0B1F4D;padding:26px;display:flex;flex-direction:column;gap:12px}
.views>label{display:inline-flex;align-items:center;min-height:44px;padding:0 14px;margin:0 6px 6px 0;border:2px solid #0B1F4D;font-weight:600;font-size:14px;cursor:pointer}
.views>input:checked+label{background:#0B1F4D;color:#FFF}.views>input:focus-visible+label{outline:2px solid #C8102E;outline-offset:2px}
.view{display:none;margin-top:10px}
#v-ALL:checked~.view-ALL,#v-GKP:checked~.view-GKP,#v-DEF:checked~.view-DEF,#v-MID:checked~.view-MID,#v-FWD:checked~.view-FWD{display:block}
.planhead{display:flex;justify-content:space-between;align-items:baseline;gap:10px}
.gain{margin:0;font-family:Anton,Impact,sans-serif;font-size:32px;color:#C8102E}
.move{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;padding:10px 0;border-bottom:2px solid #E2DCCB}
.side{display:flex;flex-direction:column}.nm{font-family:Anton,Impact,sans-serif;font-size:30px;text-transform:uppercase;line-height:1.1}
.lab{font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.08em}.lab.out{color:#7A2A16}.lab.in{color:#0B6E4F}
.sub{font-size:13px;color:#4A5878}
details{margin:6px 0 8px;font-size:14px}summary{cursor:pointer;font-weight:600;min-height:32px;display:flex;align-items:center}
.alts{list-style:none;margin:6px 0 0;padding:0}.alts li{display:flex;justify-content:space-between;align-items:baseline;gap:10px;padding:8px 0;border-bottom:1px solid #E2DCCB;font-size:14px}
.alts .pos,.alts .neg{text-align:right;white-space:nowrap}.alts .pos small,.alts .neg small{display:block;font-weight:400;color:#4A5878}
.pos{color:#0B6E4F;font-weight:700}.neg{color:#8A1A0E;font-weight:700}
.sect{display:flex;justify-content:space-between;align-items:baseline;border-bottom:4px solid #0B1F4D;padding-bottom:8px;gap:12px;flex-wrap:wrap}
.sect h2{margin:0;font-family:Anton,Impact,sans-serif;font-weight:400;font-size:42px;text-transform:uppercase}
.sect p{margin:0;font-size:14px;color:#4A5878}
.pitch{background:repeating-linear-gradient(180deg,#1F5A3A 0 70px,#23633F 70px 140px);border:6px solid #0B1F4D;padding:26px 10px 16px;display:flex;flex-direction:column;gap:22px}
.line{display:flex;justify-content:center;flex-wrap:wrap;gap:12px}
.card{width:124px;background:#F4F1EA;border-top:6px solid #0B1F4D;padding:8px 6px 10px;display:flex;flex-direction:column;align-items:center;position:relative;text-align:center}
.badge{position:absolute;top:-14px;right:-8px;min-width:26px;height:26px;background:#C8102E;color:#FFF;font-family:Anton,Impact,sans-serif;font-size:15px;display:flex;align-items:center;justify-content:center}
.pn{font-weight:700;font-size:14px}.po{font-size:12px;color:#4A5878}.px{font-family:Anton,Impact,sans-serif;font-size:30px;line-height:1.1}
.doubt{font-size:11px;font-weight:700;color:#8A1A0E}
.benchrow-p{border-top:2px solid rgba(244,241,234,.6);padding-top:14px;display:flex;flex-wrap:wrap;justify-content:center;gap:10px;align-items:center}
.benchrow-p.bb-active{background:rgba(242,194,48,.18);border-top-color:#F2C230;padding:12px 10px}
.benchrow-p .lbl{color:#F4F1EA;font-size:13px;font-weight:700;letter-spacing:.1em;text-transform:uppercase}
.benchrow-p.bb-active .lbl{color:#F2C230}
.bp{background:#F4F1EA;padding:6px 12px;font-size:14px}.bp span{font-family:Anton,Impact,sans-serif;font-size:18px;margin-left:4px}.bp small{color:#4A5878}.doubtb{color:#8A1A0E!important;font-weight:700}
.box{background:#FFF;border:2px solid #0B1F4D;padding:20px;display:flex;flex-direction:column;gap:14px}
.box h2{margin:0;font-family:Anton,Impact,sans-serif;font-weight:400;font-size:34px;text-transform:uppercase}
.chips-head{display:flex;justify-content:space-between;align-items:flex-end;gap:10px;flex-wrap:wrap}
.chip-rec{background:#F7F4EC;border-left:4px solid #0B1F4D;padding:12px 14px;display:flex;flex-direction:column;gap:4px}
.chip-rec.active{background:#FDF2F4;border-left-color:#C8102E}
.chip-rec h3{margin:0;font-family:Anton,Impact,sans-serif;font-weight:400;font-size:26px;text-transform:uppercase}
.chip-rec p{margin:0}
.forecast-check:not([hidden]){background:#F0F3F8;border-left:4px solid #0B1F4D;padding:12px 14px;display:flex;flex-direction:column;gap:6px;min-width:0}
.forecast-check p,.forecast-check details{margin:0}
.forecast-check details{min-width:0}
.forecast-check summary:before{content:'＋';margin-right:6px}
.forecast-check details[open] summary:before{content:'−'}
.forecast-check .scroll{margin:10px 0;background:#FFF}
.forecast-check .sub{margin-top:8px}
.forecast-check a{color:#0B1F4D}
.forecast-check .short-label{display:none}
.check-gains{display:flex;flex-wrap:wrap;gap:4px 18px;font-size:14px;font-variant-numeric:tabular-nums}
.chip-pills{display:flex;flex-wrap:wrap;gap:8px}
.chip-pill{display:flex;flex-direction:column;align-items:flex-start;min-height:48px;padding:8px 14px;border:2px solid #0B1F4D;background:#FFF;color:#0B1F4D;cursor:pointer;text-align:left;font-family:inherit}
.chip-pill .cp-name{font-weight:700;font-size:14px;display:flex;align-items:center;gap:6px}
.chip-pill .cp-sub{font-size:12px;color:#4A5878}
.chip-pill.rec{border-color:#C8102E}
.chip-pill.active{background:#0B1F4D;color:#FFF}.chip-pill.active .cp-sub{color:#D5DCEB}
.chip-pill.used{background:#EDE9DF;border-color:#C5BFA8;color:#7A8296;cursor:not-allowed;opacity:.75}.chip-pill.used .cp-sub{color:#7A8296}
.cp-tag{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;background:#C8102E;color:#FFF;padding:1px 5px}
.chip-pane{border-top:2px solid #E2DCCB;padding-top:14px;display:flex;flex-direction:column;gap:10px}
.chip-pane p{margin:0}
.draft-difference:not([hidden]){display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;background:#FFF5D9;border-left:4px solid #D8A100;padding:12px 14px;font-size:14px}
.draft-difference span{flex:1 1 280px}
.chip-figs{display:flex;flex-wrap:wrap;gap:22px}.chip-figs div{display:flex;flex-direction:column}
.chip-figs b{font-family:Anton,Impact,sans-serif;font-weight:400;font-size:30px;line-height:1.05}
.chip-figs span{font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:#4A5878}
.pick{display:flex;flex-wrap:wrap;gap:16px;align-items:flex-end}
.pick label{display:flex;flex-direction:column;gap:6px;font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:.06em}
select{font:500 16px Inter,system-ui,sans-serif;min-height:44px;max-width:100%;padding:0 10px;border:2px solid #0B1F4D;background:#FFF;color:#0B1F4D}
.fig{font-family:Anton,Impact,sans-serif;font-size:34px}.figlab{font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:#4A5878}
#cmp-warn{margin:0;font-weight:600;color:#8A1A0E;min-height:1px}
.scroll{overflow-x:auto;-webkit-overflow-scrolling:touch}
table{border-collapse:separate;border-spacing:3px;width:100%;font-size:13px}
.grid table{min-width:820px}.box table{min-width:720px}
th{font-size:12px;color:#4A5878;font-weight:600;text-transform:uppercase;letter-spacing:.05em;text-align:left;padding:4px 6px;white-space:nowrap}
th.c{text-align:center}td{padding:6px;vertical-align:middle}
.cell{text-align:center;padding:6px 4px;min-width:70px}.cell b{display:block;font-size:12px}.cell span{display:block;font-size:11px}.cell.odds b{text-decoration:underline dotted}
.cell.blank{background:#FFF;color:#4A5878;border:1px dashed #9AA3B5}
.who{white-space:nowrap;position:sticky;left:0;z-index:1;background:#FFF;box-shadow:-4px 0 0 #FFF,4px 0 0 #FFF}
th:first-child{position:sticky;left:0;z-index:1;background:#FFF}.who small{color:#4A5878}.role{font-size:11px;font-weight:700;color:#C8102E}
.tag{font-size:11px;font-weight:700;color:#FFF;padding:2px 6px}.tag.out{background:#8A1A0E}.tag.in{background:#0B6E4F}
.grid{background:#FFF;border:2px solid #0B1F4D;padding:10px}
.grouprow td{padding:14px 6px 4px;font-family:Anton,Impact,sans-serif;font-size:18px;text-transform:uppercase}
.btn{font:600 12px Inter,system-ui,sans-serif;min-height:44px;padding:0 10px;background:transparent;color:#0B1F4D;border:1px solid #0B1F4D;cursor:pointer}.btn.dark{background:#0B1F4D;color:#FFF}.btn:disabled{opacity:.4;cursor:not-allowed}
.lock-btn{margin-top:8px;padding:0 16px;font-size:14px}
.locked-bar{border-color:#0B6E4F;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.legend{display:flex;align-items:center;gap:6px;font-size:12px;color:#4A5878}.legend i{width:22px;height:14px;display:inline-block}
.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}.strong{font-weight:700}.big{font-family:Anton,Impact,sans-serif;font-size:20px}
.note{color:#8A1A0E;font-size:12px}.warn{color:#8A1A0E;font-weight:700}.pens{border:1px solid #4A5878;color:#4A5878;font-size:11px;padding:0 4px}
.benchrow td{background:#F7F4EC}.parts{font-size:12px;color:#4A5878;min-width:170px}.oddsnote{color:#0B6E4F;font-weight:600}
.fx{display:inline-block;padding:1px 5px;margin:1px 0;font-size:12px}.fxs{white-space:nowrap}.fx.odds{text-decoration:underline dotted}
.mini{min-width:900px}.mini td,.mini th{padding:4px 6px}
.honest{background:#FFF;border:2px solid #0B1F4D;padding:16px 20px}.honest p{margin:0 0 8px}.honest p:last-child{margin:0}
ul.how{margin:6px 0;padding-left:20px}footer{font-size:13px;line-height:1.6;color:#4A5878;border-top:1px solid #D9D2BF;padding-top:14px}
@media (max-width:920px){
  .gameweek{flex-direction:row;justify-content:space-between;gap:8px;width:100%}
  #check-updates{flex-shrink:0}
  .updates{justify-content:flex-start}
}
@media (max-width:350px){#check-updates svg{display:none}}
@media (max-width:640px){
  .wrap{padding:0 14px}h1{font-size:44px}.gw{font-size:60px}
  .stats{grid-template-columns:repeat(2,minmax(0,1fr))}
  nav.tabs label{padding:0 12px;font-size:14px}
  .armband h2{font-size:60px}.armband,.xfer{padding:18px}
  .chip-pill{flex:1 1 calc(50% - 4px)}
  .line{gap:5px;flex-wrap:nowrap}.card{width:auto;flex:0 1 94px;min-width:0;padding:6px 3px 8px}
  .pn{font-size:12px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.po{font-size:11px}.px{font-size:24px}
  .who small{display:block}
  .forecast-check .short-label{display:inline}
  .forecast-check .wide-label{display:none}
  .forecast-check table.mini{min-width:100%;border-spacing:2px}
  .forecast-check .mini td,.forecast-check .mini th{padding:5px 4px}
  .forecast-check .mini th{font-size:11px;letter-spacing:0}
  .sect h2{font-size:32px}.nm{font-size:24px}
}`;

  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>FPL GW' + ctx.next.id + ' · ' + esc(e.name) + '</title>' +
    // Home-screen icon (apple-touch-icon.png sits next to the page) and the name shown under it.
    '<link rel="apple-touch-icon" href="apple-touch-icon.png"><link rel="icon" href="apple-touch-icon.png"><meta name="apple-mobile-web-app-title" content="FPL"><meta name="theme-color" content="#0B1F4D">' +
    '<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Anton&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">' +
    '<style>' + css + plannerPage.css + decisions.css + '</style></head><body>' +
    '<input type="radio" name="tab" id="t-week" class="tabs-in" checked><input type="radio" name="tab" id="t-plan" class="tabs-in"><input type="radio" name="tab" id="t-fix" class="tabs-in"><input type="radio" name="tab" id="t-how" class="tabs-in">' +

    '<header><div class="wrap"><div class="top"><div><p class="kick">Matchday notes · Model v' + esc(cfg.modelVersion) + ' · Team ' + e.id + '</p><h1 class="disp">' + esc(e.name) + '</h1></div>' +
    '<div class="gameweek"><div><p class="gw disp">GW' + ctx.next.id + '</p><p class="dl">Deadline ' + when(ctx.next.deadline_time) + '</p></div>' +
    '<button type="button" class="btn" id="check-updates" hidden><svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 3v6h-6M21 9a9 9 0 1 0 0 6"/></svg>Check for updates</button></div></div>' +
    '<div class="updates"><span id="update-status" role="status"></span><a id="load-update" hidden>Load update</a></div>' +
    '<div class="stats"><div><span>Bank</span><b id="hdr-bank">' + money(ctx.bank) + '</b></div><div><span>Free transfers left</span><b id="hdr-ft">' + ctx.freeTransfers + '</b><small id="hdr-note">' + ftNote + '</small></div>' +
    '<div><span>Points</span><b>' + e.summary_overall_points + '</b></div><div><span>Rank</span><b>' + Number(e.summary_overall_rank).toLocaleString('en-GB') + '</b></div></div>' +
    '<nav class="tabs" aria-label="Sections"><label for="t-week">This week</label><label for="t-plan">Planner</label><label for="t-fix">Fixtures &amp; targets</label><label for="t-how">How it works</label></nav></div></header>' +

    '<main class="wrap"><div class="alert" role="status" id="freshness"></div><div class="alert" role="status" id="plan-notice"></div>' +
    healthWarnings.map(w => '<div class="alert" style="margin-bottom:12px">' + esc(w) + '</div>').join('') +
    plannerPage.markup +
    // ---- This week
    '<div class="panel p-week">' + warnings.map((w) => '<div class="alert">' + esc(w) + '</div>').join('') +
    '<div class="alert locked-bar" id="locked-bar" style="display:none"><span id="locked-text"></span><button type="button" class="btn" id="undo-locked">Undo</button><button type="button" class="btn" id="reset-locked">Reset GW</button></div>' +
    chipsBox(m) +
    '<section class="row2">' + armband(m) +
    '<div class="xfer"><div class="views">' + viewButtons + VIEW_KEYS.map((k) => transferView(m, k)).join('') + '</div>' +
    '<label for="t-fix" class="btn dark" style="display:inline-flex;align-items:center;align-self:flex-start;font-size:14px;padding:0 16px">Compare on the fixture grid</label></div></section>' +
    '<section style="display:flex;flex-direction:column;gap:14px"><div class="sect"><h2 id="sheet-head">Team sheet · ' + formation + '</h2><p id="sheet-note">Projected points next gameweek</p></div>' +
    '<div class="draft-difference" hidden></div>' +
    '<div class="pitch" id="pitch-box">' + line('FWD') + line('MID') + line('DEF') + line('GKP') + '<div class="benchrow-p"><span class="lbl">Bench</span>' + bench + '</div></div></section></div>' +

    // ---- Fixtures & targets
    '<div class="panel p-fix">' +
    '<section class="box" id="compare"><h2>Compare a transfer</h2><div class="pick">' +
    '<label>Swap out<select id="cmp-out">' + squadOrder.map((p) => option(p, true)).join('') + '</select></label>' +
    '<label>Bring in<select id="cmp-in">' + targetOptions + '</select></label>' +
    '<div style="display:flex;gap:24px"><div style="display:flex;flex-direction:column"><span class="figlab">Weighted difference</span><span id="cmp-diff" class="fig">–</span></div>' +
    '<div style="display:flex;flex-direction:column"><span class="figlab">Bank after</span><span id="cmp-bank" class="fig">–</span></div></div>' +
    '<button type="button" class="btn dark" id="cmp-lock" style="font-size:14px;padding:0 16px">Lock in this transfer</button></div>' +
    '<p id="cmp-cost"></p><p id="cmp-warn"></p><div class="scroll"><table><thead><tr><th>Player</th>' + gwHeads + '<th class="num">Next</th><th class="num">Weighted</th></tr></thead><tbody id="cmp-rows"></tbody></table></div>' +
    '<p class="small" style="margin:0;color:#4A5878">"Bring in" lists every regular starter you could buy (' + m.candidates.length + ' players), best projection first. The difference compares the two players\' own projections; the recommended moves on the first tab also count bench and captaincy effects.</p></section>' +
    '<section style="display:flex;flex-direction:column;gap:12px"><div class="sect"><h2>The fixture grid</h2><div class="legend"><span>Harder</span><i style="background:#A84A0C"></i><i style="background:#F2B27A"></i><i style="background:#E6E1D4"></i><i style="background:#9CC3E6"></i><i style="background:#1D4E89"></i><span>Easier</span></div></div>' +
    '<div class="grid scroll"><table><thead><tr><th>Player</th>' + gwHeads + '<th class="num">Next</th><th class="num">Weighted</th><th><span style="position:absolute;left:-9999px">Action</span></th></tr></thead><tbody>' +
    '<tr class="grouprow"><td colspan="' + (ctx.weeks.length + 4) + '">Your squad</td></tr>' +
    squadOrder.map((p) => gridRow(m, p, m.team.xi.includes(p) ? 'xi' : 'bench')).join('') +
    '<tr class="grouprow"><td colspan="' + (ctx.weeks.length + 4) + '">Shortlist · the model\'s top targets</td></tr>' +
    m.shortlist.map((p) => gridRow(m, p, 'target')).join('') +
    '</tbody></table></div><p class="small" style="margin:0;color:#4A5878">Each cell: opponent, then the team\'s expected goals for–against. Underlined = bookmaker odds blended in. Tap or hover a cell for details.</p></section></div>' +

    // ---- How it works
    '<div class="panel p-how">' + renderForecasts(ctx) + '<div class="honest"><p><b>What this is.</b> A statistical estimate. Each projection is built from the parts FPL scores: minutes, goals (from expected goals), assists (from expected assists), clean sheets and goals conceded, saves, defensive contributions, bonus and cards. It knows nothing about team news, tactics or a new manager beyond what the FPL data shows.</p>' +
    '<p>' + trackRecord(ctx) + '</p><p>' + esc(ctx.odds.status) + (Object.keys(ctx.odds.goals).length ? ' The odds weightings (' + pct(cfg.odds.matchOddsWeight) + ' match odds, ' + pct(cfg.odds.goalscorerWeight) + ' goalscorer odds) are judgement, not tested on past gameweeks.' : '') + '</p></div>' +
    '<section style="display:flex;flex-direction:column;gap:12px"><div class="sect"><h2>Your squad and the inputs</h2></div><div class="scroll"><table class="mini"><tr><th>Role</th><th>Player</th><th>Club</th><th>Pos</th><th class="num">Price</th><th class="num">Sells for</th>' + INPUT_HEAD + '<th>Next GW points from</th></tr>' + squadRows + '</table></div></section>' +
    '<section><div class="sect"><h2>How the numbers are made</h2></div><ul class="how">' +
    '<li><b>Minutes</b> use recent matches, excluding likely bans. After five starts of 60+ minutes, a single short substitute appearance receives ' + pct(cfg.minutes.cameoWeight) + ' of its usual weight once the player starts and plays 60+ again. Past errors help adjust high starting probabilities, with goalkeepers assessed separately. The current FPL flag applies first. Dated bans and injuries are checked per fixture. An injury return starts at ' + pct(cfg.minutes.returnChance) + ' availability for seven days.</li>' +
    '<li><b>Bonus</b> combines the player’s own record with a fixture estimate weighted at ' + pct(cfg.form.bonusFixtureWeight) + '. The model looks at bonus earned by players in the same position when they score, assist or do neither. For defenders and keepers, clean sheets also matter.</li>' +
    '<li><b>Player rates</b> are built in three layers: ' + (cfg.form.useLastSeason ? 'his record last season (worth ' + cfg.form.lastSeasonWeight + ' matches; the position average for players new to the league), ' : 'the position average (worth ' + cfg.form.averageWeight + ' matches), ') + 'then this season\'s matches, then recent form.</li>' +
    '<li><b>Goals and assists</b>: his rates × usual minutes × how leaky the opponent is × home or away.</li>' +
    '<li><b>Team strength</b>: expected goals in every match this season, ' + pct(cfg.teams.realGoalsWeight) + ' blended with real goals.</li>' +
    '<li><b>Bookmaker odds</b> (when available): match odds blended ' + pct(cfg.odds.matchOddsWeight) + ' into each team\'s expected goals; anytime goalscorer odds, margin removed, blended ' + pct(cfg.odds.goalscorerWeight) + ' into each player\'s goal threat.</li>' +
    '<li><b>Horizon</b>: gameweeks ' + ctx.weeks.map((w) => w.gw).join(', ') + ', weighted ' + ctx.weeks.map((w) => w.weight).join(', ') + '.</li>' +
    '<li><b>Captain</b> uses projected points plus ' + r2(cfg.captain.upsideWeight-1) + ' × (goals, assists and bonus points + ' + cfg.captain.haulWeight + ' × the sum of the 10+ and 15+ probabilities). The actual captain’s unadjusted points count in every scenario. The score distribution combines minutes, Poisson goals, assists, saves and goals against, defensive contributions, cards and bonus. Bonus is more likely with an attacking return or a defensive clean sheet. Double fixtures are treated independently.</li>' +
    '<li><b>Transfers</b> compare shortlists drawn from ' + m.candidates.length + ' regulars by weighted XI, captain and bench gain plus ' + cfg.transfers.moneyValue + ' points per £1m freed (up to £' + r1(cfg.transfers.moneyValueCap) + 'm). A positive player gain is required. Making the same move now must beat waiting by ' + cfg.transfers.rollValue.toFixed(2) + ' points after hits unless at the transfer cap or the end of the horizon.</li>' +
    '<li><b>Chips</b> compare individual dates over the visible horizon using planner points. Chips expiring within it are also tested together, one per week. Longer windows keep reserve thresholds of ' + cfg.chips.tripleCaptainMinPoints + ' for Triple Captain (' + cfg.chips.tripleCaptainDgwMinPoints + ' with doubles expected), ' + cfg.chips.benchBoostMinPoints + ' for Bench Boost, ' + cfg.chips.freeHitMinGain + ' for Free Hit and ' + cfg.chips.wildcardMinGain + ' weighted points for Wildcard. Prices stay fixed and transfer advice moves one week later after a Free Hit if possible.</li>' +
    '<li><b>Selling prices and free transfers</b> aren\'t in the public data: both are worked out from your transfer history.</li></ul></section></div>' +

    '<footer>Generated ' + when(m.generated) + ' from the official FPL data' + (Object.keys(ctx.odds.goals).length ? ' and The Odds API' : '') + '. Projections are estimates.</footer></main>' +
    '<script type="application/json" id="fpl-data">' + jsonForScript(compareData(m)) + '</script><script>' + COMPARE_SCRIPT + '</script>' +
    '</body></html>';
}

// ----------------------------- RUN -------------------------------------------
function seasonOf(boot) {
  const year = new Date(boot.events[0].deadline_time).getUTCFullYear();
  if (!Number.isFinite(year)) throw Error('Cannot identify FPL season.');
  return year;
}

async function run(overrides) {
  const cfg = Object.assign({}, CONFIG, overrides || {});
  for (const key of ['captain','minutes','odds','transfers','chips','form','teams','bench','comparison']) {
    if (overrides?.[key]) cfg[key]={...CONFIG[key],...overrides[key]};
  }
  log('Fetching your team and this season\'s data');
  const base = await fetchBase(cfg.teamId);
  const season = seasonOf(base.boot);
  if (!base.next) {
    const results = await archive(archiveDir, season, base.boot.events, getJson);
    console.log('Season finished. Archived forecast scores:', results);
    return {};
  }
  const squadIds = currentSquad(base, cfg).squadIds;
  if (squadIds.length !== 15 || new Set(squadIds).size !== 15 ||
      squadIds.some(id => !base.boot.elements.some(e => e.id === id && Number.isSafeInteger(e.now_cost))))
    throw Error('Missing or inconsistent squad or prices. Refresh the FPL data.');
  const positions = squadIds.map(id => base.boot.elements.find(e => e.id === id).element_type).sort().join('');
  if (positions !== '112222233333444') throw Error('Invalid squad positions. Refresh the FPL data.');
  const ids = base.boot.elements.filter((e) => e.minutes > 0 || squadIds.includes(e.id)).map((e) => e.id);
  log('\nFetching match histories for ' + ids.length + ' players');
  // Local fixture replays and the automated archive must remain independent
  // of external forecasts. Never send team details to comparison providers.
  const check = cfg.comparison.enabled && !process.env.FPL_API_BASE;
  // Run these downloads alongside the model. Even a slow source must not
  // push a pre-deadline forecast past the archive cut-off.
  const comparison = check ? fetchForecastCheck(base) : null;
  const fetched = await fetchHistories(ids);
  const oddsRaw = await fetchOdds(cfg, base);
  const health = inspectData(base, fetched, ids);
  const affected = squadIds.filter(id => health.issues[id]).map(id => base.boot.elements.find(e => e.id === id).web_name);
  if (affected.length) health.warnings.push('Check ' + affected.join(', ') + ' before acting. Unreliable histories can distort the suggested transfers.');
  const ctx = prepare(base, fetched, oddsRaw, cfg, health);
  const model = analyse(ctx);
  const forecast = snapshot(ctx, model.projected, Date.now());
  ctx.archive = await archive(archiveDir, season, base.boot.events, getJson, forecast);
  console.log(ctx.archive.status);
  ctx.comparison = await comparison;
  return { model, html: renderHtml(model) };
}

async function main() {
  if (typeof fetch !== 'function') {
    console.error('This needs Node.js 18 or newer (you have ' + process.version + '). Get the current LTS from nodejs.org.');
    process.exit(1);
  }
  const fs = require('node:fs');
  const arg = Number(process.argv[2]);
  try {
    if (process.argv.includes('--due')) {
      const { events } = await getJson('bootstrap-static/');
      const next = events.find(e => e.is_next);
      const hours = (Date.parse(next?.deadline_time) - Date.now()) / 36e5;
      const final = events.at(-1);
      const closing = final.finished && Date.now() - Date.parse(final.deadline_time) < 7 * 864e5;
      console.log((hours > 0 && hours <= 12) || closing ? 'yes' : 'no');
      return;
    }
    const archiveOnly = process.argv.includes('--archive-only');
    const { model: m, html } = await run({
      teamId: arg || CONFIG.teamId,
      odds: archiveOnly ? { ...CONFIG.odds, enabled: false } : CONFIG.odds,
      comparison: archiveOnly ? { enabled: false } : CONFIG.comparison,
    });
    if (archiveOnly) return;
    if (!m) return;
    const pages = process.argv.includes('--pages');
    const file = path.join(__dirname, pages ? 'site/index.html' : 'dashboard.html');
    if (pages) {
      const site = path.dirname(file);
      fs.mkdirSync(site, { recursive: true });
      fs.writeFileSync(path.join(site, 'build.json'), JSON.stringify(dashboardBuild(m)));
      fs.copyFileSync(path.join(__dirname, 'apple-touch-icon.png'), path.join(site, 'apple-touch-icon.png'));
    }
    fs.writeFileSync(file, html);
    const c = m.ctx;
    console.log(c.entry.name + ' | Gameweek ' + c.next.id + ' | bank ' + money(c.bank) + ' | free transfers ' + c.freeTransfers);
    console.log('Without a chip · captain ' + m.captain.name + ' (vice ' + m.vice.name + ')');
    const plan = m.pick === 'one' ? m.one : m.pick === 'two' ? m.two : null;
    console.log(plan ? 'Without a chip · transfers ' + plan.moves.map((mv) => mv.out.name + ' -> ' + mv.inn.name).join(', ') : 'Transfers: save it this week');
    console.log('Chip strategy · ' + m.chips.headline + ' (' + m.chips.verdict + ')');
    console.log(c.odds.status);
    if (c.track) console.log('Past gameweeks check: top 20 picks averaged ' + r1(c.track.topAverage) + ' pts v ' + r1(c.track.average) + ' for regular starters');
    console.log('Wrote ' + file);
  } catch (err) {
    console.error('\nCould not build the dashboard: ' + err.message);
    if (err.status === 503) console.error('FPL is usually offline for a while around each deadline while the game updates. Try again later.');
    process.exit(1);
  }
}

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) main();

// For testing only: lets a test script load these functions.
if (typeof module !== 'undefined') module.exports = {
  dashboardBuild, setupUpdates,
  CONFIG, transferTiming, analyse, bestEleven, project, fixturePoints, backtest, squadValue, pointsXI, compareData, captainCompare, fetchBase, fetchHistories, currentSquad, prepare, run, countFreeTransfers, sellPrice, earlierMatches, suspensionMask, playerRates,
  goalsFromMatchOdds, goalsFromScorerOdds, findPlayer, sameTeam, winEdge, chanceOver, captainScore,
  chipAvailability, buildFreeHitSquad, buildWildcardSquad, fastSquadValue, analyseChips, CHIP_KEYS, CHIP_NAMES,
};
