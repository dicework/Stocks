# AI Stock Advisor

A research and decision-support tool for swing-trading US growth stocks. Every
trading day it screens the market, scores candidates with deterministic
technical analysis, has a cheap AI model (Jev) read the recent headlines of the
best of them, and shows one of three answers per stock on a local dashboard. A
deeper Claude news review is available per stock, on request:

- **Buy**: every rule passes. Here are the shares, entry range, stop and target.
- **Watch**: a good stock at the wrong moment. Here is what to wait for.
- **Not today**: fails a rule that matters. Here is which one.

Two separate records:

- **My positions**: what you actually hold. With MetaTrader 5 switched on they
  come live from your MT5 account; otherwise only what you confirm with **I
  bought it** and close with **I sold it**. Decisions size against these alone:
  open risk, "you already own it", and the position, industry and sector limits.
- **Paper record**: a simulation. Every "buy" idea is followed automatically
  with real prices at its planned size, which builds a track record that could
  not see the future. It never counts as something you own. It is shown two
  ways (`src/journal/account.ts`):
  - **Every buy idea** measures the signals. Each scan sizes against your real
    positions only, so far more paper trades run at once than one account
    allows; read it in R, not dollars.
  - **Within your account's limits** replays the same orders, in the order
    they were placed (best ranked first within a scan), through one paper
    account of the size in settings. It keeps an order only when the position,
    industry, sector, total-risk and buying-power limits leave room for it
    whole; one that does not fit is skipped, never resized. Each order sees
    only what was known after its signal session: closed positions free their
    room, profit counts once realised, an unfilled order is carried at its
    limit price. Each paper trade shows whether the account took it, or which
    limit stopped it.
  - **Open trades that tend to move together**: industries, and sectors
    spanning several industries, holding two or more open paper trades, with
    their risk to the stops in both views.
  Results are measured against the account size in settings, as positions
  are; the record file's `startingEquity` is the size when it began.

It does not place orders and it is not investment advice. It exists to make
the owner's own decisions faster and better informed.

## Quick start

