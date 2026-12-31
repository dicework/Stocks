# Changelog

## [2026-12-31] — What we have
- **A third button beside Stocks and Crypto, "What we have"**: one plain list of everything held
  now, with who bought it, when, the price then and now. Real purchases stand apart from pretend
  money. Below it, what is picked but not bought yet. Claude's month of paper trading is on the
  page for the first time. It only reads; no list, rule or record changed.
- Checked on screen in Zephium, desktop and phone width: no script errors.

## [2026-12-31] — Compare two coins
- **New on the Crypto side: "Compare two coins".** How many SOL (or any other coin of the last
  scan) your BTC buys now, and whether that is more or fewer than usual, with a chart and what
  switching there and back would have left you, costs included. The coins, amount and period
  are remembered on this computer.
- It only compares. No signal, strategy, paper record or past result uses it.
- Checked on screen in Zephium, desktop and phone width, and for every coin against Bitcoin.

## [2026-12-31] — Indexes in the search
- **The search field on the Stocks side also finds market indexes**: 70 of them, such as the
  S&P 500, Nasdaq 100, DAX and Nikkei 225, also as brokers write them (US500, GER40) or by
  country. Each opens what it measures and its chart, without an opinion. No list, score or
  signal changed. Every chart code was checked against TradingView.
- Fixed: "s&p" found ARM Holdings PLC, because the letters met where two of its words do.
- Checked on screen in Zephium, desktop and phone width: no script errors.

## [2026-12-30] — The Crypto side
- **The page now has two sides, Stocks and Crypto.** Each tab has its own address, such as
  `/#crypto`, so it can be bookmarked.
- **Ten strategies from the owner's trader**, five for Bitcoin and five for altcoins, with
  every setting he listed. Signals once a day after 00:00 UTC: BUY, HOLD, SELL, CASH, and
  WAIT when a coin fits while Bitcoin's rule says cash. Signals only; it never trades.
- **Also there:** the trader's coin filters and daily scanner score, favourites, live
  prices, crypto news, one coin against every strategy, a paper record of each strategy
  against Bitcoin, and past results from 2020 on (`npm run crypto-backtest`).
- **Most of the ten did worse than holding Bitcoin.** Bitcoin 1, Bitcoin 5 and Altcoin 4
  beat it over the whole period. The others stay on the page, marked as such.
- **The trader's $50M filter matters:** MEME, CETUS and BIGTIME, named in an early check by
  hand, are far below it and never pass.
- Found only on screen, and fixed: the stock tabs stayed visible on the Crypto side.
- Fixed: headlines named coins by TradingView's own code (TAOB for TAO, HYPEH for HYPE), so
  they were missing from those coins' panels. 121 of the 400 largest coins have such a code.
- **Crypto design polished** by a separate agent, computer and phone, dark and light: the page
  opens with what to do today, strategies are tabs on their panel, past results are bars,
  and coin tables become cards on a phone. No rule or number changed.
- **Search field on both sides**, built by a separate agent: companies of all four Stocks tabs
  on Stocks, coins of the last scan on Crypto. What is on no list is recognised too, without
  an opinion on it; a coin that trades on Binance can be added to the favourites. Only the
  typed letters leave the computer.
- Fixed after looking at it: "Since then" follows the live price, not the last close; HOLD
  says that it is not a signal to buy; an error while changing tabs is shown.
- **Claude's sign-in moved out of Settings** to a button in the top bar: a green or red dot,
  what is wrong, and "Check again". It is checked when the page opens; that asks Claude
  nothing and uses none of the plan.
- **Log in to Claude and to Codex from the page**, one button each, working the same way: the
  company's own program opens its own login page and the dot turns green by itself. No
  password, code or token passes through the app. Tried with empty logins up to both login
  pages; finishing a login is for the owner to test. The reviews do not use Codex yet.
- **Claude's settings moved from Settings to its own button.** Thoroughness has plain names
  (Quick to Maximum), each change is saved at once, and "Use Claude" switches every Claude
  button off without signing out. No value changed. Codex has nothing to set yet.
- **Codex checks stocks too, as Claude's equal**: the same questions, source check and rules.
  Whoever is signed in does the check. With both, both do, and their answers stand side by
  side with a line on whether they agree; a warning from either one counts. If one fails,
  the other's answer stands. Only on request, as before.
- **Two choices per AI instead of a page of settings**: use it or not, and how carefully it
  checks (Quick, Normal, Thorough). The rest is under a closed "Advanced", where the model
  can be chosen too. Settings opens with the size and risk of each account; everything else
  is under "Advanced, for your trader".
- **One value changed:** Claude now has one thoroughness and one number of searches for all
  Stocks tabs, Normal and 4. Momentum and Corrections had high and 3 before.
- Tried live with both on BBIO: 53 seconds, 4 searches each, 37 and 52 pages, no source left
  unchecked. Claude neutral, Codex in favour; the label went from Wait (64) to Buy (74).
- **Crypto strategies also show their name in trading terms**, as the owner's trader wrote it
  (EMA 50/200 Trend Filter and so on), so he can recognise them.
- **The Windows start file no longer fails when the dashboard is already running without a log
  file** (started another way, such as `npm run server`): Windows PowerShell stops on a missing
  file there even with `-ErrorAction SilentlyContinue`, so both files check that it exists first.
  The stop files now also name a crypto scan when they ask whether to cut it off.
- **Claude's month of paper trading**, asked for by the owner: from 30 December 2026 to 30 January
  2027 Claude picks what to buy and sell with $10,000 of pretend money and writes a daily summary.
  Code sets every size and stop, and compares with the S&P 500 and Bitcoin. Apart from all other
  records; the hub's scans still use no AI. See "Claude's month of paper trading" in PROJECT.md.
- Checked on screen in Zephium, desktop and phone width: no script errors.
- 913 tests pass; typecheck clean.

## [2026-12-27] — World rules and connections
- **"The world now"** on the Trends tab and as section 10 of the daily report: which big
  price moves of the last year usually help or hurt which companies, and which of the
  owner's companies they touch. Eight rules, measured on up to 22 years of prices
  (`npm run world`). Background only: no score, label or size changed.
- **"What it is connected to"** in a company's panel: customers, suppliers, dependence,
  competitors and scarce things, each with a source checked in code. Claude looks them up
  beside a review, about every 90 days per company.
- **Measured over a year, three of the eight rules hold in one direction only.** They stay
  silent in the other one.
- New `closes` in the TradingView provider: the dollar and interest rates have no volume,
  so the bar reader refuses them.
- Tried live: MU (9 links) and REGN (7 links), 33 to 37 seconds each, no link without a
  source. These two maps were copied into `data/trend-connections.json`; the MU review
  made in the test was not.
- Checked on screen in Zephium on a test copy, desktop and phone width: no script errors.
- 732 tests pass; typecheck clean.

## [2026-12-24] — A lighter company panel, and "Get out if" points that are checked
- **Fixed: nobody followed the "Get out if" points** of a Trends review. They were text
  only. Now there are at most three, the next review answers each one with a source, and
  one that happened stops a Buy or, for a company the owner holds, says Sell. The page
  and the daily report say when it is time to ask Claude again.
