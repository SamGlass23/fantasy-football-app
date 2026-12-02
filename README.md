# Fantasy Football Assistant

Connect your fantasy football team, see one blended projection from several sites, and get lineup, waiver-wire and trade recommendations.

## Run it

Requires Node.js 18+ (no `npm install` needed — there are no dependencies).

```
npm start
```

Open http://localhost:3000. The first start downloads Sleeper's player database (~15 MB, cached for a day in `data/`).

Run the recommendation-engine tests with `npm test`.

## Connecting a team

| Source | What you need | Notes |
|---|---|---|
| **Manual** | Nothing | Type a team name, then search and add players. Set lineup slots (QB/RB/WR/TE/FLEX/SFLEX/K/DEF) and bench size. |
| **Sleeper** | Your Sleeper username | Fully public API. Pick the league; your roster is detected automatically. |
| **ESPN** | League ID (from the league URL) | Public leagues work as-is. Private leagues also need your `espn_s2` and `SWID` cookies from espn.com (stored only in `data/teams.json` on your computer). |
| **Yahoo** | A free Yahoo developer app | Copy `.env.example` to `.env`, add `YAHOO_CLIENT_ID`/`YAHOO_CLIENT_SECRET`, restart, then authorize in the Yahoo tab and paste the code Yahoo gives you. |

Linked leagues can be re-synced any time with **↻ Sync league**. The app only reads from these sites; it never makes moves on your behalf.

## How projections are blended

For the selected week, the server pulls:

- **Sleeper** weekly and season projections (PPR, half-PPR and standard).
- **ESPN** weekly and season projections from ESPN's default PPR scoring; half-PPR and standard are derived by subtracting projected receptions.
- **Yahoo** (beta): Yahoo does not publish projections through a documented public API. For teams in a linked Yahoo league the app *tries* Yahoo's `projected_week` stats for rostered players. If Yahoo refuses, the source pill shows "unavailable" and the blend uses the other sites.

All players are matched onto Sleeper player IDs (by site ID when available, otherwise name + position + team). The **Blended** projection is a weighted average of every source that has a number for the player (weights in `SOURCE_WEIGHTS`, `src/projections.js`). The dashboard also shows the spread between sites as a confidence rating — a wide spread means the sites disagree, so check the news.

## How recommendations work (`src/recommend.js`)

- **Recommended lineup** — fills each slot with the highest-projected eligible player, most restrictive slots first, then FLEX/superflex. Players listed Out/IR/Suspended count as 0. For linked leagues, the lineup you currently have set is compared to the best one ("Start A over B: +X pts").
- **Waiver pickups** — every unrostered player in your league (or the whole pool for manual teams) is tested against every possible drop from your bench. Ranked by points added to this week's lineup, with rest-of-season value as a tiebreaker.
- **Trade ideas** — in a linked league, every 1-for-1 and 2-for-1 swap with every other team is simulated. A trade is suggested only if it improves your lineup's rest-of-season value, doesn't make your partner's lineup worse, and is roughly fair by value over replacement. Manual teams get fair-value trade *targets* instead (there are no opponents to simulate).
- **Position grades** — your starters at each position ranked against every team in the league (or against an average 12-team starter for manual teams).

## Project layout

```
server.js               HTTP server + JSON API (no framework)
src/players.js          Sleeper player DB, cross-site player matching, search
src/projections.js      Sleeper + ESPN projection fetch, blending
src/providers/*.js      Sleeper / ESPN / Yahoo league import
src/recommend.js        Lineup, waiver, trade, grade logic
src/teams.js            Saved teams (data/teams.json) and dashboard builder
public/                 Dashboard UI (index.html, app.js, styles.css)
test/                   Unit tests for the recommendation engine
```

## Limitations

- Sleeper and ESPN endpoints used here are unofficial and can change without notice.
- Trade value uses a mix of this week's projection and season-long per-game projection; it does not yet account for schedule or bye weeks.
- Yahoo projections are experimental (see above).