Requires Node.js 24 or newer. No `npm install` is needed to run it (see
[Dependencies](#dependencies)). Setting it up on a new computer, step by step
and in plain language: [INSTALL.md](INSTALL.md).

```bash
cp .env.example .env        # then add your keys
npm test                    # 732 tests
npm run verify              # our indicators vs TradingView's own numbers
npm run scan                # today's decisions (best after 16:15 New York time)
npm run daily               # Trends and Gold mines scans, and the daily report (best in the morning)
npm run world               # re-measure the eight world rules (only when a rule changes)
npm run server              # dashboard at http://127.0.0.1:8787
```

On Windows, double-click **start-dashboard.bat** to start the dashboard in the
background and open it in your browser (if it is already running, it just opens
it), and **stop-dashboard.bat** to stop it, together with the MT5 link. Stop
asks first if a scan or a Claude review is still running, asks the dashboard to
shut down cleanly, and forces it only if that fails. The dashboard's output goes
to `%LOCALAPPDATA%\stocks-advisor\dashboard.log`. Both scripts keep their logic
inline because this PC's PowerShell policy blocks script files. On a Mac the
same pair is **start-dashboard.command** and **stop-dashboard.command** (output
in `~/Library/Logs/stocks-advisor/`).

## Moving to another computer

Everything lives in this one folder: the code, the runtime library
(bundled in `vendor/`, so nothing needs installing), your settings
(`config.json`), your API keys (`.env`) and all your data (`data/`: the paper
record, scans, positions).

1. Stop the dashboard on the old computer.
2. Copy the whole folder to the new one, or open it there through a synced
   folder (Google Drive, OneDrive, Dropbox). Keep `.env` and `data/`: the keys
   and the paper record go with them.
3. Install Node.js 24 or newer from nodejs.org.
4. Start it: on Windows double-click `start-dashboard.bat`; on a Mac, the first
   time, open Terminal in the folder and run `chmod +x *.command` (copying or
   syncing loses the "can run" mark), then double-click
   `start-dashboard.command` (if macOS refuses it, allow it under System
   Settings → Privacy & Security → Open Anyway).

[INSTALL.md](INSTALL.md) has the same steps in more detail, with a
troubleshooting table.

MetaTrader 5 works only on Windows (MetaQuotes' Python package exists only for
Windows). On another Windows PC, install Python 3.12 (64-bit, the version tested
here; MetaTrader5 5.0.6180 has wheels for Python 3.6–3.14 on 64-bit Windows
only, and a new Python release can wait a while for one) and run
`py -m pip install MetaTrader5`, and have MT5 running and logged in. On a Mac
the rest of the app works and MT5 simply counts as off, even if Settings say
on; the dashboard notes it.

**One computer at a time.** Settings and data are shared through the folder, so
while the dashboard runs it holds `data/server.lock` naming the computer, and
refreshes it every two minutes. Another computer opening the same folder
refuses to start the dashboard, or a command-line scan, and says where it is
running. A clean stop frees the lock at once; after a crash the lock is
abandoned after ten minutes. After stopping on one computer, give the sync a
minute before starting on another.

Your API keys are in `.env` inside the folder, so a synced folder also stores
them in that cloud account. Do not share the folder with anyone; if you ever
do, replace the keys.

Daily routine: run a scan after the US close (23:15 Bulgarian summer time),
review the dashboard, ask Claude about any stock you are seriously considering,
place trades yourself with your broker, then press **I bought it** so the system
knows. **Update prices** refreshes your positions (with stop and target alerts),
the paper record and the follow-up of Jev's warnings.

## How a scan works

```
TradingView scanner      ~385 US stocks: price > $10, 3-month volume > 500K,
                         market cap > $300M, price above 20/50/200-day averages
fundamental gates        EPS and sales growth >= 25% this fiscal year,
                         no earnings in the next 5 days              -> ~85
price history            400 daily bars per stock, completed sessions only
technical engine         score 0-100, setup (breakout / pullback / trending),
                         technical gates                             -> ~30
news check               last 14 days of headlines for 40 candidates, those that
                         could be bought today first, then the best of those
                         still waiting for an entry (TradingView);
                         Jev flags takeovers, share sales, misses, forecast
                         cuts, regulator problems (shadow mode unless switched on)
decisions                buy / watch / avoid, sized jointly against your
                         confirmed positions (with MT5 on: only shares your
                         broker offers, sized from the MT5 account)

on request, per stock:
Claude (your own plan)   web-searched news and business review
```

### Technical score

Six factors, each mapping one measured quantity onto 0-1 by a stated rule,
weighted to 100 points (weights in `src/config.ts`):

| Factor | Weight | Measures |
|---|---:|---|
| Trend | 25 | 20 > 50 > 200-day averages, their slope, distance above the 200-day |
| vs market | 20 | 63-day return relative to SPY, aligned by date |
| Momentum | 15 | 63- and 21-day returns, MACD histogram direction |
| Volume | 15 | Volume vs its prior 20-day average, dollar volume (log scale) |
| Setup | 15 | Quality of the breakout or pullback pattern |
| Volatility | 10 | Average daily range inside the 1.5-5% band |

### Risk rules (deterministic, never model-driven)

- Stop: just under the last confirmed swing low, else 2 ATR below entry,
  clamped to 0.5%-12% of price.
- Targets: 2R and 3.5R, pulled inside known resistance (except breakouts).
- Size: the smallest of 1% account risk, 20% of the account per position,
  remaining portfolio risk (5% total), and 1% of daily dollar volume. Shares
  are sized at the worst acceptable fill, so risk never exceeds the budget.
- Portfolio: at most 5 positions, 1 per industry, 2 per sector, counted over
  your confirmed positions.
- Market below its 200-day average: risk per trade is halved.

### Model layers

- **Jev** reads each top candidate's recent headlines and answers seven narrow
  yes/no questions: has the company agreed to be acquired, is it selling shares
  or convertibles, did it miss or cut guidance, is there a regulator, recall,
  short-seller or accounting problem, was it downgraded, did it beat or raise,
  and (since 2026-10-15) is there a setback at the company itself, such as a
  lost customer or contract, a departing chief executive or finance chief, a
  failed product or trial, a lost court case or an outage. The setback answer is
  a warning only, like a downgrade: it never keeps a stock off Buy, and the
  follow-up below measures whether it should.
  It never sees prices or ratios: TypeSafe's notes on Jev 1.13 say it "is not a
  calculator", and the engine already measures those exactly. Headlines are
  filtered in code first (last 14 days, tagged with the stock, no round-ups, no
  duplicates); a stock with no headlines is not sent at all, so there is nothing
  to guess from. Checked on 26 hand-labelled stocks (2026-09-23): 15 of 15 real
  events found, 0 false alarms in 136 checks, including traps such as a company
  that is the buyer, bond (not share) offerings and price-target cuts.
- Jev also **reads each article in full** (`news.readFullArticles`), one at a
  time, for the six warning signs (all but beat or raise), because titles can hide the news ("Why is
  the stock moving?" over an earnings miss). Each question tells it to count
  only the article's own news, not events it recalls as background. A flag
  counts when the titles or any article report it, and the detail panel names
  the articles behind it. "Beat or raise" stays with the titles: articles recap
  past beats, which made full text noisy for it. On 72 stocks (2026-09-23) full
  text found every event the titles did plus two more that were real (an
  earnings miss, a downgrade behind a vague "cut"), and the background rule
  removed all three false flags it had raised (old news, a buyer-side merger)
  while keeping all seven real events. Each article is read once: answers are
  kept in `data/jev-articles.json` for the 14-day window and reused by later
  scans. The text comes from TradingView's story pages, cut to 6,000
  characters; nothing of it is stored or shown, only the link.
- Jev runs in **shadow mode** by default (`funnel.jevAffectsRanking: false`):
  flags show as warnings and are recorded with every paper trade but do not
  change decisions. Switched on ("Let Jev affect decisions"), a stock can be a
  buy only after Jev has read its news and found none of the four red flags
  (agreed takeover, share sale, miss or forecast cut, regulator/accounting). A
  red flag moves a buy to the watch list, and so does a stock Jev could not
  check (headlines unavailable, a Jev error, outside the top `maxToJev`, or no
  Jev key): fail closed. A downgrade is only a warning and good news changes
  nothing. Jev never touches the score, the ranking, the stop or the size. An
  answer counts as Yes from `funnel.jevFlagProbability` (0.7). The backtest
  always runs with the switch off, since past news is never checked.
- **Which stocks Jev reads.** The `maxToJev` (40) news checks go first to the
  setups that could be a Buy today (breakout, pullback, a triggered correction),
  by score, then to the waiting ones (`continuation`, `correcting`), which can
  only be Watch. Before 2026-10-15 they went by score alone, and on the
  Corrections tab the waiting stocks took most slots: triggered entries that
  scored lower were never read and, failing closed, never became Buy.
- **Did Jev's warnings come true?** (`src/journal/followup.ts`,
  `data/jev-followup.json`). With Jev deciding, flagged stocks never become
  paper trades, so the paper record cannot compare them. Instead every stock
  Jev read, bought or not, is followed for 10 and 20 sessions after its scan
  and compared with SPY over the same dates (aligned by date). Groups: flagged,
  clear, no headlines, and each red flag. A stock counts again in the same
  group only after 28 days, so overlapping windows are not counted twice; a
  re-run of a day replaces it. Each scan adds its stocks; **Update prices**
  fills the results (from 14 days after the scan). Flagged minus clear is
  tested with Welch's t; no verdict below 30 stocks in either group. Built
  once from the saved scans; assessments under the retired questions
  (2026-09-21) are left out. Shown under "Do Jev and Claude help?". A fold
  below it compares, for every question, the stocks Jev said yes to with those
  it said no to (a stock whose scan never asked a question is left out of it),
  and splits the stocks by how sure Jev was of its most likely warning sign:
  under `funnel.jevUnsureFrom` (0.3), from there to the flag threshold, and
  above it. The file is version 2; an older one is rebuilt from the scans.
- **Worth a Claude check.** A decision carries `claudeCheck` when a Claude
  review could settle something Jev could not: a Buy whose most likely warning
  sign Jev rated between `funnel.jevUnsureFrom` and the flag threshold, or a
  stock Jev's gate kept off Buy on a warning read from titles alone, with no
  full article behind it. The card, the Watch row and the stock panel show
  "Worth a Claude check" with the reason. It is a label: Claude still runs
  only when you press the button, and its review cannot turn a Watch into a Buy.
- The dashboard shows Jev's answers as its questions in plain words, each with
  Yes or No, how sure it was, and for a Yes the articles it came from.
- **Claude** (`claude-opus-5-6`, up to 3 web searches) runs only when you press
  **Check news with Claude** on a stock (card or detail panel), because each
  review uses part of your Claude plan's limits. It runs through the Claude Code
  program (see "Claude on your plan"). It reviews
  news and the business, argues against the trade, and returns a structured
  verdict. It gets the scan's numbers (labelled with their real periods), the
  plan, the market state and the stock's headlines, re-read at review time.
  Guarding against invented facts: the prompt forbids events from memory and
  demands a source for every point, and code then checks each cited URL against
  the pages its searches actually returned and the headlines it was given.
  Points citing anything else are marked "source not found" on the dashboard,
  and a "supports" verdict with no real news source counts only as a note.
  Since 2026-10-15 Jev also **reads the page each news point cites**
  (`src/pipeline/check-sources.ts`, `src/engine/source-check.ts`,
  `src/data/pages.ts`). Code fetches the page (public http/https only, every
  redirect checked, 10 s, 2 MB, html or text) or, for a headline, the
  TradingView story, and checks that every number in the point appears on it.
  Jev sees the point with its numbers replaced by "[number]" and up to three
  6,000-character stretches of the page, and answers whether the page states
  that event about the company. ✓ on the page: Jev at least
  `deepAnalysis.pageConfirmAt` (0.7) and no number missing. ⚠ not stated on
  the page: Jev below `deepAnalysis.pageRejectBelow` (0.3); such a point no
  longer counts as news backing, withholds ★ Strong and adds a warning. Anything
  between, or a number not found, is "unclear": a rounded figure is the usual
  cause. Pages that block readers or fail are "could not be read" and change
  nothing; without a Jev key nothing is read. The check runs before the review is
  saved, so the review is never lost if it fails. Tried on the 8 saved
  reviews (2026-10-15, pages read days later): of 104 cited points, 30
  confirmed, 12 not stated, 18 unclear, 44 unreadable (sites such as
  Investing.com, CNBC and Yahoo refuse automated readers).
  It is layered on the scan's own decision (re-running replaces the previous
  review): "argues against" moves the stock to "not today"; anything else only
  adds context. It never sets size, stop or target. Its verdict is also
  attached to the stock's paper trade from that scan, so the paper record shows
  whether its warnings pay off.
- **Reviews are kept for good** in `data/claude-reviews.json`, saved the moment
  each one finishes (it has used up part of the plan), apart from the scan files. Every new
  scan attaches each stock's newest review. One made for an earlier scan is
  marked with its date and keeps shaping the decision for `news.lookbackDays`
  (14) after it was made, the same window the news is read over; after that it
  is shown for reference only. The paper record still follows the rules' own
  decisions, taken before any review. A review that finishes after a new scan
  has started is kept and shown with that scan. The stock's panel lists its
  earlier reviews.
- **Several stocks at once**: above the Buy list, **Ask Claude about** picks
  the Buy list, the top 5, 10 or 20, or everything on Buy and Watch, and
  reviews only those without a review from this scan. It shows how long it will
  take and asks for confirmation, runs two
  at a time, saves each result as it arrives, and can be stopped at any point;
  reviews already running finish.
- **★ Strong** marks a review that supports the trade with conviction of at
  least 4/5 (`deepAnalysis.standoutMinConviction`), has at least one positive
  backed by a page its searches returned, not one point with an unchecked
  source, and not one point Jev found not stated on its page. It is a label only: it never changes status, size, stop or target.

## MetaTrader 5 (read-only)

**Settings → MetaTrader 5 → Use my MT5 account** connects the terminal running on
this computer through `scripts/mt5_bridge.py`, which uses MetaQuotes' official
`MetaTrader5` Python package. The bridge has no trading functions: it cannot
open, change or close anything, and no password passes through it; it attaches
to the terminal you have logged in. For extra safety, log in with the investor
(read-only) password.

While it is on:
- **My positions** shows the account live (every 5 seconds): each position's
  result in the account currency and in R, stop and target, and alerts for a
  missing stop, a price close to the stop or target, a position opened with more
  risk than planned, the 20-session time limit, and, for stocks in the latest
  scan, a close below the 50-day average, earnings within a week and Jev's news
  flags. Currencies and other instruments are shown and count toward total risk,
  but not toward the share limits.
- Decisions size against the MT5 account: equity is the lower of balance and
  equity (open gains never enlarge a trade), converted to dollars at the
  broker's own quote; open risk is each position's loss from entry to its stop,
  measured by MT5 itself. A position without a stop counts at the widest stop
  the rules allow.
- Only shares the broker offers can be bought: stocks are matched to the
  broker's symbols by ISIN (a broker may call NVDA "NVIDIA"), and where a share
  is listed several ways the one cheapest to hold overnight is used. The list is
  cached in `data/mt5-symbols.json` and re-read weekly or when the account's
  server changes.
- Leverage stays your own limit (Settings), and with MT5 on each share is also
  held to the broker's limit for it: MT5 reports the margin every share needs
  (on the demo account most US shares need 5%, some 20%, and a few 100%, i.e.
  no leverage), so a position never uses more leverage than the broker allows on
  that share, nor more margin than the account has free. A share whose margin
  MT5 cannot state counts as needing full margin. The account's own "1:500" is
  for currencies and is never used for shares.
- A scan stops, rather than guess what you hold, when MT5 is on but not reachable.
- Switching MT5 on or off changes the tiles, **My positions** and the card
  buttons at once; share counts and which stocks can be bought change with the
  next scan. The Buy list says what its sizes came from, and a banner says when
  that no longer matches the MT5 switch.

Nothing is tied to one broker or account: currency, symbol names, volume steps
and financing are read from whichever account is logged in. MT5 reports each
share's overnight financing; set **Settings → Costs → Overnight financing** to
match, so the paper record and backtest pay it too.

## Mathematical correctness

- Every indicator returns an array aligned 1:1 with its input, `null` during
  warm-up. Tests prove no indicator changes when later bars arrive.
- Conventions follow TradingView/Pine (EMA and Wilder seeds, TR[0] = high - low,
  population standard deviation for Bollinger Bands). `npm run verify`
  reconciles SMA 20/50/200, EMA 20/50, RSI, ATR, MACD and its signal, ADX and
  DI, and Bollinger Bands against TradingView's own values on 12 stocks. At the
  last check (2026-09-23, market closed) all 152 values matched to 0.0000%.
  TradingView seeds DMI differently on listings with under a year of bars (up to
  about 2% on a 70-bar history, fading as bars accrue); the engine analyses
  nothing shorter than 252 bars and does not use ADX.
- Every value sent to Jev and Claude was recomputed independently from raw bars
  for the 29 stocks of the 2026-09-21 scan: all matched to floating-point
  precision.
- The in-progress daily bar is always dropped (decided on the New York calendar).
- Sample standard deviation for Sharpe and volatility; Sortino divides by all
  observations; the R:R check is exact where the target is exact by construction.
- Fills are conservative: next open, gap-throughs exit at the open, a bar that
  touches both stop and target counts as a stop, slippage and commission on both
  sides, and overnight financing for every calendar night held when configured
  (a yearly rate on the value at entry, 360-day year, as CFD brokers charge it).

## Data limitations

- TradingView publishes no 5-year growth estimates and nothing beyond the
  current fiscal year, so the original Finviz "EPS next Y / next 5Y / sales next
  5Y > 25%" rules map to current-fiscal-year EPS and sales growth versus the last
  reported year (same street basis). The 5-year gates exist but are off.
- Growth from a zero or negative base is undefined and fails the gate.
- The scanner's live price and the completed daily bar differ during market
  hours. Scan after the close for a consistent picture.
- The TradingView library is unofficial and may break when TradingView changes
  its protocol. Everything talks to `MarketDataProvider`, so one file changes.

## Corrections tab (buying the dip)

A second strategy on its own tab, kept apart from the momentum list: its own
scan (`data/dip-scan.json`, `data/dip-scans/`), paper record
(`data/dip-journal.json`), backtest (`data/dip-backtest.json`) and a
completely separate account: its own size, positions (`data/dip-portfolio.json`)
and risk rules (`dipRisk` in `config.ts`, Settings → Corrections account). A
purchase on one tab never counts against the other. MetaTrader 5, when on, is
the Momentum account. The rules (`src/engine/dip.ts`, settings under `dip` in
`config.ts`), all as of the bar evaluated:

- the same growth and liquidity screen, but only "above the 200-day average"
  (a stock in a correction is below its shorter averages);
- long-term uptrend intact: close above the 200-day, 50-day above the 200-day;
- a leader: its 3-month high within 5% of its 52-week high;
- a correction: the lowest low of the last 10 bars 8–30% below that 3-month
  high (shallower is an ordinary pullback, left to the momentum list; deeper
  usually means the trend is breaking);
- the entry trigger, `dip.trigger`:
  - `oversold-close` (default): a 2-day RSI at or below 10 at the close, as in
    Connors' rule. The earliest entry. Its stop is the 2-ATR volatility stop,
    since the low may still be forming.
  - `reversal-day`: oversold within the last 3 days, then a close above the
    previous day's high.
  - `reclaim-fast`: a close back above the 20-day average.
  Until the trigger, a stock waits on Watch ("In a correction, …").
- The same risk rules as the momentum list. For the reversal and reclaim
  entries the stop goes just under the correction's low even when that is
  wider than 2 ATR (`structurePreference: "always"`), since the trade depends
  on that low holding. Capped at 12%.
- The owner's Corrections account: $2,500, 4× leverage, 5% per trade, 10
  positions, 50% total risk, target 1:4 (Momentum: $2,500, 3%, 5, 15%, 1:2).
- Each scan records a fingerprint of the settings that shaped its list
  (`scanSettingsKey`: the list's own account and rules plus the shared screen,
  news and costs; not the other list's, Claude's or the MT5 link's). The
  "Settings changed after the last scan" banner compares it, so changing one
  tab's settings flags only that tab. Scans made before the key existed fall
  back to the settings file's time.
- The score only ranks (minimum 0). Its factors: trend room, leadership
  against the market over 126 days, depth (shallower is stronger), the turn
  (close location and volume) and volatility fit.
- Jev reads 30 days of news (up to 40 headlines) instead of 14, so it sees what
  started the fall. Its check decides on this tab by its own switch
  (`dip.jevDecides`, on by default), separate from the momentum list's shadow
  setting. A correction caused by bad news is the one not to buy: results that
  disappoint tend to keep weighing on a price for weeks. It fails closed like
  the momentum list: a stock Jev could not check waits.
- Claude reviews work as on the momentum tab: one stock or a batch, kept for
  good. Each review stays with the list it was asked from, since its verdict
  weighs that list's plan; the stock panel's history lists both. A review keeps
  counting for this list's news window (30 days).

First live scan (2026-09-23 close): 906 stocks above their 200-day → 122 with
the growth rules → 67 in a qualifying correction → 36 news-checked. It found 3
Buy ideas (DINO, LPG, FRO). MPC would have been a fourth, but Jev read a
regulator problem and a downgrade in its news, so it waits. The first run's
news check cost about $0.025 for 561 articles; a rerun cost $0.002.

**How the default was chosen.** Three textbook entries were fixed before any
test, then run on the same universe, fills and costs (default settings,
$10,000). The period was 2025-08-29 to 2026-09-23, with SPY +19.0%.

| Rules | Top 150 | Next 150 (unseen) | Top 150, halves | Next 150, halves |
|---|---|---|---|---|
| Momentum | 115 trades, +0.19R | 134, +0.05R | +0.34 / −0.01 | +0.31 / −0.21 |
| Oversold close | 90, +0.18R | 97, +0.23R | +0.12 / +0.23 | +0.30 / +0.14 |
| Reversal day | 92, +0.02R | 94, +0.11R | −0.02 / +0.05 | +0.27 / −0.04 |
| Back above 20-day | 77, +0.05R | 82, +0.24R | −0.08 / +0.21 | +0.41 / +0.10 |

The oversold close was the only entry positive in all four slices, and it
agrees with the longest published record (Connors). Waiting for confirmation
gave up the first bounce. Standard errors are about ±0.15R, so nothing here is
proven: the pick is informed by the test, and only the paper record can
confirm it. With the owner's settings ($2,500, 3% risk) the same rules made
+13.0% on 92 trades (+0.06R). The $1 minimum commission on about $500
positions costs roughly 0.08R per trade.

## The Trends tab

For holding months, not weeks. It follows eight themes kept by hand in
`src/engine/themes.ts` (memory and storage, AI chips, robotics, power and grid,
cybersecurity, space and defence, biotech, quantum computing), about 175 companies,
young and loss-making ones included. **Every number below is a starting point set by
judgement, not fitted to past prices and not proven.** They are in `config.ts` under
`trends`.

- **Scan** (`src/pipeline/trends.ts`): one request for the figures, then 400 daily
  bars per company and for SPY and QQQ. It stores raw facts only. Stages, scores,
  labels and plans are worked out from them by `evaluateTrends`, a pure function,
  so a new review or a recorded purchase changes the page at once. A price that is
  not from the market's last session decides nothing.
- **Theme stage** (`theme-stage.ts`), from medians: **Crowded** when at least 70% of
  the stocks are above their 200-day average and the typical one is at least 25%
  above it; **Growing** when typical sales growth is at least 15%, at least half are
  above the average and the typical stock beat the S&P 500 over six months;
  **Early** when sales grow and speed up and the typical stock beat it over three
  months; else **Fading**.
- **Company score** (`company-score.ts`): sales growth and whether it speeds up 25;
  cash, debt and margins 20; price for its growth 20 (company value in years of
  gross profit per 10% of growth); strength against the market and its theme 15;
  insiders and funds 10; new shares and news 10. What cannot be measured earns
  nothing and is shown as not checked. Companies with sales under $50M a year get no
  points for growth or price. The insider points and half of the last ten come only
  from a Claude review, so an unreviewed company can reach 85 at most.
- **Labels** (`trend-label.ts`). Not held: **Buy** (score of 70 or more, theme Early or
  Growing, above the 200-day average but by no more than 40%, no earnings within 5
  days, no sharp drop in sales growth, no warning from Claude), **Wait** (one is
  missing, and it says which) or **Pass** (score under 45). Held: **Sell** on the stop,
  a close below the 200-day average, a sharp drop in sales growth, or a serious problem
  or a "Get out if" point that came true, found by Claude on a page it read; else **Hold**. After a stock split the
  recorded stop is not trusted, and the page says so.
- **Plan**: the tab's own account (`trends.equity`, 1% risk, at most 10% per company,
  10 positions, 3 per theme), a stop of 4 average daily ranges kept between 5% and
  25%, halved risk while SPY is below its 200-day average. No target.
- **Claude** (`trend-review.ts`): a review of one company, and a weekly summary, both
  on request, every point with a source checked in code. Insider buying and serious
  problems count only when that check passed. A review counts for 30 days. It names at
  most three "Get out if" points, and the next review checks each of them
  (`breakerChecks`): one that happened stops a Buy, and says Sell on a company the owner
  holds when a page Claude read proves it. It stays on the list for the review after
  that, and a point Claude gave no answer to counts as not checked. Nothing else follows
  these points, so `askAgain` says when to ask again: after new results, after 30 days,
  or when a company the owner holds was never reviewed; the daily report repeats it. A review also
  carries a short version (`inShort`: what it does, best reason, biggest worry, what to
  watch) in everyday words. A company's panel opens with that, says what the tool
  follows by itself, what only a review checks and what is left to the owner, and folds
  the rest away. There is
  no free source of insider trades the app may read by itself, so they are only known
  after a review.
- **Paper record** (`src/journal/trend-paper.ts`): follows the Buy and Sell labels from
  the first scan on, within the account's limits (a Buy is skipped when not even one
  whole share fits the risk limit, which is common for expensive shares in a small
  account). It starts with `trends.equity` and takes over a changed size only until its
  first purchase. It buys and sells at the first open after the label was worked out, with
  costs, next to SPY and QQQ (dividends left out for all three). It also follows every
  label for 1, 3 and 6 months, bought or not. No verdict under 30 results. It can only
  act on what a scan saw, so scan at least weekly.