- **Trends panel, at the owner's request ("a lot of information")**: four plain sentences
  first, then what the tool follows, what only Claude checks and the owner's part; the
  plan, score, conditions, sources and figures are folded. Older reviews show their first
  point of each side until they are asked again.
- Tried live on REGN: 42 seconds, 5 earlier points checked (2 not so far, 3 too early),
  no unverified source; the label (Buy) and score (76) did not change.
- Checked on screen in Zephium: Buy, Hold and Sell panels, and phone width.
- 708 tests pass; typecheck clean.

## [2026-12-24] — Gold mines tab
- **New tab and paper record** for a small side bet on smaller, profitable, growing US
  companies: rules, sources and limits under "The Gold mines tab" in PROJECT.md. It is
  part of `npm run daily` (section 8 of the report; data problems are now section 9).
- **Fixed, also for the Trends tab: new shares of young companies.** The provider reports
  a yearly change of 0 when there is no year before (Andersen: 0, with 38% new shares in
  one quarter). The larger of the yearly and the last quarter's change now counts. Eight
  Trends companies lose up to 5 points; no label changed.
- The four tabs fit on a phone.
- Seen live on 2026-12-24: 2,007 companies read in about a second, 40 pass every rule.
- Checked on screen in Zephium on a test copy (filled with made-up picks, empty, after a
  live scan; Settings; the tab at phone width; the other three tabs): no script errors.
- 698 tests pass; typecheck clean.

## [2026-12-24] — Daily report
- `npm run daily`: a Trends scan and a one-page report in `data/reports`, with a search
  for fast growers outside the eight themes. See "The daily report" in PROJECT.md. No
  rule, score, label or size changed. A scheduled task of the Claude app runs it on
  the mornings after US sessions.
- First search: 40 companies outside the themes, among them Arista and Amphenol, and
  seven shipping companies.
- Checked at the owner's request: with about $535 (€500) one whole share fits the
  risk limits for 2 of 53 Buy and Wait companies; at $10,000 for 26. The typical
  position would be about $10 at the halved risk, so a minimum fee of $1 per order would
  cost about a fifth of it. Fractional shares are not supported yet.
- 666 tests pass; typecheck clean.

## [2026-12-23] — Trends tab, and Claude on the owner's plan instead of an API key
- **Claude through Claude Code** (`src/data/claude-code.ts`): every Claude feature now
  runs on the owner's Claude plan. The Anthropic key, the SDK dependency and all cost
  figures on the page are gone; `costUsd` stays in saved reviews as a list-price
  figure only. Settings → Claude → Check sign-in replaces the key field. An API key
  set on the computer is removed from the program's environment, and a run that
  reports one is stopped. The model is now `claude-opus-5-6`.
- **Trends tab**: eight hand-kept themes with a stage, about 175 companies with a score
  and a Buy, Wait, Pass, Hold or Sell label, a plan and a next review date; its own
  account and positions; an alert list of label and stage changes; Claude reviews and
  a weekly summary on request; a paper record against SPY and QQQ and a follow-up of
  every label. See "The Trends tab" in PROJECT.md.
- `RealPosition.target` may be null (Trends positions have no target).
- Seen live on 2026-12-23: 175 of 175 companies read in 7 s; 0 Buy, 53 Wait, 122 Pass;
  six themes Fading, Cybersecurity Crowded, Biotech Growing. A review of REGN took 39 s
  (43 pages, no unverified point) and moved it from Wait to Buy; a weekly summary took
  32 s.
- **Checked on screen in Zephium** (desktop and phone width; all three tabs, company
  details, purchase and sale forms, Settings, sign-in check; no console errors). Fixed:
  a company with missing figures was listed as "could become a Buy" although a Claude
  review can only fill 15 points (`claudeCanAdd`); the paper record kept the first
  account size after it was changed in Settings (`fitPaper`: it follows until the first
  purchase); Settings now opens with the open tab's own account; the company list folds
  after 12; a held company's details show the purchase and the sale button; the stop
  files name the Trends jobs.
- `npm run verify`: 156 values, 0 outside 0.1% before the US open. Minutes after the
  open it flagged about 35, because the day's high and low move between its two requests.
  On the nine stocks with a year or more of prices, using the scanner's own high and low
  brought every value back within 0.1%, so run it while the US market is closed.
- Not used on purpose: SEC filings (the site refuses undeclared programs), Nasdaq's
  insider pages (no answer) and OpenInsider (its terms do not allow copying).

## [2026-10-15] — Jev: every question measured, a setback warning, Claude-check hints, Claude's pages checked
- **Follow-up of every question** (`src/journal/followup.ts`, file version 2):
  each observation keeps Jev's probabilities and every detected answer; per
  horizon, each question's Yes against No (Welch t, same verdict rules) and the
  stocks split by how sure Jev was of its most likely warning sign. An old
  version-1 file is rebuilt from the scans; Update prices refilled its 101
  results. Dashboard: a fold "Each question, and how sure Jev was".
- **New Jev question `companySetback`** (titles and articles; warning only, not
  a red flag). The article-cache version changes, so the next scan reads each
  article once more (about $0.03). Live check on 30 stocks' titles: never
  reached 0.7; highest 0.60 (Everpure, from other companies' headlines filed
  under ticker P) and 0.44 (Palantir, a settled lawsuit).
- **Worth a Claude check**: `Decision.claudeCheck` (optional; old scans lack
  it) for a Buy whose top warning sign Jev rated between `funnel.jevUnsureFrom`
  (new, 0.3, validated below the flag threshold, editable in Settings) and
  the flag threshold, or a stock the Jev gate kept off Buy on title-only
  evidence. Shown on cards, Watch rows and the stock panel; label only. The
  new setting changes both lists' scan key, so the "settings changed" banner
  shows until the next scan.
- **Jev checks Claude's cited pages** (new `src/core/web.ts`,
  `src/data/pages.ts`, `src/engine/source-check.ts`,
  `src/pipeline/check-sources.ts`; `runDeepReview` and both review endpoints
  pass the Jev client). Numbers matched in code, the event judged by Jev with
  numbers masked. `deepAnalysis.pageConfirmAt` 0.7, `pageRejectBelow` 0.3,
  `pageMaxChunks` 3, `pageConcurrency` 4. "Not stated" points stop counting as
  news backing, withhold ★ Strong and add a warning; nothing can make a Buy.
  Adjusted after the live check: a missing number alone is "unclear", not
  "not stated" (Marvell's "about 93x" was confirmed by Jev at 0.96 but the page
  shows a more exact figure). On the 8 saved reviews: 104 points, 30
  confirmed, 12 not stated, 18 unclear, 44 unreadable.
- Built by two sonnet-worker agents in parallel to my specification; reviewed,
  adjusted and live-checked here. 571 tests pass; typecheck clean; dashboard
  restarted and checked on both tabs.
