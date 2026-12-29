'use strict';

// Estimate minutes using only observations that had settled before the forecast.
// Each rolling origin contributes its errors at +1, +2, ... fixtures separately.
// Use the high-confidence bands where the original model was overconfident.
// Keepers are much less likely to rotate and have their own observations.
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
function minuteBand(pos, rates) {
  if (rates.p60 < .8) return null;
  return (pos === 'GKP' ? 'keeper' : 'outfield') + (rates.p60 >= .999999 ? '-full' : '-likely');
}

function minutesModel(settings) {
  const cells = new Map();
  function observe(pos, rates, ahead, match) {
    const band = minuteBand(pos, rates);
    if (!band) return;
    const key = band + ahead;
    const cell = cells.get(key) || { n: 0, full: 0, short: 0, time: 0 };
    cell.n++;
    cell.full += Number(match.minutes >= 60) - rates.p60;
    cell.short += Number(match.minutes > 0 && match.minutes < 60) - rates.pShort;
    cell.time += Math.min(90, match.minutes) / 90 - rates.mins90;
    cells.set(key, cell);
  }
  function adjust(pos, rates, ahead) {
    const band = minuteBand(pos, rates);
    if (!band || !settings.enabled) return rates;
    // Back off to the nearest shorter lead when the season has just begun.
    let cell;
    for (let h = ahead; h >= 0 && !cell; h--) cell = cells.get(band + h);
    if (!cell) return rates;
    const divisor = cell.n + settings.prior;
    const p60 = clamp(rates.p60 + cell.full / divisor, 0, 1);
    const pShort = clamp(rates.pShort + cell.short / divisor, 0, 1 - p60);
    const mins90 = clamp(rates.mins90 + cell.time / divisor,
      (60*p60 + pShort)/90, p60 + 59*pShort/90);
    return { ...rates, p60, pShort, mins90, pPlay: p60 + pShort };
  }
  return { observe, adjust };
}

// FPL bulletins use English dates without a year. Resolve Dec/Jan across seasons
// against the forecast deadline, never against the computer's current year.
function returnDate(news, deadline) {
  const match = /(?:expected back|suspended until)\s+(\d{1,2})\s+([a-z]{3})[a-z]*\b/i.exec(news || '');
  if (!match || !Number.isFinite(Date.parse(deadline))) return null;
  const month = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ').indexOf(match[2].toLowerCase());
  const date = new Date(deadline), day = Number(match[1]);
  const year = date.getUTCFullYear() + Number(date.getUTCMonth() - month > 6) - Number(month - date.getUTCMonth() > 6);
  const stamp = new Date(Date.UTC(year, month, day));
  return month < 0 || stamp.getUTCDate() !== day ? null : stamp.toISOString().slice(0,10);
}

function fixtureAvailability(player, flag, back, kickoff, index, settings, leg = 0) {
  const day = kickoff?.slice(0,10);
  if (player.status === 'u') return 0;
  // The published next-round flag has priority for the first fixture.
  // A dated return between the legs of a double can still open the second.
  if (index === 0 && !leg) return flag;
  if (back && day) {
    if (day < back) return 0;
    if (player.status === 's' || player.status === 'n' || /ineligible/i.test(player.news)) return 1;
    if (player.status === 'i' || player.status === 'd') {
      const days = (Date.parse(day) - Date.parse(back)) / 86400000;
      return Math.max(flag, days < 7 ? settings.returnChance : 1);
    }
  }
  return index > 0 && flag >= .5 ? 1 : flag;
}

// A deterministic simulation by discrete convolution. One mass function per
// fixture, then sum independent fixtures for doubles. No sampling noise.
function add(map, score, mass) {
  if (mass > 0) map.set(score, (map.get(score) || 0) + mass);
}
function convolve(a, b) {
  const out = new Map();
  for (const [x,p] of a) for (const [y,q] of b) add(out, x+y, p*q);
  return out;
}
function poisson(mean, score) {
  const result = new Map();
  let p = Math.exp(-mean), left = 1;
  for (let i=0; i<80; i++) {
    if (left - p < 1e-11 || i === 79) { add(result, score(i), left); break; }
    add(result, score(i), p);
    left -= p;
    p *= mean / (i+1);
  }
  return result;
}
const binary = (chance, value) => value === 0 ? new Map([[0,1]]) :
  new Map([[0, 1-clamp(chance,0,1)], [value,clamp(chance,0,1)]]);