- **World rules** (`world-rules.ts`, "The world now"): eight links between a price (oil,
  natural gas, copper, gold, the US dollar, the US 10-year rate) and a group of companies.
  **Background only: they change no score, label or size.** The scan reads the six prices;
  one that fails is named under the data problems and never costs the scan. A line appears
  only when the price made a big move in a year (20%, 5% for the dollar, 0.5 points for
  the rate), and an effect only when the group did better or worse than SPY, as the rule
  says, in at least 60% of at least 24 past months with such a move. Those limits were
  fixed before measuring. The months overlap, so they are fewer independent cases than
  they look. `npm run world` measures again and points out what differs from the numbers
  kept in the rules. Three rules hold in one direction only (gas falling, rates rising for
  property, rates falling for regional banks) and stay silent in the other; gold and copper
  have too few falls to say. In the monthly test every link was back to about 50% a month
  later, so it is no buying signal. The oil line on petrol, transport, goods and food
  comes from official US prices (FRED, since 2000).
- **Connections** (`connections.ts`): who buys from a company, who sells to it, whom it
  depends on, who competes with it, and which scarce thing it needs. Looked up by a second
  Claude run beside a review, only when there is no map yet or it is older than 90 days;
  when it fails, the review still counts. A link stays only when its page was among the
  search results, at most four per kind; the page says how many were left out. Whether a
  link is worth anything for returns is not tested, and it changes no label either.