- Not done (from the same list): pinning the Jev version (`jev-latest` still
  moves with TypeSafe's releases), news checks for held positions outside the
  scan, and a relevance question before the warning questions. Seen live:
  ticker "P" draws other companies' headlines into its news.

## [2026-10-15] — Jev reads the buyable stocks first; follow-up of Jev's warnings
- **News-check order** (`src/pipeline/scan.ts`): the 40 news checks go first to
  setups that could be Buy today, by score, then to `continuation` /
  `correcting` (always Watch). Fixes the Corrections tab, where waiting stocks
  took 32–40 slots and triggered entries were never read, so they were kept off
  Buy unread (CNQ, VIST, IMO, DVN, ET, WPM). No score, gate or size changed.
  Tests in `scan.test.ts` (one fails on the old order).
- **Jev follow-up** (new `src/journal/followup.ts`, `data/jev-followup.json`):
  every stock Jev read is followed 10 and 20 sessions after its scan against
  SPY, as flagged / clear / no news and per red flag; 28-day repeat rule; Welch
  t, no verdict under 30 per group. `loadFollowUp` / `refreshFollowUp` in
  `app.ts`; each scan adds its stocks; **Update prices** (server job and `npm
  run journal`) fills results. Dashboard: "Did Jev's warnings come true?" under
  "Do Jev and Claude help?"; `/api/state` carries `jevFollowUp` per list.
  `strategyPaths` gains `scanDir`.
- Dashboard: an error drawing the page no longer says "Cannot reach the
  server"; it says the page could not be shown and suggests a restart after an
  update.
- Built by two sonnet-worker agents to my specification, reviewed here. 438
  tests pass; typecheck clean. Dashboard restarted; Update prices ran live:
  101 results filled, no errors. First 10-session readings (too few for any
  verdict): Momentum flagged 5 at +3.3% vs the market, clear 32 at +5.2%;
  Corrections flagged 8 at +6.5%, clear 39 at +2.1%.
- Files: `src/pipeline/scan.ts`, `scan.test.ts`, `src/journal/followup.ts`,
  `followup.test.ts`, `src/app.ts`, `src/store/files.ts`,
  `src/server/index.ts`, `src/cli/journal.ts`, `dashboard/index.html`,
  `PROJECT.md`.
- Not done: forward tracking of stocks held back by the other gates
  (stretched, reward under 2×, position limit); a SPY comparison per paper
  trade.

## [2026-10-15] — Review of both paper records and of Jev (no code changed)
- Momentum, every idea (bars to 10-14): 25 orders, 11 closed (6 wins, 5 losses,
  +0.60R average, +$425), 13 open (+$256), 1 cancelled. Within the account's
  limits: 8 taken, 3 closed (all winners, +$389 on $2,500), 5 open (+$27).
  Corrections: 4 open (+$532, +1.41R average), none closed.
- About 88% of Momentum's realised profit and 92% of Corrections' open profit
  come from refiners and tankers: one theme, not broad evidence.
- Jev decided only 3 times (MPC on Corrections 09-23, ZETA on Momentum 10-05
  and 10-08). 79 of its 85 red flags fell on stocks already on Watch for
  another reason. Its flags and outcomes so far: MPC +2.56R, ZETA −0.19R (both
  what-ifs), SNOW +2.39R, ZETA +0.09R (bought in shadow mode). All open; MPC's
  flag came from a 3-week-old industry-wide EPA article.
- **Found**: on Corrections, the 40 news checks go to the highest scores, and
  most of those are stocks still waiting for their entry ("correcting"). Stocks
  whose entry has triggered but rank lower are never read, and the fail-closed
  rule keeps them off Buy: CNQ, VIST, IMO, DVN, ET, WPM (+0.68R average as
  what-ifs). TODO, needs the owner's go-ahead because it changes Buy lists:
  news-check the stocks that could be Buy today first.
- TODO: measure Jev on every news-checked stock's later price move, flagged vs
  clear, rather than only on trades, which it now keeps out of the record.
- What-if script (read-only, scratchpad): re-advances both records on fresh
  bars and simulates every stock the news gate blocked; all stored fills and
  exits replay identically.

## [2026-10-07] — Paper record: what one account could have held, and clusters
- **Why**: a review of both paper records found the Momentum one held 14 trades
  at once (about $11.9k, ~4.8× the $2,500 account, 32% of it at risk), because
  each scan sizes against the real positions only. That is right for measuring
  the signals but its dollar result is not one account's. Its file also still
  said $10,000 from the first scan.
- **New `src/journal/account.ts`**: `accountView` replays the record's orders
  (signal order, best score first within a scan) through one paper account of
  the size in settings, keeping the position, industry, sector, total-risk and
  buying-power limits, take or skip, never resized, with no look-ahead (closed
  positions free room after their exit session, profit counts once realised,
  unfilled orders carried at their limit). `clusters` lists industries, and
  sectors spanning several industries, with two or more open trades, in both
  views. No rule, decision or size changed.
- `journalReport` takes the account's `RiskConfig` and measures against
  `risk.equity` from settings, as positions already do; it adds the account
  view, the clusters and the total open result. `data/journal.json` is
  untouched: its `startingEquity` is now documented as the size the record
  began with.
- Dashboard: the paper record opens with two panels (Every buy idea; Within
  your account's limits), a "too few trades to judge" line, and the cluster
  table; running and closed trades get an Account column (✓ In, or the limit
  that stopped it, with the full reason on hover). `npm run journal` prints the
  same.
- Current figures (6 Oct close). Momentum: every idea +$146 realised, 14 open;
  within the limits 7 orders taken and 13 skipped (11 for the 5-position limit,
  2 for total risk), +$227 realised (+9.1%), 5 open at +$71, 12.2% at risk.
  Corrections: all 4 fit; Marine Shipping (LPG, FRO) carries 7.4% of the
  account. The two total-risk skips (LPG, HPE, 21 Sep) were sized for the
  earlier $10,000 / 1% settings, about 3.7% each of today's $2,500.
- Adjusted from the plan: the planned risk per trade is not stored as a new
  field, because it follows from the stored plan (shares × (limit − stop)).
- Checked on a throwaway copy of the app (port 8790, copied data, no keys):
  both tabs render, no console errors, panels stack at phone width with no
  sideways scroll; the copy was deleted.
- Tests: `account.test.ts` (rank order, freed places, cancelled and pending
  orders, industry/sector limits, total risk from the limit price not a later
  fill, buying power, realised profit, totals, clusters, settings equity).
  403 pass; typecheck clean.
- TODO (suggested, not done): track Watch stocks held back by a gate as shadow
  entries; label trades recorded while Jev was in shadow mode; compare each
  trade with SPY over the same dates.

## [2026-09-24] — Recheck of both tabs: settings, formulas and separation
- **Formulas, recomputed independently** for every Buy idea in both tabs from
  each tab's own account: stop (by its basis and clamps), entry limit, risk per
  share, all five size caps in rank order (risk, position, total risk,
  liquidity, buying power), target (R multiple, resistance cap), reward. Also
  the joint total-risk, position, industry and sector limits. All 7 plans
  matched to the cent, with the right binding cap. Momentum: 4 ideas at
  $69–74 risk, 13.9% of 15%. Corrections: 3 ideas at $121–125, 1:4 targets,
  14.7% of 50%.
- **Separation, tested live** on a throwaway copy of the app (its own data, no
  API keys, port 8790): purchases land only in their tab's account with that
  tab's plan; selling or removing through the other tab is refused; each scan
  sizes from its own account and says "You already own it" only for its own
  positions; a sale's profit lands only in its account; "Update prices" marks
  both. 27 + 3 checks passed; the copy was deleted and the real files are
  untouched.
- **Fixed**: the "Settings changed after the last scan" banner looked at the
  settings file's time, so changing one tab's settings flagged both. Scans now
  carry `settingsKey`, a fingerprint of only the settings that shape their
  list (`scanSettingsKey` in `config.ts`; `fingerprint` moved to `core/math.ts`,
  unchanged, so the Jev article cache stays valid). The server compares it per
  list. Older scans fall back to the file time, so the current Momentum scan
  shows the banner once.
- The Corrections tab's "sized from" line names the Corrections account; the
  Corrections account's leverage field shows its buying power too.
- Tests: `config.test.ts` (each list's key moves only with its own settings,
  never with Claude or MT5; each account validated on its own). 390 pass;
  typecheck clean.

## [2026-09-24] — Each tab is a completely separate account
- New `dipRisk` config section (a full `RiskConfig`: account size, leverage,
  risk, total risk, positions, per-industry/sector limits, stop, targets,
  minimum reward). `configFor(…, "dip")` uses it; its validation is shared with
  the Momentum account's (`validateRisk`). The four partial overrides added an
  hour earlier (`dip.riskPerTradePct` …) are gone, along with optional settings
  fields.
- Separate positions: `data/dip-portfolio.json` next to `portfolio.json`.
  "I bought it", "I sold it" and "remove" act on the tab's account (the API takes
  `strategy`). Each scan sizes against its own account, and "Update prices"
  marks both accounts. MetaTrader 5, when on, is the Momentum account only.
- Settings: a "Corrections account" section generated from the Account and
  Trade plan fields (so they cannot drift apart), with wider limits (risk to 10%,
  total risk to 100%). The dashboard shows each tab's account tile, positions
  ("My positions: Corrections account"), risk meter and plan wording.
- The owner's settings moved into the new account: `config.json` `dip`
  overrides → `dipRisk` ($2,500, 4×, 5%, 50%, 10 positions, 2/industry,
  4/sector, 1:4). The Momentum account is unchanged. HALO stays in the
  Momentum account. The Corrections rescan sized DINO, LPG and FRO against an
  empty Corrections account.
- 385 tests pass; typecheck clean.

## [2026-09-24] — Corrections tab gets its own risk and target
- New optional settings under Corrections: risk per trade, maximum positions,
  total risk limit and target (`dip.riskPerTradePct`, `maxOpenPositions`,
  `maxPortfolioHeatPct`, `targetR`; the stretch target sits 1.5 further). Empty
  (null) means the Account / Trade plan value, so nothing changes unless set.
  They apply through `configFor(…, "dip")` to that list's scan, backtest and
  paper record. The limits still count every real position, from either tab.
  Settings fields can now be optional ("same as Account").
- The owner chose, from the backtest comparison: 5% risk, 10 positions, 50%
  total risk, target 1:4, for Corrections only. Momentum stays at 3%, 5, 15%,
  1:2. Refreshed backtest with these settings: +27.7% vs SPY +19.0%, 113 trades,
  +0.08R, worst drop 11.6%. On the unseen second universe: +32.6%, worst drop
  10.6%. Most of the gain over today's settings comes from the higher risk, not
  better trades. Rescanned: DINO, LPG, FRO resized (about $121–125 at risk
  each, targets at 4×).
- Tests: the overrides, and emptying an optional field. 385 pass; typecheck
  clean.

## [2026-09-24] — Claude on the Corrections tab; a crash on Google Drive fixed; full recheck
- **Claude on the Corrections tab**: the button on cards, "Ask Claude about"
  batches and the panel section now work there too. `/api/deep` and
  `/api/deep/batch` take `strategy`. A saved review records its list and is shown
  with that list only (its verdict weighs that list's plan). Older reviews count
  as momentum, and the history lists both. A correction review keeps counting for
  30 days, its list's news window. Jobs carry their list, so "researching…"
  shows on the right tab.
- **Fixed, found in the recheck**: on the Google Drive drive, deleting the lock
  failed with EPERM (the sync client was holding it). The error crashed the
  server during its clean shutdown and left the lock behind, which would block
  the other computer for 10 minutes. The same failure could hit any save or the
  lock heartbeat. `withFileRetry` (`src/store/files.ts`) now retries rename and
  delete for about 2 s on EPERM/EBUSY/EACCES and removes the temporary file if
  it still fails. The heartbeat logs instead of crashing. `releaseLock` never
  throws and marks the lock stale if it cannot delete it. Tested (+3 tests); a
  clean stop freed the lock.
- Cards show each warning chip on one line (the full text on hover and in the
  panel); a neutral review's summary had filled a chip with 700 characters.
- **Recheck, all passing**: settings valid (account $2,500, 3%, 15% total,
  leverage 4×; Momentum Jev in shadow mode as the owner chose; Corrections Jev
  deciding). Both keys live-tested (Jev 1.13, Claude Opus 5). Both scans current
  (2026-09-23), version 2, made with today's settings. Paper records: momentum
  7 open / 1 closed / 1 pending; corrections 3 pending. Both backtests present.
  The 2 saved reviews (CDNA, HPE) are still shown after a rescan. The Jev
  article cache matches today's questions; no half-written files; empty server
  error log. `npm run verify`: 152 values, none more than 0.1% from
  TradingView. 383 tests pass; typecheck clean.
- Files: `src/pipeline/review.ts` (+ test), `src/app.ts`, `src/server/index.ts`,
  `src/store/{files,lock}.ts` (+ `files.test.ts`), `src/settings.ts`,
  `dashboard/index.html`, `PROJECT.md`.

## [2026-09-24] — Corrections tab: a second strategy for buying the dip
- **New strategy** (`src/engine/dip.ts`): growth leaders bought while they
  correct, instead of after the trend resumes. It needs the long-term uptrend
  intact (above the 200-day, 50-day above 200-day) and a leader (its 3-month
  high within 5% of the 52-week high). The correction's low must be 8–30% under
  that high, followed by an entry trigger. It reuses the risk rules; the stop
  goes under the correction's low (new `structurePreference: "always"` in
  `planStop`), except for the oversold close, which gets the 2-ATR stop. Its own
  score: trend, leadership over 126 days, depth, turn, volatility.
- **Research and test**: three textbook entries were fixed before testing
  (oversold close à la Connors, reversal day, back above the 20-day). They ran
  on the same fills and costs, on the top 150 US stocks and an unseen next 150,
  split by half-year. Only the oversold close was positive in every slice
  (+0.18R / +0.23R); the reversal day was about flat. It is the default and the
  others are a setting. The pick is informed by the test, and nothing is proven
  (±0.15R): the paper record decides. With the owner's settings: +13.0% on 92
  trades vs SPY +19.0%. The $1 minimum commission on about $500 positions costs
  about 0.08R a trade.
- **Jev decides here by its own switch** (`dip.jevDecides`, on by default),
  separate from the momentum shadow setting, and fails closed. A fall caused by
  bad news is the dip not to buy. The news window is 30 days and 40 headlines,
  to see what started the fall. The first live scan's MPC (regulator problem +
  downgrade) is why: in shadow mode it would have been a Buy.
