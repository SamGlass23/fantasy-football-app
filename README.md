# Fantasy Football Assistant

Connect your fantasy football team, see one blended projection from several sites, and get lineup, waiver-wire and trade recommendations.

## Run it

Requires Node.js 18+ (no `npm install` needed — there are no dependencies).

```
npm start
```

Before the first run, set up Supabase (below). Then open http://localhost:3000. The first start downloads Sleeper's player database (~15 MB, cached for a day in `data/`).

Run the tests with `npm test`.

## Set up Supabase (accounts and saved teams)

Accounts and saved teams are stored in [Supabase](https://supabase.com) (free tier is enough). Until it is set up, the app shows a "Connect Supabase" screen.

1. **Create a project.** Sign in at supabase.com → **New project**. Pick any name, set a database password (you won't need it in this app), and choose a region near you.
2. **Create the teams table.** In the project, open **SQL Editor** → **New query**, paste the contents of [`supabase/schema.sql`](supabase/schema.sql), and click **Run**. It creates a `teams` table with Row Level Security, so each account can only ever see its own teams.
3. **Copy your keys.** Click **Connect** at the top of the project (or **Project Settings → API Keys**). Copy the **Project URL** and the **publishable key** (`sb_publishable_…`; older projects call it the `anon` key). Never use the **secret** / `service_role` key here.
4. **Add them to the app.** Copy `.env.example` to `.env` in this folder and fill in:
   ```
   SUPABASE_URL=https://your-project-ref.supabase.co
   SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
   ```
   `.env` is in `.gitignore`, so it is never committed.
5. **Point email links at the app.** **Authentication → URL Configuration**: set **Site URL** to `http://localhost:3000` (or wherever the app runs) and add the same address under **Redirect URLs**. Confirmation and password-reset emails send people back here.
6. Restart the app (`npm start`) and create your account.

**Email confirmation.** Supabase asks new accounts to confirm their email by default; the app tells people to check their inbox and logs them in when they open the link. Supabase's built-in email sender only allows a few emails per hour, which is fine for trying the app. To skip confirmation while testing, turn off **Authentication → Sign In / Providers → Email → Confirm email**. For real use, add your own email provider under **Authentication → Emails → SMTP Settings**.

## Deploy on Vercel

Vercel runs `server.js` as a Node server: it calls the request handler `server.js` exports (the same code `npm start` runs), and serves the files in `public/` from its CDN.

1. In Vercel, **Add New → Project** and import this GitHub repo. Set **Framework Preset** to **Node** and leave Build Command, Output Directory and Root Directory empty (no overrides).
2. **Settings → Environment Variables:** add `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` (same values as your `.env`, which is never uploaded) for Production and Preview. **Redeploy** afterwards (Deployments → ⋯ → Redeploy): variables only apply to new deployments.
3. **In Supabase → Authentication → URL Configuration:** set **Site URL** to your Vercel address (e.g. `https://your-app.vercel.app`) and add it under **Redirect URLs**, alongside `http://localhost:3000` if you also run the app locally. Otherwise signup-confirmation and password-reset emails send people to the wrong place.
4. Open the main `….vercel.app` address from the project's **Domains**. Other deployment addresses are protected by Vercel's login by default (**Settings → Deployment Protection**).

**Keeping Supabase awake.** Free Supabase projects pause after about a week with no activity. `vercel.json` schedules a Vercel Cron Job that calls `/api/keepalive` once a day (15:00 UTC); that route sends one query to the database (it reads nothing, since Row Level Security refuses logged-out requests), which counts as activity. Runs appear under the Vercel project's **Settings → Cron Jobs**. To stop it, delete the `crons` entry from `vercel.json` and push.

On Vercel the player and projection caches live in `/tmp` and reset when the function goes idle, so the first request after a quiet spell takes 10–20 seconds while the app re-downloads them.

## Accounts

- Sign up and log in with an email and password (8+ characters). **Forgot password?** emails a reset link.
- Supabase Auth stores and checks passwords; this app never stores them. The server keeps your Supabase login tokens in HttpOnly cookies (page scripts can't read them) and renews them automatically, so you stay logged in for up to 30 days.
- Every team is a row in the Supabase `teams` table owned by your account. The server talks to Supabase with your own login token, so Row Level Security, not just this app's code, keeps other accounts out.
- Teams saved on this computer before the move to Supabase (`data/teams.json`) are copied into the first account that logs in. The file is then renamed `data/teams.imported-<time>.json`, so it isn't copied twice.
- Private-league ESPN cookies (`espn_s2`, `SWID`) are saved with the team in Supabase, protected by the same Row Level Security, and are never sent back to the browser.

## Connecting a team

| Source | What you need | Notes |
|---|---|---|
| **Manual** | Nothing | Type a team name, then search and add players. Set lineup slots (QB/RB/WR/TE/FLEX/SFLEX/K/DEF) and bench size. |
| **Sleeper** | Your Sleeper username | Fully public API. Pick the league; your roster is detected automatically. |
| **ESPN** | League ID (from the league URL) | Public leagues work as-is. Private leagues also need your `espn_s2` and `SWID` cookies from espn.com (saved with your team in Supabase, visible only to your account). |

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
server.js               Runs the app locally (npm start); exports the handler for Vercel
src/app.js              Request handler: JSON API + static files (no framework)
vercel.json             Daily Vercel Cron Job that keeps the Supabase project awake
src/players.js          Sleeper player DB, cross-site player matching, search
src/projections.js      Sleeper + ESPN + CBS projection fetch, blending
src/providers/*.js      Sleeper / ESPN league import
src/recommend.js        Lineup, waiver, trade, grade logic
src/teams.js            Saved teams (Supabase teams table) and dashboard builder
src/auth.js             Accounts via Supabase Auth, login cookies
src/supabase.js         Minimal Supabase client (fetch, no packages)
supabase/schema.sql     Teams table + Row Level Security (run once in Supabase)
public/                 Dashboard UI (index.html, app.js, styles.css)
test/                   Unit tests (recommendation engine, account helpers)
```

## Limitations

- Sleeper and ESPN endpoints used here are unofficial and can change without notice. CBS projections are read from its web pages, so a CBS redesign can break that source (the app then blends the other two).
- CBS leagues can't be linked: CBS has no supported API for reading leagues. Add a CBS roster with the Manual tab.
- Trade value uses a mix of this week's projection and season-long per-game projection; it does not yet account for schedule or bye weeks.
