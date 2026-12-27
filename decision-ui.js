'use strict';

// Shared by the static page and the live planner. Comparing another player's
// distribution never changes the captain or any saved transfer.
function captainPanel(order, chip, settings, esc, focus=0) {
  const one = x => x.toFixed(1);
  const pct = p => p>0 && p<.005 ? '&lt;1%' : Math.round(p*100)+'%';
  const c = order[0], vice=order[1], triple=chip==='3xc', factor=triple?3:2;
  const player=order[focus], stats=player.stats;
  const labels=['≤2','3–5','6–9','10–14','15+'];
  const chart = stats.buckets.map((p,i)=>
    '<div><b>'+pct(p)+'</b><div class="hist"><i style="height:'+Math.round(100*p)+'%"></i></div><span>'+labels[i]+'</span></div>').join('');
  const comparison = order.slice(0,4).map((p,i)=>
    '<button type="button" class="cap-row" data-dist="'+i+'" aria-pressed="'+(i===focus)+'">'+
    '<strong>'+esc(p.name)+(i===0?' (C)':i===1?' (V)':'')+'</strong><span>'+one(p.xNext)+'</span>'+
    '<span>'+pct(p.stats.ten)+'</span><span>'+pct(p.stats.fifteen)+'</span><span>'+pct(p.stats.blank)+'</span></button>').join('');
  return '<p class="kicker">'+(triple?'Triple Captain':chip==='freehit'?'Free Hit captain':chip==='wildcard'?'Wildcard captain':'The armband')+' · '+esc(c.club)+'</p><h2>'+esc(c.name)+'</h2>'+
    '<p class="cap-line">'+esc(c.nextOpp)+' · Vice <b>'+esc(vice.name)+'</b></p>'+
    '<div class="cap-metrics"><div><b>'+one(c.xNext)+'</b><span>Expected</span></div>'+
    '<div><b>'+one(factor*c.xNext)+'</b><span>Captain ×'+factor+'</span></div>'+
    '<div><b>'+c.stats.ceiling+'</b><span>90th pct.</span></div></div>'+
    (c.nextFx ? '<p class="cap-caption">Team goals for–against '+esc(c.nextFx.goals)+' · '+pct(c.gaShare)+' of xPts from goals and assists</p>' : '')+
    (c.issue?'<p class="small">'+esc(c.issue)+'</p>':'')+
    '<div class="cap-board"><p class="kicker">Compare captains</p>'+
    '<div class="cap-row cap-label"><span>Player</span><span>xPts</span><span>10+</span><span>15+</span><span>Blank</span></div>'+
    comparison+'<div class="dist-info" aria-live="polite"><p><b>'+esc(player.name)+'</b> · '+esc(player.nextOpp)+'</p>'+
    '<div class="histogram" aria-label="Chance by points scored">'+chart+'</div>'+
    '<p class="cap-detail">Upper estimate <b>'+stats.ceiling+' pts</b> (90th percentile)'+
    (player.range?' · Historical range '+player.range.join(' to '):'')+
    (player.scorerPct?' · Odds to score if playing '+player.scorerPct:'')+'</p></div></div>'+
    '<p class="cap-caption">Select a player to see their score chances before the multiplier. A blank is 2 points or fewer, including no appearance.</p>'+
    '<details class="cap-explain"><summary>How the captain is chosen</summary><p class="small">'+
    (settings.upsideWeight===1?'The starting player with the most expected points wins.':
    'Goals, assists and bonus count ×'+settings.upsideWeight+' for ranking. A higher chance of 10+ or 15+ also helps. Only projected points count towards your total.')+
    ' Estimates include rotation and availability. Actual scores can exceed the upper estimate.</p></details>';
}

function timingPanel(m, signed, esc) {
  const {timing:t}=m.chips;
  if (!t.rows.length) return '';
  const cells=t.rows.map(row=>'<div class="date-row"><strong>'+esc(row.name)+'<small>Expires GW'+row.stop+'</small></strong>'+
    row.scores.filter(Boolean).map(v=>'<div class="date-score'+(row.best===v && v.gain>0?' best-date':'')+'"><small>GW'+v.gw+
      '</small><b>'+signed(v.gain)+'</b></div>').join('')+'</div>').join('');
  const last=m.ctx.weeks.at(-1).gw;
  const load=t.gain>0 && m.ctx.weeks.length<=5 ?
    '<button type="button" class="btn dark" id="apply-timing">Load suggested plan · GW'+m.ctx.next.id+'–'+last+'</button>':'';
  return '<div class="dates"><div class="timing-head"><p class="kicker">Chip gain by gameweek</p>'+load+'</div>'+cells+
    '<p class="timing-note">Each date shows extra points across the plan if used alone. Highlighted dates give the largest gain for each chip.'+
    (load?' Loading replaces the plan through GW'+last+'. Undo restores your edits.':'')+'</p></div>';
}