- **Kept apart**: `data/dip-scan.json`, `data/dip-scans/`,
  `data/dip-journal.json`, `data/dip-backtest.json`. Real positions are shared.
  "I bought it" records against the tab's plan; "Update prices" advances both
  paper records. The MT5 alerts use both lists' chart and news context. The
  article cache keeps the longer news window, so neither list pays twice.
- **Dashboard**: Momentum / Corrections tabs (remembered per browser), per-tab
  headings, intro, funnel, empty messages, news window and paper record. Claude
  is hidden on the Corrections tab for now. Settings has a new Corrections
  section: entry, smallest/deepest correction, oversold level, news window, Jev
  switch.
- `npm run scan -- --dip`, `npm run backtest -- --dip`, `npm run journal -- --dip`.
- Tests: `dip.test.ts` (setups, no look-ahead, stops, the switch, decisions),
  the wider stop, a correction scan (clean news buys; bad news and unchecked
  news wait, even with momentum in shadow mode), and a correction backtest with
  no look-ahead. 379 pass; typecheck clean.
- First live scan checked in the browser (desktop and phone): 3 Buy (DINO, LPG,
  FRO), MPC waiting on its news, 64 Watch with the news column.
- Files: `src/config.ts`, `src/engine/{dip,technical,decision}.ts` (+ tests),
  `src/core/risk.ts` (+ test), `src/backtest/engine.ts` (+ test),
  `src/pipeline/scan.ts` (+ test), `src/app.ts`, `src/server/index.ts`,
  `src/store/files.ts`, `src/settings/editable.ts`, `src/cli/{scan,backtest,journal}.ts`,
  `dashboard/index.html`, `PROJECT.md`, `INSTALL.md`.