- Files: `trend-scan.json`, `trend-reviews.json`, `trend-connections.json`, `trend-summaries.json`,
  `trend-portfolio.json` (your positions), `trend-log.json` (what changed) and
  `trend-paper.json`, all in `data/`.

## The Gold mines tab

A small side bet next to an S&P 500 fund: smaller companies that could grow many times
over, an equal stake in each, held for years. **On paper only**: the tab records no
purchases of the owner's. No Claude and no news check is part of it. The numbers are in
`config.ts` under `gold`; they come from studies of past winners, are not fitted to past
prices and are not proven.

- **What the rules rest on.** [Yartseva 2025](https://www.open-access.bcu.ac.uk/16180/)
  studied 464 US stocks that rose tenfold or more in 2009-2024: spare cash against the
  price mattered most, then small size and profitability; past growth, debt and buybacks
  did not predict. It only looked at companies already known to have won, so its "near
  the 12-month low" rule was left out.
  [Bessembinder](https://news.wpcarey.asu.edu/20180917-do-stocks-outperform-treasury-bills):
  about 4% of US companies made all gains above government bills since 1926, so holding
  few companies probably misses them. The best stocks fell by a third on average
  [within their winning decade](https://firstlinks.com.au/drawdowns-even-gods-portfolio-cant-avoid),
  so there is no price stop.
- **What speaks against it.** Real funds on similar ideas, price only, to 2026-12-23: CALF
  8.9% a year against 12.3% for SPY (since 2017), AVUV 11.8% against 13.3%, COWZ 10.5%
  against 12.5%. None of the seven checked beat it. The page says so.
- **Search** (`src/engine/gold.ts`, one request, no price history): value of $300M to $10B,
  sales of $50M, no finance, commodity, shipping or utility companies (gold miners are
  therefore left out), $3M traded a day, sales up 10% in the last quarter and year, gross
  margin of 30%, an operating profit and spare cash, at most 5% new shares, debt of at
  most 4 years of cash flow, 0 to 50% above the 200-day average. A missing figure fails.
  Spare cash above 20% of the company's value is treated as a data error.
- **Score**: spare cash against the price 40, profit on assets 30, small size 15, one-year
  return above SPY's 15. It only decides who comes first.
- **Paper record** (`src/journal/gold-paper.ts`): `budget / maxPicks` per company in parts of
  a share, at most 20 companies, 5 new ones in 30 days, 2 per industry, 5 per sector.
  Bought and sold at the first open after the scan that planned it, with costs. It sells
  when sales of the last four quarters shrink, when the company loses money and burns
  cash, when it issues more than 15% new shares, or when it has had no price for 30 days.
  Each pick stands next to the same money in SPY from the same open; dividends are left
  out for both. The result is also shown without its best pick. No verdict until 20
  picks were sold or held for a year.
- **New shares** are the larger of the last year's and the last quarter's change, here and
  on the Trends tab: for a company without a year before, the provider reports 0.
- Files: `gold-scan.json` and `gold-paper.json` in `data/`. A scan only plans; one missed for
  weeks delays purchases and sales.

### The daily report

`npm run daily` (`src/app-daily.ts`, worded by the pure function in
`src/pipeline/daily-report.ts`) runs the Trends and Gold mines scans and writes one page to
`data/reports/<trading day>.md`: what needs attention (Sell, Buy, results due), the
owner's positions by distance to their stop, what changed since the report of the
trading day before, companies close to a Buy, the themes, fast growers in none of the
themes, the paper record, the Gold mines paper part, data problems and "The world now"
(last, so that the other sections keep their numbers). When the Gold
mines scan fails, the rest of the report still comes. Repeating a day compares with the same
earlier day, so nothing is lost. `daily-reports.json` keeps what the next one needs.

- **Fast growers outside the lists**: one search of all US-listed companies (sales up
  40% or more in the last quarter and over the last year, sales of $100M, value of
  $1B, gross margin of 20%, above the 200-day average). They are listed, never scored;
  four or more in one industry are pointed out as a possible new theme. Finance is
  left out. The numbers are under `trends.discovery`.
- **The €500 column** scales the paper record's percentages (`trends.example`). It
  is not an account: at that size whole shares hardly fit the risk limits.
- It uses no model. On the owner's computer a scheduled task of the Claude app
  (`stock-advisor-daily-report`, Tuesday to Saturday morning) runs the command and
  tells the owner what it says. The task reads the finished report; Claude is still not
  part of the scan and changes no score or label.

## Claude on your plan

`src/data/claude-code.ts` starts the Claude Code program installed on this computer
(`claude -p`), signed in with the owner's own Claude plan, and asks it for one
structured answer. It may search the web and nothing else: no files, no commands, no
settings or plugins, in an empty temporary folder. Every `ANTHROPIC_*` and `CLAUDE*`
variable that could switch it to an API key is removed first, and a run that reports
an API key is stopped. The searches and result pages are read from its output, so each
source can be checked. Runs count towards the plan's normal limits. The login is
personal: anyone else using the app signs in with their own plan.

## Backtest

`npm run backtest` tests the technical rules on the 150 largest liquid stocks
(no trend or growth filter, to avoid selecting on the outcome) over roughly one
year; `npm run backtest -- --dip` does the same for the Corrections tab. It
deliberately excludes fundamentals, Jev and Claude, which cannot be tested
without hindsight. First run (2025-08-27 to 2026-09-21): rules +12.1%, buying
and holding SPY +19.6%; 113 trades, +0.11R average, p = 0.41. No proven edge.
Treat the system as a research tool until the paper journal says otherwise.

## Architecture

```
src/
  core/        pure math: stats, indicators, risk and sizing, fills, metrics
  engine/      technical scoring, filters, decisions, headline selection,
               Jev news check and Claude review; themes, stages, company
               scores and labels of the Trends tab, its world rules and
               connections; the Gold mines search
  data/        TradingView provider (scanner, bars, news, ISIN lookup), Jev
               client, Claude Code runner, MT5 bridge runner, vendored-package loader
  pipeline/    the daily scan (funnel orchestration), the Trends scan and its daily report
  journal/     paper records (simulations) and their reports
  portfolio/   your positions: hand-entered, or live from MT5 with alerts
  backtest/    the one-year technical backtest
  store/       atomic JSON files under data/
  cli/         scan, daily, world, journal, backtest, verify-indicators
  server/      local dashboard server and its live MT5 link
  config.ts    every threshold, with validation
  settings.ts  .env, config.json overrides, API clients
  app.ts       flows shared by CLI and server; app-trends.ts for the Trends tab,
               app-gold.ts for the Gold mines tab, app-daily.ts for the daily report
dashboard/     single-file dashboard (no build step)
vendor/        single-file bundles of the runtime dependencies
scripts/       typecheck, vendor rebuild, toolchain lookup, read-only MT5 bridge (Python)
data/          scans, journal, backtest (created at runtime, not committed)
```

Storage is plain JSON with atomic writes rather than SQLite, because the
project lives in a synced cloud folder where database file locking is unsafe.
Every rename and delete retries for about two seconds while a sync client holds
the file (`withFileRetry`). Google Drive was seen refusing to delete the lock
just after it was rewritten ("EPERM"). The lock's heartbeat and release never
throw: a lock that cannot be removed is marked stale instead.

## Server API

Local only, bound to `127.0.0.1:8787` (`PORT` in `.env` or the environment
overrides the port). If the port is taken, the server frees its lock and exits
with a message suggesting another one.

| Method | Path | Purpose |
|---|---|---|
| GET | `/` | The dashboard |
| GET | `/api/state` | Latest scan, journal report, backtest and Jev follow-up (`jevFollowUp`) of both lists (the Corrections tab's under `dip`), settings, job status, MT5 view |
| GET | `/api/mt5` | The live MT5 account view only; the dashboard polls it every few seconds |
| POST | `/api/scan` | `{strategy?: "momentum" \| "dip"}`: start a scan job for one list |
| POST | `/api/journal` | Update prices of your positions and both paper records, and fill the Jev follow-up |
| POST | `/api/deep` | `{symbol, strategy?}`: start a Claude review of one stock from that list's latest scan (headlines are re-read first) |
| POST | `/api/deep/batch` | `{top, strategy?}`: review the first `top` Buy and Watch stocks of that list that have no review from this scan |
| POST | `/api/job/stop` | Stop a running batch after the reviews in progress |
| POST | `/api/portfolio/buy` | `{symbol, shares, entryPrice, stop?, target?, strategy?}`: record a purchase (stop and target default to the plan in that list's scan) |
| POST | `/api/portfolio/sell` | `{id, exitPrice}`: record a sale |
| POST | `/api/portfolio/remove` | `{id}`: delete an open position recorded by mistake |
| GET | `/api/reviews?symbol=X` | Every saved Claude review of one stock, newest first |
| GET | `/api/settings` | Editable settings with current values, and masked key status |
| POST | `/api/settings` | `{values?: {path: value}, keys?: {NAME: key or null}}`: save settings and keys |
| POST | `/api/settings/test` | `{name}`: check a saved key against its service, or `claude` for the plan's sign-in |
| GET | `/api/trends` | Everything the Trends tab shows |
| POST | `/api/trends/scan`, `/api/trends/summary` | Start a Trends scan, or Claude's weekly summary |
| POST | `/api/trends/review` | `{symbol}`: start a Claude review of one Trends company, and look up its connections when they are missing or old |
| POST | `/api/trends/buy`, `/sell`, `/remove` | `{symbol, shares, entryPrice, stop?}`, `{id, exitPrice}`, `{id}`: the Trends account's positions |
| GET | `/api/gold` | Everything the Gold mines tab shows |
| POST | `/api/gold/scan` | Start a Gold mines search and update its paper record |

All POST endpoints require the header `x-advisor-action: 1`. Jobs (scan, prices,
review) run one at a time; the dashboard polls `/api/state` while one runs.

The custom header blocks other websites from using up your Claude plan through
the browser.

## Configuration

### Environment (`.env`)

| Variable | Purpose |
|---|---|
| `TYPESAFE_API_KEY` | Enables the Jev layer |
| `DEEP_ANALYSIS` | `off` switches every Claude feature off |
| `CLAUDE_CODE_PATH` | Where the `claude` program is, when it is not found by itself |
| `ADVISOR_TOOLCHAIN` | Location of dev tooling when `node_modules` cannot be installed |
| `ADVISOR_PYTHON` | Python with the `MetaTrader5` package, for the MT5 bridge (default `py` on Windows) |
| `PORT` | Dashboard port |

Keys can also be added, replaced, tested and removed from the dashboard
(**Settings → API keys**). They are written to `.env`, take effect without a
restart, and are only ever shown masked. Saving a key does not ask for a
rescan; only changes to the settings in `config.json` do.

### Settings (`config.json`, optional)

Easiest from the dashboard (**Settings**): account size, leverage, risk limits,
trade plan, screen thresholds, AI and cost settings, each with a range check.
The file keeps only values that differ from `src/config.ts` `DEFAULT_CONFIG`;
it can also be edited by hand (unknown keys are rejected). A saved change
applies to the next scan; the dashboard says when a rescan is due.

**Leverage** sets buying power = account × leverage. It scales the position
size cap and adds a total buying-power limit, but the loss at a stop stays at
the risk-per-trade percentage of the account. A gap through a stop costs more
with larger positions, and margin interest is not modelled. The backtest always
simulates a cash account.

```json
{ "risk": { "equity": 25000, "riskPerTradePct": 0.75 }, "deepAnalysis": { "effort": "medium" } }
```

## Costs

- TradingView data: free (anonymous access).
- TradingView news headlines: free.
- MetaTrader 5 link: free; it reads the terminal on this computer.
- Jev: about 1,100 input tokens per stock for the titles and about 1,500 per
  full article, at $0.042 per million. A first scan that reads every article
  costs about $0.04; later scans pay only for new articles, well under a cent.
- Claude: nothing on top of your Claude plan; reviews and summaries count towards
  its 5-hour and weekly limits.

## Dependencies

Runtime: `@mathieuc/tradingview` (price history over TradingView's WebSocket).
For Claude: the Claude Code program, installed separately. (`vendor/anthropic.cjs`
is left from earlier versions and no longer used.) Dev: `typescript` (type checking only; Node 24 runs the
TypeScript directly), `@types/node`, `esbuild`. Optional, for MetaTrader 5:
Python 3 on Windows with MetaQuotes' `MetaTrader5` package
(`py -m pip install MetaTrader5`).

On a normal disk, `npm install` provides them. This folder is on a synced drive
where npm cannot write `node_modules`, so the runtime packages are also
committed as single-file bundles in `vendor/` (loaded automatically when
`node_modules` is absent; rebuild with `npm run vendor`), and dev tooling lives
in `%LOCALAPPDATA%\stocks-advisor-toolchain` (see `scripts/toolchain.mjs`).
Tests use Node's built-in runner.
