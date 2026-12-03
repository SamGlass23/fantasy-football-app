# Fantasy Football Assistant

Connect your fantasy football team, see one blended projection from several sites, and get lineup, waiver-wire and trade recommendations.

## Run it

Requires Node.js 18+ (no `npm install` needed — there are no dependencies).

```
npm start
```

Open http://localhost:3000. The first start downloads Sleeper's player database (~15 MB, cached for a day in `data/`).

Run the tests with `npm test`.

## Accounts

The first time you open the app, create an account (username + password, 8+ characters). Every team you add is saved to your account, so it is there the next time you log in, and other accounts on the same server can't see it. Use **Log out** in the top bar to switch accounts.

- Passwords are hashed with scrypt and a random salt; the plain password is never stored (`data/users.json`).
- Logins last 30 days, in an HttpOnly cookie. Only a hash of each session token is saved (`data/sessions.json`).
- After 5 wrong passwords for a username, logins for it pause for a minute.
- Teams saved before accounts existed go to the first account created.

## Connecting a team

| Source | What you need | Notes |
|---|---|---|
| **Manual** | Nothing | Type a team name, then search and add players. Set lineup slots (QB/RB/WR/TE/FLEX/SFLEX/K/DEF) and bench size. |
| **Sleeper** | Your Sleeper username | Fully public API. Pick the league; your roster is detected automatically. |
| **ESPN** | League ID (from the league URL) | Public leagues work as-is. Private leagues also need your `espn_s2` and `SWID` cookies from espn.com (stored only in `data/teams.json` on your computer). |

Linked leagues can be re-synced any time with **↻ Sync league**. The app only reads from these sites; it never makes moves on your behalf.

## How projections are blended

For the selected week, the server pulls:

- **Sleeper** weekly and season projections (PPR, half-PPR and standard).
- **ESPN** weekly and season projections from ESPN's default PPR scoring; half-PPR and standard are derived by subtracting projected receptions.
- **CBS Sports** weekly projections, read from the public tables at cbssports.com/fantasy/football/stats (CBS has no public projections API). CBS publishes PPR and non-PPR; half-PPR is their average. CBS only covers the current week and the weeks it has already projected, so past weeks and far-off weeks blend Sleeper + ESPN only.

All players are matched onto Sleeper player IDs (by site ID when available, otherwise name + position + team). The **Projection** column is a weighted average of every source that has a number for the player (weights in `SOURCE_WEIGHTS`, `src/projections.js`). Hover over a projection to see how far apart the sites are.

## Rankings page (`src/rankings.js`)

Pick a week and a position (QB, RB, WR, TE, FLEX, K, DEF):

- **Past weeks** rank players by the fantasy points they actually scored (from Sleeper's stat feed), next to what they were projected and where they were projected to rank, plus the week's top scorer, biggest surprise and biggest bust.
- **This week and future weeks** rank players by the blended Sleeper + ESPN + CBS projection and list the teams on bye.

Players on your selected team are highlighted. For linked leagues you can show only players who are still available.

## How recommendations work (`src/recommend.js`)

- **Recommended lineup** — fills each slot with the highest-projected eligible player, most restrictive slots first, then FLEX/superflex. Players listed Out/IR/Suspended count as 0. For linked leagues, the lineup you currently have set is compared to the best one ("Start A over B: +X pts").
- **Waiver pickups** — every unrostered player in your league (or the whole pool for manual teams) is tested against every possible drop from your bench. Ranked by points added to this week's lineup, with rest-of-season value as a tiebreaker.
- **Trade ideas** — in a linked league, every 1-for-1 and 2-for-1 swap with every other team is simulated. A trade is suggested only if it improves your lineup's rest-of-season value, doesn't make your partner's lineup worse, and is roughly fair by value over replacement. Manual teams get fair-value trade *targets* instead (there are no opponents to simulate).
- **Position grades** — your starters at each position ranked against every team in the league (or against an average 12-team starter for manual teams).

## Project layout

```
server.js               HTTP server + JSON API (no framework)
src/players.js          Sleeper player DB, cross-site player matching, search
src/projections.js      Sleeper + ESPN + CBS projection fetch, blending
src/providers/*.js      Sleeper / ESPN league import
src/recommend.js        Lineup, waiver, trade, grade logic
src/teams.js            Saved teams (data/teams.json, per account) and dashboard builder
src/auth.js             Accounts, password hashing, login sessions
public/                 Dashboard UI (index.html, app.js, styles.css)
test/                   Unit tests (recommendation engine, account helpers)
```

## Limitations

- Sleeper and ESPN endpoints used here are unofficial and can change without notice. CBS projections are read from its web pages, so a CBS redesign can break that source (the app then blends the other two).
- CBS leagues can't be linked: CBS has no supported API for reading leagues. Add a CBS roster with the Manual tab.
- Trade value uses a mix of this week's projection and season-long per-game projection; it does not yet account for schedule or bye weeks.