- TODO: Claude reviews on the Corrections tab; review the first paper trades.

## [2026-09-24] — News column in the Watch and Not today lists
- The owner asked for Jev's "buy recommendation" in the Watch table. Jev gives
  none by design: it answers yes/no questions about the news only. The first
  build's buy/hold calls disagreed with every Buy idea and ranked roughly
  opposite to the score. So the lists now show Jev's news check instead, in a
  "News (Jev)" column:
  - "✓ No warnings" or "✓ Good news" (results beat or the forecast was raised);
  - "Downgrade" (a caution only);
  - "⚠ Share sale", "⚠ Takeover", "⚠ Miss or cut" or "⚠ Regulator" (+N when
    there is more than one);
  - "No news" (no headlines in the window), "Not checked" or "Jev off".
  Hovering a label explains it. Not today rows stay blank when the stock was
  never news-checked.
- Both lists got a header row (Stock · Why · News (Jev) · Score). On a phone
  the label sits under the reason and the header is hidden.
- Checked on the 2026-09-22 scan: 12 no warnings, 1 good news, 2 share sales
  (DELL, HALO), 5 without news; desktop and phone width, no sideways scroll.
- Files: `dashboard/index.html`. No logic changed.

## [2026-09-23] — Claude's reviews are kept
- **Problem**: a review lived only inside the scan file. Every new scan started
  with no reviews, and a second scan on the same day overwrote that day's file,
  so paid-for research disappeared. A review that finished after a new scan had
  started was thrown away ("run the review again"). Nothing earlier could be
  recovered: no saved scan held a review, and the paper record keeps only the
  verdicts.
