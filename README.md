# FPL weekly decision tool

No installs beyond Node.js (version 18 or newer). It reads the official
public FPL data for team 5798790 and writes `dashboard.html`.

## Run it

Keep all the JavaScript files beside `run.bat`, including `forecast-check.js` and `forecast-panel.js`. Then either:

- double-click `run.bat` (builds the page and opens it), or
- in a terminal in that folder: `node fpl.js`, then open `dashboard.html`.

It usually takes 10–30 seconds to download match histories for roughly 450 players.
The optional forecast check can take up to 50 seconds in parallel. The dashboard
saves its own forecast before waiting for the check to finish.
Run it after a gameweek has finished and before the next
deadline. Another team: `node fpl.js 1234567`.

If it says FPL returned HTTP 503, the game is updating (usual around deadlines). Try later.

## Running it from your phone (GitHub)

The same script can run on GitHub's servers and publish the dashboard as a web page,
so you don't need the laptop. Publishing and fetching paid odds are manual.

1. On your iPhone, open the GitHub app → your repository → Actions → "Build FPL dashboard"
   → Run workflow (or the same on github.com).
2. Wait about a minute, then open the page: `https://<your-username>.github.io/<repository>/`.
   In Safari, Share → Add to Home Screen gives you an app-style icon for it.
3. If the dashboard is already open, tap **Check for updates** next to the gameweek.
   When a newer build is available, tap **Load update** to open it. The check
   leaves your current view and plan alone. It works even if the gameweek hasn't
   changed. The footer shows when the open dashboard was generated.

Checking reads a small `build.json` file published alongside the page. It uses
no odds credits and never starts a workflow. If the check fails or GitHub is
still deploying, try again shortly. The local `dashboard.html` doesn't show
the button. Run `run.bat` to rebuild that copy.

The odds key is kept in the repository's secrets as `ODDS_API_KEY`; it's never in the
page or the code. The workflow saves `odds-cache.json` in GitHub Actions' private cache,
so running it again within 6 hours for the same gameweek reuses the saved odds (0 extra
credits). Tick **Fetch fresh odds** on the Run workflow screen if you ever want to ignore
the 6-hour cache and pay for fresh odds (about 12 credits). The page is public to anyone
who has the link; it only shows what FPL already makes public about your team.

Local builds keep `forecasts/`, `key.txt`, `odds-cache.json` and `dashboard.html` out of Git.
The workflow restores its own cumulative `fpl-forecasts` artifact from the same branch
and uploads it after each build. The artifact contains player IDs, predictions,
input coverage and final scores. Pages serves the report, its icon and build
details (team ID, season, gameweek and generation time). Each upload
requests 90 days of retention. Download a copy before a long break or if repository
retention is shorter. Local and Actions records are independent.

For automatic pre-deadline snapshots, set the Actions repository variable
`FPL_AUTO_ARCHIVE` to `true` under Settings → Secrets and variables → Actions → Variables.
The scheduled job checks every six hours, runs in the last 12 hours before the
deadline and settles final results during the week after the season ends. It uses
no odds credits and does not publish. A manual build updates the public report.
GitHub may delay scheduled runs. A missed deadline is never backfilled.

## Why a script and not a page that fetches the data itself

The FPL API sends no cross-origin permission header (checked 14 Nov 2026), so a web
page can't fetch the data itself in a browser. A script (on your laptop or on GitHub)
has no such restriction, so it fetches the data and writes a finished page.

## What it fetches

| Endpoint | Used for |
|---|---|
| `bootstrap-static/` | players, prices, injury flags, gameweeks, and FPL's scoring rules |
| `fixtures/` | upcoming fixtures and this season's results |
| `entry/{id}/` | team name, points, rank |
| `entry/{id}/event/{gw}/picks/` | your squad and bank at the last deadline |
| `entry/{id}/history/` and `entry/{id}/transfers/` | free transfers, selling prices, transfers already made |
| `element-summary/{player}/` | each player's matches this season (minutes, xG, xA, saves, defensive actions, bonus) and last season's totals |

## How the scoring works

Each player's projection for a fixture is built from the parts FPL actually scores,
using FPL's own points values (read from the API, so a rule change is picked up):