// Bonus is concentrated in good performances. Weight outcomes using their
// non-appearance points, including keeper saves. Scale to the player's
// fixture projection, redistributing any excess beyond the 3-point maximum.
function addBonus(scores, mean) {
  if (mean<=0) return scores;
  const events = [...scores].map(([points,mass])=>({
    points, mass, weight:(1+Math.max(0,points))**2,
  }));
  let remaining = Math.min(3,mean);
  const out = new Map();
  events.sort((a,b)=>b.weight-a.weight);
  let scale;
  for (let i=0;i<events.length;i++) {
    const {points,mass,weight}=events[i];
    if (scale===undefined) {
      const total=events.slice(i).reduce((s,e)=>s+e.mass*e.weight,0);
      scale=remaining/total;
    }
    if (scale*weight>=3) {
      add(out,points+3,mass);
      remaining-=3*mass;
      scale=undefined;
    } else {
      const p=clamp(scale*weight/3,0,1), q=1-p;
      add(out,points,mass*q**3);
      add(out,points+1,mass*3*p*q*q);
      add(out,points+2,mass*3*p*p*q);
      add(out,points+3,mass*p**3);
    }
  }
  return out;
}
function playTime(r) {
  const shortTime = r.pShort ? clamp((r.mins90 - r.p60*.93)/r.pShort, 1/90, 59/90) : 0;
  const fullTime = r.p60 ? clamp((r.mins90 - r.pShort*shortTime)/r.p60, 2/3, 1) : 0;
  return { fullTime, shortTime };
}

function fixtureDistribution(r, pos, sc, look, parts, availability) {
  const play = availability * r.pPlay;
  const result = new Map([[0,1-play]]);
  if (!play) return result;
  const goals = parts.goals / sc.goals_scored[pos];
  const assists = parts.assists / sc.assists;
  const keeper = pos === 'GKP';
  const cards = binary(r.yellowRate, sc.yellow_cards);
  const fullShare = r.p60 / r.pPlay;
  const { fullTime, shortTime } = playTime(r);
  const exposure = r.p60*fullTime + r.pShort*shortTime;
  for (const full of [true,false]) {
    const prob = play * (full ? fullShare : 1-fullShare);
    if (prob <= 0) continue;
    const time = full ? fullTime : shortTime;
    const scale = exposure ? time/exposure : 0;
    const attack = convolve(poisson(goals*scale, n=>n*sc.goals_scored[pos]),
      poisson(assists*scale, n=>n*sc.assists));
    const defence = full ? poisson(look.goalsAgainst,
      n => n === 0 ? sc.clean_sheets[pos] : Math.floor(n/2)*sc.goals_conceded[pos]) : new Map([[0,1]]);
    let scores=convolve(attack,defence);
    if (keeper) scores=convolve(scores,poisson(r.saves90*time*look.pressureFactor, n=>Math.floor(n/3)*sc.saves));
    if (full) {
      scores=convolve(scores,binary(r.dcRate,sc.defensive_contribution[pos]));
      // The full-appearance branch already accounts for the chance of 60+ minutes.
      scores=addBonus(scores,parts.bonus / r.p60);
    }
    const app = full ? sc.long_play : sc.short_play;
    for (const [s,p] of convolve(scores,cards)) add(result,s+app,p*prob);
  }
  return result;
}

function distributionStats(dist) {
  let mean=0, ten=0, fifteen=0, blank=0, cdf=0, ceiling=null;
  const buckets=[0,0,0,0,0];
  for (const [s,p] of [...dist].sort((a,b)=>a[0]-b[0])) {
    mean += s*p;
    if (s<=2) blank+=p;
    if (s>=10) ten+=p;
    if (s>=15) fifteen+=p;
    cdf+=p;
    if (ceiling===null && cdf>=.9) ceiling=s;
    buckets[s<=2 ? 0 : s<6 ? 1 : s<10 ? 2 : s<15 ? 3 : 4]+=p;
  }
  return { mean, ten, fifteen, blank, ceiling, buckets };
}

function rankScore(x, attacking, dist, settings) {
  // This is a preference, never credited as extra FPL points.
  return x + (settings.upsideWeight-1)*(attacking + settings.haulWeight*(dist.ten + dist.fifteen));
}

module.exports = { playTime, minutesModel, returnDate, fixtureAvailability, convolve,
  fixtureDistribution, distributionStats, rankScore };