- **Now**: every review is saved to `data/claude-reviews.json` as soon as it
  finishes, before anything else can go wrong. Each new scan attaches every
  stock's newest review:
  - one made for the same trading day counts in full, as before;
  - one from an earlier scan is shown with its date ("From an earlier scan:
    Claude reviewed this on …"). It keeps shaping the decision for
    `news.lookbackDays` (14) after it was made, since a problem Claude found
    does not go away overnight; after that it is kept for reference only;
  - its wording says "an earlier Claude review", and its card chip and ★ carry
    the date.
- The stock panel lists its earlier reviews (new `GET /api/reviews?symbol=`).
  The batch review treats a carried-over review as not yet done for this scan.
  The notes separate this scan's reviews from carried-over ones.
- The paper record still follows the rules' own decisions, taken before any
  review. Same-day verdicts are re-tagged after a re-scan (previously a re-scan
  dropped the tag). Earlier ones are not copied onto new paper trades, so no
  review is counted twice.
- Until the first review is saved, reviews still sitting in the latest scan are
  read from there, so nothing is dropped during the switch.
- Tests: `withSavedReviews` (this scan's, newest wins, untouched stocks,
  earlier inside and outside the window) and the batch picker. 362 pass;
  typecheck clean. A dry run on the real 2026-09-22 scan in memory gave the
  expected outcome. The display was checked with page-only test reviews, and
  nothing was written to `data/`.
- Files: `src/pipeline/review.ts` (+ test), `src/pipeline/scan.ts`,
  `src/engine/decision.ts`, `src/app.ts`, `src/server/index.ts`,
  `src/store/files.ts`, `src/settings/editable.ts`, `dashboard/index.html`,
  `PROJECT.md`.
- The dashboard was restarted to load the change (no job was running).

## [2026-09-23] — Jev's answers in plain words; its news gate fails closed
- **Clearer Jev block** in the stock panel. It was six labels with bars and
  percentages ("Share sale 14%"). Now:
  - a verdict line ("⚠ Warning sign in the news: a share sale. This keeps it off
    Buy…" or "✓ No warning signs in the news");
  - each check as a plain question with **Yes/No** and how sure Jev was;
  - the four warning signs grouped apart from "Also checked · never changes the
    decision" (downgrade, good news);
  - for every Yes, the articles it was read in (or "the headlines") and why it
    matters;
  - a key: the % is how sure Jev is that the answer is Yes, and from 70% it
    counts as Yes.
  Also says why a stock was not checked: it fails the rules, it is outside the
  top 40, its headlines could not be fetched, Jev failed, or Jev is off.
- **Fixed, fail closed**: with "Let Jev affect decisions" on, a stock Jev could
  not check (headline fetch failed, Jev error, outside the top `maxToJev`, or no
  Jev key) could still be Buy. It now waits on Watch: "Jev has not checked its
  news; read it before buying". The test fails on the old code.
- The backtest runs with that switch off: history has no news, and left on it
  would have blocked every backtest trade (the CLI reads the saved settings,
  where the owner has it on). The test fails without the override.
- Settings help for "Let Jev affect decisions" explains both On and Off, and
  that Jev never changes the score, stop or size; the threshold help says
  0.7 = 70%. "Guidance" became "forecast" in user-facing labels; Jev's
  questions are unchanged, so the article cache stays valid.
- Checked in the dashboard (desktop and phone width) on the 2026-09-22 scan:
  HALO (share sale, 3 articles), DELL (share sale from headlines), HPE
  (downgrade + good news), a clean stock, and each not-checked variant.
- Files: `dashboard/index.html`, `src/engine/decision.ts` (+ test),
  `src/backtest/engine.ts` (+ test), `src/engine/jev.ts`,
  `src/settings/editable.ts`, `PROJECT.md`.
- 360 tests pass; typecheck clean. The saved scan predates the fix: run a new
  scan to apply it.

## [2026-09-23] — Install guide; PORT and taken-port fixes
- **INSTALL.md**: plain-language setup for a new Windows PC or Mac: Node.js,
  getting the folder (stop first, keep `.env` and `data/`), start scripts with
  the Windows SmartScreen and macOS Gatekeeper/permission steps, first-time
  settings, optional MT5 (Python 3.12 64-bit, `py -m pip install MetaTrader5`),
  everyday use, one computer at a time, a troubleshooting table matching the
  real messages, safety, uninstall. Every label and message in it was checked
  against the dashboard and scripts.
- Fixed: `PORT` in `.env` was ignored, because the port was read before `.env`
  was loaded. It is now read after, and validated (1–65535).
- Fixed: a taken port crashed the server with a stack trace and left a fresh
  lock that blocked other computers for 10 minutes. It now frees the lock and
  exits with "Port 8787 cannot be used … Add the line PORT=8788 to the .env
  file". Tested: taken port → exit 1, that message, no lock left; normal start
  and `/api/shutdown` still clean.
- PROJECT.md: links to INSTALL.md; Mac Gatekeeper advice updated for current
  macOS (Open Anyway in System Settings); Python 3.12 64-bit named for MT5.
- Files: `INSTALL.md` (new), `src/server/index.ts`, `PROJECT.md`.
- 358 tests pass; typecheck clean.

## [2026-09-23] — Moving between computers: one at a time, Mac scripts
- **One computer at a time**: the dashboard claims `data/server.lock` (computer,
  process, heartbeat every 2 minutes). Another computer opening the same synced
  folder refuses to start it, or a command-line scan or journal update, and
  says where it runs; a claim not refreshed for 10 minutes is abandoned.
  Tested: fresh foreign lock blocks start and `npm run scan`; a 20-minute-old
  one is taken over; a clean stop removes the lock.
- `POST /api/shutdown` (with the action header): stops the MT5 link, frees the
  lock and exits. Both stop scripts ask for this first and force only as a
  fallback, then check the process is really gone.
- Fixed in `stop-dashboard.bat` before release: a one-item process list lost its
  `Count` after passing through a script block, so the forced stop was skipped
  while "stopped" was printed. Now every lookup stays a list, and the script
  reports if the dashboard could not be stopped.
- Mac: `start-dashboard.command` / `stop-dashboard.command`, the same behaviour
  (`pgrep`, `nohup`, `open`, SIGTERM then SIGKILL). Syntax-checked with
  `bash -n`; not run on a Mac.
- MT5 counts as off on computers other than Windows whatever the shared
  settings say (MetaQuotes' package is Windows-only), with a dashboard note,
  instead of every scan there stopping.
- Messages are formatted in English regardless of the computer's language, and
  the start script reads the error log as UTF-8 (the lock message came out
  garbled on this Bulgarian-locale PC).
- PROJECT.md: "Moving to another computer".
- Files: `src/store/lock.ts` (+ test), `src/store/files.ts`,
  `src/server/index.ts`, `src/cli/{scan,journal}.ts`, `src/data/mt5.ts`,
  `src/app.ts`, `src/server/mt5.ts`, `src/settings.ts`, `start-dashboard.bat`,
  `stop-dashboard.bat`, `start-dashboard.command`, `stop-dashboard.command`,
  `PROJECT.md`.

## [2026-09-23] — Start and stop scripts
- `start-dashboard.bat`: checks for Node.js 24+, starts the dashboard hidden in
  the background (output to `%LOCALAPPDATA%\stocks-advisor\dashboard.log`),
  waits for it to answer and opens it in the browser; if it is already running,
  it only opens it. `stop-dashboard.bat`: finds the dashboard process, asks
  before cutting off a running scan or Claude review, and stops it together
  with its child processes (the MT5 bridge).
- The logic is inline PowerShell (`-Command`), since the machine's policy is
  Restricted for script files. Tested: start, start while running, stop, stop
  when not running.
- Files: `start-dashboard.bat`, `stop-dashboard.bat`, `PROJECT.md`.

## [2026-09-23] — MT5 on/off: what follows the account, and the broker's margin
- Checked what the MT5 switch changes. Account size, positions, total risk and
  which stocks can be bought already came from MT5 when on and from Settings when
  off. Leverage did not: it always came from Settings, and the broker's own
  limits were never checked.
- Fixed: with MT5 on, each share now also respects the broker's margin
  requirement (read from MT5 per share; demo account: 5% for most US shares, 20%
  for 243, 100% for 14) and the account's free margin, tracked across the
  positions a scan plans. Your leverage setting remains your own upper limit;
  the account's "1:500" (a currency figure) is never used. Unknown margin counts
  as full margin. Tests cover the per-share cap, the free-margin cap and the
  bookkeeping of margin between planned positions.
- The Buy list now says what its share counts were sized from, and the banner
  says specifically when that no longer matches the MT5 switch (e.g. sized from
  MT5, MT5 now off). Settings help for Account size and Leverage explains both.
- Removed the cached broker share list (it predated margin data); it is re-read
  automatically the next time MT5 is on.
- Files: `scripts/mt5_bridge.py`, `src/data/mt5.ts`, `src/engine/decision.ts`,
  `src/portfolio/mt5.ts`, `src/pipeline/scan.ts`, `src/settings/editable.ts`,
  `dashboard/index.html`, tests, `PROJECT.md`.

## [2026-09-23] — Jev reads full articles for the warning signs
- Besides the titles, Jev now reads each recent article in full, one at a time,
  for takeover, share sale, miss or guidance cut, regulator or accounting
  problem, and downgrade. A flag counts when titles or any article report it,
  and the detail panel lists the articles behind it with links.
- Measured before building: on 72 stocks, full text found every title flag
  plus two real events titles missed (INNV's earnings miss under "Why is it
  moving?", MPC's Jefferies downgrade under "cut"), but also three false ones:
  old news recapped as background (AMD, TER) and a merger where the company is
  the buyer (EQH). Telling Jev to count only the article's own news removed all
  three (0.92, 0.96, 0.77 fell to 0.26, 0.35, 0.64) and kept all seven real
  events at 0.84-0.99. "Beat or raise" stays title-only: full text gave 5-7
  false hits there because articles recap past beats.
- Articles come from TradingView's story endpoint (`astDescription`, verified
  for TradingView, Zacks, Dow Jones, Stocktwits, Business Wire, Benzinga), cut
  to 6,000 characters. Answers are cached per article in
  `data/jev-articles.json` (versioned by the question wording, pruned to the
  news window), so a daily scan pays only for new articles. Live check: 67
  articles in 15 s for $0.004.
- New settings: `news.readFullArticles` (on; "Jev reads full articles" in
  Settings), `news.maxArticleChars` (6000). Claude is unchanged: on request only.
- Files: `src/data/{tradingview,types}.ts`, `src/engine/{jev,headlines,decision}.ts`,
  `src/pipeline/scan.ts`, `src/app.ts`, `src/store/files.ts`, `src/config.ts`,
  `src/settings/editable.ts`, `src/portfolio/mt5.ts`, `dashboard/index.html`,
  tests, `PROJECT.md`, `CLAUDE.md`.

## [2026-09-23] — MetaTrader 5, read-only: live positions, broker-aware scans, financing
- New read-only MT5 link (`scripts/mt5_bridge.py`, MetaQuotes' `MetaTrader5`
  Python package): account, positions and orders every 5 s. No trading
  functions; attaches to the logged-in terminal, never sees a password.
  **Settings → MetaTrader 5** switches it on (now on).
- **My positions** shows the account live, with alerts: missing stop, close to
  stop or target, more risk than planned, 20-session limit, and for scanned
  stocks a close below the 50-day average, earnings within a week, news flags.
- With MT5 on, decisions size against the MT5 account (lower of balance and
  equity, in dollars at the broker's quote; risk from entry to stop as MT5
  computes it; no stop counts at the widest allowed stop), and only shares the
  broker offers can be bought (new gate, matched by ISIN; TradingView's `isin`
  column verified live). Unreachable MT5 stops a scan instead of guessing.
- Overnight financing added to the cost model (`costs.financingPctPerYear`,
  default 0): paper record and backtest charge it per calendar night, 360-day
  year. The MT5 panel shows the broker's rate.
- Nothing is tied to one broker: currency, names, steps and financing come from
  the logged-in account; the share list is cached per server.
- Findings on the connected demo (Vantage, EUR): none of the 2026-09-22 buy
  ideas are offered there, 33 of 88 candidates are; long share CFDs cost 6% a
  year; several shares are listed three ways (regular 6%, 24-hour 7.41%, 24/7
  22%), so the cheapest to hold is chosen.
- Fixed before release: the saved share list was read with the bridge-output
  parser and always rejected; a percentage "close to stop" test was applied to
  currencies.
- Files: `scripts/mt5_bridge.py`, `src/data/mt5.ts`, `src/engine/broker.ts`,
  `src/portfolio/mt5.ts`, `src/server/mt5.ts` (all new, with tests),
  `src/core/fills.ts`, `src/journal/journal.ts`, `src/backtest/engine.ts`,
  `src/data/{tradingview,types}.ts`, `src/engine/filters.ts`,
  `src/pipeline/scan.ts`, `src/app.ts`, `src/server/index.ts`, `src/config.ts`,
  `src/settings/editable.ts`, `src/store/files.ts`, `dashboard/index.html`,
  `PROJECT.md`, `CLAUDE.md`, `.env.example`.

TODO:
- Stage 2 (one-click orders to MT5) and stage 3 (automation) only with the
  owner's go-ahead, on a demo account first; sizing must then respect the
  broker's volume step (0.1 share here).
- Held stocks outside the day's scan get no chart or news checks yet.

## [2026-09-23] — Claude reviews in batches, ★ Strong label
- **Ask Claude about** (above the Buy list): Buy list, top 5 / 10 / 20, or all
  Buy + Watch stocks; skips stocks already reviewed for this scan; shows an
  estimate and asks first; two reviews at a time, each saved as it finishes;
  **Stop** in the header ends the batch after the reviews in progress. Cards
  show "Claude is researching…" or "Waiting for Claude…".
- **★ Strong** label on cards, list rows and the detail panel, plus a
  "strong cases" line: support at conviction ≥ 4/5
  (`deepAnalysis.standoutMinConviction`, editable in Settings), at least one
  positive from a page Claude's searches returned, and no unchecked source.
  Label only; decisions are unchanged.
- Fixed: the batch total lost costs when two reviews overlapped
  (`total += await x` reads the total before waiting). Found on the first live
  batch (it reported $0.37 for two reviews costing $0.73); a test now covers it.
- Fixed: saving an API key raised the "settings changed, rescan" banner,
  although keys do not change the list. The banner now follows `config.json`.
- Note: while probing the new endpoint I started a real batch without
  checking that an Anthropic key had just been added. Stopped at once; the two
  reviews already running (CDNA, ECO) finished and were saved, $0.73.
- Files: `src/pipeline/review.ts`, `src/engine/deep-analysis.ts`,
  `src/server/index.ts`, `src/config.ts`, `src/settings.ts`,
  `src/settings/editable.ts`, `dashboard/index.html`, tests,
  `PROJECT.md`.

## [2026-09-23] — Audit of indicators and model inputs; Jev reads news; Claude sources checked
- Indicators: `npm run verify` now covers SMA 20/50/200, EMA 20/50, RSI, ATR,
  MACD and signal, ADX and DI, Bollinger Bands on 12 stocks. All 152 judged
  values match TradingView to 0.0000% (market closed). ADX/DI differ by up to
  about 2% only on listings with under a year of bars (TradingView seeds them
  differently); verify now judges DMI from 252 bars, the engine's minimum. An
  earlier 0.6% ATR gap was the live price moving between requests.
- Model inputs: every snapshot value sent to Jev and Claude was recomputed
  independently from raw bars for the 29 stocks of the 2026-09-21 scan; all
  matched to floating-point precision, and the fundamentals were rechecked
  against raw scanner columns.
- Fixed labels: `pct_below_52w_high` carried a negative number (renamed
  `pct_from_52w_high`); period labels were hard-coded (20d, 63d, RSI 14...) and
  are now built from the snapshot, which records its own lookbacks. Same for the
  dashboard's numbers panel and two engine messages.
- Jev redesigned. TypeSafe's own notes on Jev 1.13 say it "is not a calculator"
  and does best with narrow, literal questions about text, while the old
  questions asked it to judge prices and ratios the engine already measures.
  It now reads each top candidate's last 14 days of TradingView headlines
  (filtered in code: tagged with the stock, no round-ups, no duplicates) and
  answers six yes/no questions: agreed takeover, share or convertible sale,
  miss or guidance cut, regulator/recall/short-seller/accounting problem,
  downgrade, beat or raise. No headlines means no call. On 26 hand-labelled
  stocks: 15/15 events found, 0 false alarms in 136 checks. First live scan:
  it flagged HALO, on the buy list, for a $1.5B convertible notes sale.
  Still shadow mode; when switched on, a red flag moves a buy to watch. The
  numeric composite no longer affects ranking.
- Claude: every catalyst, risk and upcoming event must name a source (a URL
  or "data"); code checks each URL against the pages its searches returned and
  the headlines it was given, and marks the rest "source not found". A
  "supports" verdict with no real news source is shown as a note, not a reason.
  Web search is direct-call only so results are always readable, at least one
  search is required, the prompt forbids events from memory, and the payload
  now has the review date, the scan's data date, fresh headlines, the market
  state, the full plan (including the do-not-buy-above price) and more levels.
- Removed the unused ADX from the snapshot. Scans are now version 2; older
  saved scans ask for a rescan instead of breaking the page.
- Fixed: settings saved while a scan was running were not flagged. The scan
  keeps the settings it started with, but the "rescan" banner compared against
  its finish time. Scans now record `startedAt` and the banner uses it.
- Files: `src/engine/{jev,deep-analysis,headlines,technical,decision}.ts`,
  `src/data/{tradingview,types,jev}.ts`, `src/pipeline/scan.ts`, `src/app.ts`,
  `src/server/index.ts`, `src/config.ts`, `src/settings/editable.ts`,
  `src/journal/journal.ts`, `src/core/indicators.ts`,
  `src/cli/verify-indicators.ts`, `dashboard/index.html`, tests beside each,
  `PROJECT.md`, `CLAUDE.md`.

TODO:
- Breakouts accept weak volume (HPE qualified on 0.77x); consider requiring
  volume at or above normal. Decide from the paper record, not the backtest.
- Run the first Claude reviews once a key is added and read their sources.

## [2026-09-22] — Settings, account size and leverage from the dashboard
- New **Settings** panel: account size, leverage, risk limits, trade plan,
  screen thresholds, AI and cost settings, each range-checked; saved to
  `config.json` as overrides only, applied without a restart, with a banner when
  a rescan is due.
- API keys (Jev, Anthropic) can be saved, tested and removed from the
  dashboard; written to `.env`, shown masked, validated so a pasted value cannot
  inject extra lines. Test uses a tiny Jev call and the free Anthropic Models API.
- Leverage: buying power = account × leverage scales the position cap and adds a
  total buying-power limit; risk per trade stays a percentage of the account.
  Tests prove leverage never lets the loss at a stop exceed the budget. The
  backtest stays a cash account.
- Account size now always comes from settings (portfolio file no longer freezes
  it); removed the `ACCOUNT_EQUITY` variable, which would have silently
  overridden the dashboard. Added a check that the minimum reward cannot exceed
  the first target (nothing could ever qualify). Hardened the config merge
  against `__proto__` keys. Removed the paper journal's unused portfolio state.
- Files: `src/settings.ts`, `src/settings/editable.ts`, `src/settings/env-file.ts`
  (+ tests), `src/core/risk.ts`, `src/engine/decision.ts`, `src/config.ts`,
  `src/app.ts`, `src/server/index.ts`, `src/backtest/engine.ts`,
  `src/portfolio/portfolio.ts`, `src/journal/journal.ts`, `dashboard/index.html`.

## [2026-09-22] — Manual Claude review, real positions separated from the paper record
- Claude no longer runs during a scan. Each stock has a **Check news with Claude**
  button (card and detail panel); the review is layered on the scan's own
  decision, can only move a stock to "not today", and is attached to that
  scan's paper trade to measure whether its warnings pay off.
- Fixed: the paper simulation was counted as the owner's holdings, so the
  dashboard said "Already held" for stocks never bought and sized new ideas
  against simulated positions. Added **My positions** (I bought it / I sold it /
  remove, live prices, stop and target alerts); decisions now size against
  confirmed positions only. The paper record is labelled as a simulation.
- Fixed: re-running a scan on the same day counted that day's own unfilled
  paper orders as held and emptied the buy list; a re-scan now replaces them.
- New endpoints `/api/deep`, `/api/portfolio/{buy,sell,remove}`; the prices job
  also refreshes confirmed positions.
- Files: `src/pipeline/review.ts`, `src/portfolio/portfolio.ts` (+ tests),
  `src/app.ts`, `src/server/index.ts`, `src/pipeline/scan.ts`,
  `src/engine/decision.ts`, `src/engine/deep-analysis.ts`, `src/config.ts`,
  `src/journal/journal.ts`, `dashboard/index.html`, docs.
- Removed `funnel.maxToDeepAnalysis` (no automatic Claude stage).
- TODO: first live Claude review once `ANTHROPIC_API_KEY` is added; the code
  path is unit-tested but has not yet run against the API.

## [2026-09-22] — Initial build of the AI Stock Advisor

- Built the full pipeline on the funnel principle from the design discussion:
  TradingView screen → fundamental gates → deterministic technical scoring →
  Jev (shadow mode) → Claude news review → buy / watch / avoid decisions.
- Core math with 226 tests: indicators (SMA, EMA, Wilder RMA, RSI, ATR, MACD,
  ADX, Bollinger, relative volume, pivots), risk and sizing, fill simulation,
  performance metrics with a significance check. No-look-ahead tests on every
  indicator and at portfolio level in the backtest.
- `npm run verify` reconciles SMA/RSI/ATR against TradingView's live values:
  40 of 40 matched to 0.0000%.
- Paper-trading journal records every "buy" automatically and compares results
  by what Jev and Claude said at signal time.
- Small one-year technical backtest (per the request not to spend heavily on
  long backtests). First result: rules +12.1% vs SPY buy-and-hold +19.6%,
  113 trades, p = 0.41 — no proven edge yet.
- Local dashboard (single HTML file, mobile-friendly, light/dark) and server.
- Files: everything under `src/`, `dashboard/index.html`, `scripts/`,
  `vendor/`, `PROJECT.md`, `CLAUDE.md`, `.env.example`, `package.json`,
  `tsconfig.json`, `.gitignore`, `.claude/launch.json`.

Decisions and findings during the build:
- TradingView has no 5-year growth estimates; the Finviz 5-year rules map to
  current-fiscal-year EPS and sales growth vs last year's actuals. 5-year gates
  are configurable but off.
- The scanner silently returns null for unknown column names, so every column
  was verified against the live endpoint.
- Found and fixed: `requiredBars` ignored the 52-week window; a floating-point
  rounding (1.9999999999999996 < 2) wrongly rejected ~3% of plans at the 2R
  minimum; fills at the entry limit could carry up to 1.25x the risk budget
  (shares are now sized at the worst acceptable fill); three oil refiners
  qualified at once (added 1-per-industry, 2-per-sector limits); Jev trust was
  gated on Score confidence, which is low whenever probability splits between
  neighbouring good levels (now gated on the action choice only).
- Jev disagreed with all five "buy" ideas on the first live scan and ranked
  candidates roughly opposite to the technical score (Spearman -0.30, n = 30,
  not significant). Kept in shadow mode until the journal shows its value.
- npm cannot install into this Google Drive folder (EBADF); runtime packages
  are vendored as esbuild bundles and tooling lives on local disk.
- Storage is atomic JSON files, not SQLite, because of cloud-sync locking.

TODO:
- Add an Anthropic API key to enable the Claude stage, then review its first
  few verdicts by hand.
- Let the paper journal accumulate trades before changing any rule; avoid
  tuning parameters to the single backtest window.
- Optional: Bulgarian localisation of the dashboard and engine messages.