| Part | How it's estimated |
|---|---|
| Minutes | chance he plays 60+ minutes (2 pts) or 1-59 (1 pt), from recent non-suspended matches (red-card dismissals before 60' and suspended games from red or yellow-card bans are skipped) |
| Goals | his expected goals per 90 x his usual minutes x how leaky the opponent is x home/away |
| Assists | the same with expected assists |
| Clean sheet / goals conceded | from his team's expected goals against in that fixture |
| Saves (keepers) | his saves per 90, scaled by how strong the opponent's attack is |
| Defensive contributions | how often he reaches the 10 (DEF) or 12 (MID/FWD) action threshold in a full game |
| Bonus | a blend of his own bonus history and the bonus expected for his position in this fixture |
| Cards | his yellow-card rate per appearance |

**Minutes and availability.** The minutes model learns how often apparent regulars
miss 60 minutes. At each forecast distance, it compares past predictions with later
results already available. Separate groups cover keepers and outfield players with
80–99% and 100% estimates. A 30-observation prior limits the influence of small samples.
The model adjusts short appearances and expected minutes alongside the 60+ probability.
The squad's 60+ percentage is conditional on fitness. The forecast comparison
includes the chance of missing each fixture.

After five consecutive starts of at least 60 minutes, an isolated substitute
appearance of 1–59 minutes receives a quarter of its usual weight **once the
player has started and played 60+ minutes again**. A new interruption ends
this adjustment. Short starts, repeated benchings and uncertain starting
records keep their usual weight. This affects minutes only. The model cannot
infer the medical reason for an earlier substitution.

The published FPL flag applies to the first fixture. For later fixtures, including
the second leg of a double, the model reads dated bans, ineligibility and expected
injury returns from FPL news. It allows a return on the listed day and assumes at
least 75% availability during the first seven days after an injury return. Up to
four trailing missed games are set aside when estimating the role of a returning
player with a dated absence. Without a return date, doubts of 50% or better clear
after the next gameweek. More serious flags persist. Check these estimates against
team news.

**Player rates come in three layers**, so neither a hot streak nor one bad month fools it:

1. A starting point: his rates last season (worth 15 matches). Players with no Premier
   League minutes last season start from the average for their position (worth 6 matches).
2. This season's matches move him away from that starting point.
3. Recent form moves him again: the latest match counts most, and each one before it
   counts 60% as much as the next. His whole season is worth 6 matches against that.

**Team strength** comes from expected goals for and against in every match this season,
half-blended with real goals, and pulled towards average while few games are played.
FPL's own team-strength numbers are empty this season, so they are not used.

**Bonus** gives equal weight to the player's own layered rate and a fixture
estimate. For each position, earlier 60+ appearances are grouped by goal,
assist without a goal, or neither. Defenders without attacking returns and
keepers are split by clean sheet. Sparse groups are pulled towards the
position average. The fixture estimate weights these groups by this match's
goal, assist and clean-sheet probabilities, including available odds. The same
expected bonus feeds player rankings and captain score distributions.

### Captain selection

The best legal XI is chosen on projected points. Under **Compare captains**, tap any
of the four leading starters to inspect their points distribution before doubling.
A blank means 2 points or fewer, including no appearance. The upper estimate is the
90th percentile. Players can score more.

The model combines discrete probabilities for no appearance, short and long games,
goals, assists, defensive points, clean sheets, goals conceded, saves, cards and
bonus. Higher-scoring outcomes are more likely to receive bonus, while the mean
bonus stays fixed. The calculation sums the possible scores directly, so it is
repeatable. Double fixtures are treated independently. The model omits rare events
such as penalty saves and red cards. Treat small probabilities as estimates.

The ranking adds 0.25 times the sum of attacking points (goals, assists and bonus)
and 5 times the combined probabilities of 10+ and 15+ to expected points. A 15+
score contributes to both thresholds by design. Set **captain.upsideWeight** to 1
for straight expected points or **captain.haulWeight** to 0 for the previous
attacking preference. Every transfer, chip and planner total includes only the
selected captain's actual projected extra points.

### Transfer timing

The search tests singles and pairs from a shortlist of regulars, keeping a few
strong candidates at each price level. It scores the weekly XI, captain, 30% of
outfield bench points and 5% of reserve keeper points. The default five weights
are 1, 0.8, 0.65, 0.5 and 0.4. Freeing cash earns 0.5 points per £1m up to £3m.
The player gain must be positive. The usual minimum net gain is 1.5 points.
The second move must also improve sufficiently on an eligible single. An extra
transfer costs four points.

**Now vs next week** compares making exactly those moves now with waiting one week.
It includes the difference in hits and this week's XI and captain, with prices
fixed. The later squads are identical. A move has to beat waiting by 0.75 points
to justify spending the transfer early. That hurdle drops to zero at the banked
transfer cap and is skipped on a one-week horizon. This preference can favour a
move with a slightly smaller long-term gain. The planner uses plain totals.

### Chip timing

The model reads each active chip window and previous uses from FPL. It shows
individual gains for each eligible date in the forecast horizon. Each comparison
replays the same normal plan, including the recommended transfer or pair, hits
and prices. A Free Hit restores the previous squad and delays the regular move
where possible. A Wildcard keeps the changes. Both preserve banked transfers.

When the expiry falls within the horizon, the model searches dates in combination,
allows one chip per week and maximises net planner points. It can skip a chip that
adds nothing. The best combination may differ from the best standalone dates. Use
**Load suggested plan** to replace the displayed weeks and inspect the moves. Undo
restores the previous plan. Selecting a chip pill only previews the first week.

For windows extending beyond the horizon, the model retains its reserve thresholds
and checks for better dates within view. Triple Captain requires 7 points or 11
when doubles are expected. Bench Boost requires 16 points from four fit reserves.
Free Hit requires 10 extra points. Wildcard requires 18 weighted points and a future
advantage of 4.5 points per week. Squad searches use shortlists and iterative swaps,
so a better squad can exist. Unknown future transfers and price changes are excluded.

### Free Hit budget and bench

The search prioritises XI and captain points, subject to an affordable legal
bench. It then chooses all four reserves together for that XI. First it
maximises the number of outfield substitutes who pass the usual buying checks
and have a positive projection. It then maximises their combined projected
points plus 5% of the reserve keeper's points, breaking ties on money left.
This can leave a non-playing keeper. The preview flags limited keeper cover.
It also shows **bank + actual sales at estimated selling prices − new purchases**.
Retained players cost nothing to keep. Check the figures against FPL if you
made changes after the last deadline.

### Independent forecast check

Under **This week → Chip strategy**, open **Compare points and minutes**.
The check uses the recommended chip or the chip being previewed. It compares
this gameweek alone with normal play, including captain multipliers and hits.
Without a chip recommendation it checks this week's transfers against holding,
or shows the projected total if the advice is to roll. It uses the original
suggested line-ups before any planner edits.

The check flags differences of at least 0.75 points or 15 expected minutes
and highlights disagreements about whether a move gains points. A missing
projection blocks the provider's gain only if the player's multiplier changes.
Blanks score zero. For Free Hit and Wildcard, up to three other candidates
appear if both sources rank them above a same-position starter, or one does
and exceeds the model by at least 0.75 points. These are individual comparisons.
Fitting them may require other transfers.

Normal builds download two public league-wide feeds alongside the FPL histories.
Neither receives your entry ID, team or odds key.

- [FPL Wildcard](https://fplwildcard.com/projections/) supplies points and
  minutes. A row must match the FPL ID, name, club, position and fixtures.
- [Inside Fantasy](https://insidefantasy.com/projections) supplies points.
  Its CSV has no IDs, so duplicate or ambiguous names are skipped.

Both feeds must cover the upcoming gameweek. The build checks HTTP dates
against a 48-hour window when available and requires a date for the CSV.
Only a supplied Last-Modified time is displayed. Delivery time alone cannot
establish when a projection was made. Each feed can fail independently.
These figures never affect optimisation, historical replay or saved forecasts.
Set `comparison.enabled` to `false` to skip both downloads. They are also
skipped by `--archive-only` and when `FPL_API_BASE` is set.

## The page

Four tabs

- **This week**: the **Chip strategy** box (with a soft recommendation banner and clickable
  pills for every available chip — already-used chips are greyed out), the captain pick,
  the recommended transfers (with buttons for Best overall, GKP, DEF, MID and FWD, each
  with a "Why, and the inputs" drop-down) and your eleven on a pitch with the bench.
  Click any available chip pill to inspect its recommended target or full 15-man squad and
  update the pitch and armband in the browser; tap **Lock in** on any transfer (or in
  "Compare a transfer") to update the starting eleven, bench, armband and bank right in
  the browser without re-running the script. Both are remembered in your browser for the
  next deadline. **Undo** restores the previous plan and **Reset GW** clears the first week.
  A recommended pair is applied together. A Free Hit or Wildcard button loads its latest
  squad in place of this week's moves, even if the chip is already selected. Selecting
  the chip in Planner keeps your own moves.
  An untouched preview follows new builds in the same gameweek when the whole plan
  remains legal. Undo restores the previous valid squad. Manual edits and older saves
  without a record of their origin stay separate. If the pitch differs from the
  current model draft, **Load latest Free Hit draft** or **Load latest Wildcard draft**
  replaces just this week's moves. The figures in Chip strategy describe the model draft.
- **Planner** compares holding, buying now, rolling then buying next week and your
  own sequence over three, four or five weeks (fewer near GW38). The first three
  scenarios use no chips. Pick an outgoing and incoming player, then use **Compare
  this move now vs later** to change the benchmark. Use a replacement button to
  start from a preset, or select a week and **Add move**. For a jointly funded or
  cross-club pair, choose **Pair with another move** before selecting the second
  swap. Preview the bank, remaining transfers, hit and net points before saving.
  Inspect the XI, bench and opponents under each week. Removing a move that breaks
  a later week is blocked until you edit the dependent week. Shortening the horizon
  hides later moves and preserves them. **Reset plan** clears the whole sequence.
- **Fixtures & targets**: a heat map of your squad and the model's shortlist over the next five
  gameweeks (blue = easier, orange = harder; each cell shows the team's expected goals
  for–against). Above it, "Compare a transfer": pick anyone in your squad and any regular
  starter in the game, and it shows their fixtures side by side, the difference in their
  projections and your bank afterwards (plus a **Lock in this transfer** button). It warns
  about mismatched positions or a fourth player from one club. That figure compares the two
  players' own projections only; the recommendations on the first tab also count bench and
  captaincy effects.
- **How it works**: the full inputs for every squad player, the track record, the odds status
  and how the numbers are made.

The planner saves locally by browser, team and season. It migrates old locks,
checks every transaction against refreshed players, positions, prices, club limits,
transfer limits and chip windows, and explains any discarded changes. After a deadline
it drops elapsed weeks and checks future moves against the actual new squad.
The last 30 edits are undoable within the current gameweek. Plans never send transfers to FPL.

Planner scores are straight sums of projected XI points plus captain extras, Bench
Boost if selected, and deductions for pending and planned hits. Blanks contribute zero
and every fixture in a double counts. Today's prices are held constant, including the
purchase price on a buyback. No auto-subs or unconfirmed rearrangements are assumed.
A Free Hit restores the prior squad and bank for the next week. A Wildcard carries the
changes forward. Both preserve banked transfers. The advice on This week uses the
original squad and its own weighted objective, which also rewards bench depth and cash.

The page works on a phone. Wide tables scroll sideways with names pinned.

## Bookmaker odds

If The Odds API key is set (the `ODDS_API_KEY` environment variable, or `key.txt` next to
`fpl.js`), each run also uses bookmaker prices:

- **Match odds** (UK bookmakers, all upcoming games, about 2 credits): the win/draw/loss and
  over/under 2.5 prices, with the bookmaker margin removed and averaged across bookmakers,
  are turned into each team's expected goals. These are blended 75% with the model's own
  figure, which then drives clean sheets, goals conceded, and how easy the fixture is to
  attack. Fixtures using odds are underlined on the page; hover to see bookmaker v model.
- **Anytime goalscorer odds** (US bookmakers, the only ones this service has for player
  odds; next gameweek only, about 1 credit per match): each player's chance of scoring
  becomes his expected goals if he plays. The bookmaker margin is removed by scaling each
  team's players so that, allowing for who usually plays, they add up to the team's
  expected goals. This is blended 50% with his own expected goals. The squad table shows
  "Odds: scores X% if he plays".

If the month's credits run out, or the odds service is down, the run carries on with the
model alone and the page says why under How it works. Credits reset at the start of your
next monthly cycle.

Goalscorer odds usually appear only a few days before kick-off, so run the tool again
closer to the deadline. Odds are saved in `odds-cache.json` and reused for 6 hours, so
running it twice in an afternoon costs nothing extra. A normal week costs about 12 credits
of the 500 free each month; the page shows how many are left.

The two blend weights (`odds.matchOddsWeight`, `odds.goalscorerWeight`) are judgement:
testing them on past gameweeks would need historical odds, which cost extra. Set either to
0 to switch that part off. If a bookmaker name can't be matched to an FPL player, the page
lists it.

## Forecast reliability

Each build checks for missing, incomplete and potentially stale histories and skips
unfinished fixtures. The page flags stale snapshots (24 hours by default), expired
odds and deadlines, and missing or unassigned fixtures. An asterisk in the planner
marks a risk explained in the preview. The captain and squad inputs show typical
single-fixture score ranges using the 10th and 90th percentiles of historical
replay errors, grouped by position and projected whole-point band. With fewer than
50 comparisons the estimate falls back to the whole position, then no range.
These are historical spreads, with no guarantee of future coverage.

Before the deadline, the first forecast for each model and odds combination is
saved twice if the tool runs in both windows. The first **early** build and the
first **close** build in the final six hours are stored separately. Both are
immutable. Existing archives remain readable. If bookmaker inputs are available,
the build also forecasts the affected players without prices, using identical
inputs otherwise. The record compares the two on exactly those same players.
This comparison uses no additional odds credits.

Run `node fpl.js --archive-only` for a local snapshot and scoring without paid odds
or a dashboard rewrite. Set `FPL_ARCHIVE_DIR` to change the storage location.
The version includes `CONFIG.modelVersion`, a fingerprint of prediction settings
and scoring, plus match and scorer suffixes for the markets used. Bump `modelVersion`
when changing prediction logic. Players with unreliable or absent match histories
are omitted from the archive. Blank weeks are included.

After the gameweek is final, the next build checks `event/{gw}/live/` for actual
player totals and saves them separately. Missing scores are excluded and retried.
**How it works → Forecast record** shows errors per week and model, sample sizes,
and mean absolute error across all scored player-weeks. Lower MAE and RMSE are
better. Positive bias means predictions were too high. The form baseline uses
the same players' last five match scores averaged and multiplied by fixtures
scheduled at forecast time. Compare multiple weeks and check the sample sizes
before interpreting differences as improvements.

Run `node --test` for the offline model, planner, chip and forecast tests.

## Historical replay

Every run replays this season's finished gameweeks (from gameweek 4), projecting each
one from earlier match history. This retrospective check appears separately under How it works.

In a replay of 2026/27 GW4–16, the 2,412 regular-starter performances had these
results. The five-week comparison used 1,719 overlapping windows beginning GW4–12.
Both versions used earlier match results without historical injury flags or odds.

| Measure | v1 | v2 |
|---|---:|---:|
| Single-fixture mean absolute error | 2.41 | 2.35 |
| Actual points for weekly top 20 | 4.83 | 4.75 |
| Weighted five-week mean absolute error | 4.82 | 4.67 |
| Weighted five-week top 20 forecast | 16.66 | 14.78 |
| Weighted five-week top 20 actual | 13.15 | 13.35 |

This sample informed development. The replay is retrospective and windows overlap.
The prospective forecast record is the better way to judge new settings over time.
The page also reports how often 10+ and 15+ scores occurred against estimates.

The v3 replay covered 2,583 regular-starter performances in 2026/27 GW4–17.
On this same sample without historical odds or injury flags, mean absolute
error was 2.342 for v2 and 2.341 for v3. Actual points for the weekly top 20
averaged 4.69 and 4.73 respectively. The difference is small. This check
does not establish that v3 will outperform v2 in future weeks.

## What to distrust

- It knows nothing about team news, tactics, penalty takers changing or a new manager
  beyond what the FPL data shows. Ten matches is still a small sample.
- Players new to the Premier League start from the position average.
- **Free transfers** are not in the public data. They are replayed from your history
  (1 a week, roll to 5, Wildcard and Free Hit weeks keep the count unchanged).
- **Selling prices** are worked out from what you paid (half of any rise, rounded down).
- **Pending chip activation**: if you have already activated a chip on the FPL site for
  the upcoming deadline, the public API does not expose it until after the deadline.
- If any of these disagree with the FPL site, set `freeTransfersOverride`,
  `bankOverride` or `chipsOverride`.

## Tuning

Edit the `CONFIG` block at the top of `fpl.js`, save, then run again. The replay figures update too.

| Setting | Effect |
|---|---|
| `horizonWeights` | how many gameweeks ahead and how much each counts. `[1]` = next gameweek only |
| `minutes.enabled` | use rolling corrections to high starting estimates |
| `minutes.prior` | observations of zero error added per role and lead time |
| `minutes.returnChance` | minimum availability for the first week after a dated injury return |
| `minutes.cameoWeight` | weight for one isolated short substitute appearance after a confirmed return (1 disables the adjustment) |
| `comparison.enabled` | fetch independent current-gameweek forecasts for the chip panel |
| `comparison.pointsGap` / `comparison.minutesGap` | minimum absolute difference for a points or minutes warning |
| `closeHours` | length of the separate pre-deadline forecast window in hours |
| `form.decay` | lower reacts faster to recent form; 1 treats every match the same |
| `form.seasonWeight` | higher trusts his whole season over his last few games |
| `form.bonusFixtureWeight` | share of bonus based on likely outcomes in the fixture (0 uses only personal form) |
| `form.lastSeasonWeight` | higher trusts last season more |
| `form.averageWeight` | for players new to the league: how strongly they start at the position average |
| `form.useLastSeason` | `false` ignores last season entirely |
| `teams.realGoalsWeight` | 0 = team strength purely from expected goals, 1 = purely real goals |
| `teams.homeAdvantage` | 1.1 = home teams 10% better |
| `teams.fixtureStrength` | 0 ignores who the opponent is, 1 takes it at face value |
| `bench.outfieldWeight` | how much bench quality matters. Raise for a stronger bench, 0.1 for a typical approach |
| `captain.upsideWeight` | multiplier on goals, assists and bonus when ranking captain candidates (1 = plain expected points) |
| `captain.haulWeight` | extra ranking weight for 10+ and 15+ outcomes inside the upside adjustment |
| `transfers.rollValue` | minimum net advantage over delaying the same move by one week |
| `transfers.minStartChance` | the "regular starter" bar for buys |
| `transfers.minGain` | how big a gain justifies using a transfer |
| `transfers.moneyValue` | points credited per £1m of extra bank freed over the horizon (0 = ignore bank freed) |
| `transfers.moneyValueCap` | maximum extra £m freed that earns credit, so hoarding cash can't win |
| `transfers.minPlayerGain` | minimum player-projection gain required so a move is never recommended purely for cash |
| `transfers.defaultView` | which transfer view the page opens on: `ALL`, `GKP`, `DEF`, `MID`, `FWD` |
| `chips.tripleCaptainMinPoints` | plain expected points bar for Triple Captain when no DGWs are expected before expiry |
| `chips.tripleCaptainDgwMinPoints` | plain expected points bar for Triple Captain while DGWs are scheduled or expected |
| `chips.timingMargin` | delay a chip if a later opportunity is this much better while expiry is outside the horizon |
| `chips.assumeDgwUntilGw` | hold out for the DGW Triple Captain bar up to this GW in Set 2 even before DGWs are confirmed |
| `chips.benchBoostMinPoints` | combined expected points across 4 fit bench players to recommend Bench Boost |
| `chips.freeHitMinGain` | 1-week XI + captain gain required to recommend Free Hit |
| `chips.wildcardMinGain` | 5-gameweek weighted squad-value gain required to recommend Wildcard |
| `chips.wildcardMinFuturePerGw` | per-GW gain across `GW+1..GW+4` separating Wildcard from Free Hit |
| `chips.poolDepth` | candidates kept per position and price level for Wildcard/Free Hit builders |
| `odds.matchOddsWeight` | share of each team's expected goals taken from match odds (0 = off) |
| `odds.goalscorerWeight` | share of each player's goal threat taken from goalscorer odds (0 = off) |
| `odds.cacheHours` | how long fetched odds are reused before paying for fresh ones |
| `lowStartFlag` | when your own players get a "not a reliable starter" warning |