const css = `
.armband,.xfer,.views,.view{min-width:0;max-width:100%}
.armband h2{font-size:clamp(44px,6vw,74px);overflow-wrap:anywhere;line-height:1.03}
.armband .cap-line{font-size:15px}
.cap-metrics{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:4px 0 8px}
.cap-metrics div{display:flex;flex-direction:column;border-top:1px solid #ffffff80;padding-top:9px}
.cap-metrics b{font:400 36px/1.1 Anton,Impact,sans-serif}
.cap-metrics span,.cap-label{font-size:11px;font-weight:700;letter-spacing:.05em;text-transform:uppercase}
.cap-metrics span{margin-top:5px}
.cap-board{background:#fff;color:#0b1f4d;padding:16px}
.cap-board p.kicker,.timing-head p.kicker{font-size:12px}
.cap-row{display:grid;grid-template-columns:minmax(0,1fr) 13% 13% 13% 15%;align-items:center;text-align:right;width:100%;padding:8px 6px;font-variant-numeric:tabular-nums}
.cap-row>:first-child{text-align:left;overflow-wrap:anywhere}
button.cap-row{border:none;border-top:1px solid #e3e6eb;background:#fff;min-height:44px;font:500 13px Inter,system-ui,sans-serif;color:inherit;cursor:pointer}
button.cap-row[aria-pressed=true]{background:#0b1f4d;color:white;box-shadow:inset 3px 0 #f2c230}
.cap-row:hover:not([aria-pressed=true]){background:#f4f1ea}
.cap-label{font-size:10px;letter-spacing:.02em;color:#495876}
.dist-info{border-top:2px solid #0b1f4d;padding-top:12px;margin-top:5px}
.dist-info p{font-size:13px}
.histogram{display:grid;grid-template-columns:repeat(5,1fr);gap:8px;text-align:center;margin:10px 0;font-size:12px}
.hist{height:68px;background:#f1f3f7;display:flex;align-items:end;margin:4px 0}
.hist i{background:#0b1f4d;width:100%}
.histogram>div:nth-child(n+4) i{background:#0b7956}
.histogram>div:first-child i{background:#b64038}
.armband .cap-detail,.armband .cap-caption,.timing-note{font-size:12px;line-height:1.5}
.cap-detail,.timing-note{color:#4a5878}
.cap-explain{margin:0}
.cap-explain summary:before{content:'＋';margin-right:6px}
.cap-explain[open] summary:before{content:'−'}
.timing-head,.date-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.timing-head{justify-content:space-between}
.dates{display:grid;gap:10px}
.date-row strong{min-width:135px;font-size:14px}
.date-row small{display:block;font-weight:500;font-size:11px}
.date-score{background:#f0f2f7;min-width:65px;text-align:center;padding:6px 16px}
.date-score b{font-size:18px}
.best-date{background:#0b1f4d;color:white;box-shadow:inset 0 -3px #f2c230}
.dates p{margin:0}
.move-edge{display:block;color:#4a5878;margin-top:2px}
.move-timing{background:#f0f2f7;padding:12px;display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:12px 0}
.move-timing small,.move-timing b{display:block}
.move-timing b{font-size:21px}
.move-timing p{grid-column:1/-1;margin:0;font-size:13px}
.nm{overflow-wrap:anywhere}
.planhead .gain{white-space:nowrap}
@media(max-width:640px){
 .armband h2{font-size:clamp(38px,10.8vw,58px)}
 .cap-board{padding:12px 8px}
 button.cap-row{font-size:12px}
 .cap-label{font-size:9px}
 .cap-metrics span{font-size:10px}
 .date-score{padding:6px 10px;min-width:54px}
 .date-row{gap:6px}
 .date-row strong{min-width:110px}
 .planhead .gain{font-size:25px}
 .views>label{padding:0 9px}
 .dates .btn{width:100%}
 .move-timing small{font-size:12px}
}
`;
module.exports={captainPanel,timingPanel,css};
