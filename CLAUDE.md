# Project conventions: AI Stock Advisor

Read PROJECT.md first. These rules are specific to this project and add to the
global instructions.

## Non-negotiables

- **Mathematical correctness first.** Any change to a formula needs a test that
  would have caught it being wrong, and `npm run verify` must still reconcile
  with TradingView.
- **Alignment contract.** Indicator functions return arrays the same length as
  their input with `null` warm-up. Never shorten a series and realign it later.
- **No look-ahead.** Nothing may read a bar after the one being evaluated.
  Pivots carry `confirmedAt`; the in-progress session bar is dropped.
- **Only confirmed positions are holdings.** Decisions size against the live
  MT5 account when it is switched on, otherwise against `data/portfolio.json`;
  the paper journal is a simulation and must never be
  counted as something the owner owns.
- **Claude runs on request only.** Never add it back to the scan.
- **Jev reads text, never numbers.** Its questions are narrow yes/no questions
  about headlines and articles; arithmetic, dates and comparisons stay in code
  (TypeSafe's Jev 1.13 notes: "not a calculator"). Do not send it prices, ratios
  or growth rates. Article questions keep the "only the article's own news"
  rule; changing any question wording changes the cache version on purpose.
- **The MT5 bridge only reads.** `scripts/mt5_bridge.py` must never call
  `order_send` or any other trading function. Placing orders is a later stage
  that needs the owner's explicit go-ahead, a demo account first, and hard
  limits. Nothing may assume a particular broker, account or currency.
- **Every Claude point carries a source**, checked in code against the pages its
  searches returned. Do not remove the check or accept unchecked sources.
- **Models never size, stop or target.** Risk arithmetic lives in
  `src/core/risk.ts` and `src/engine/decision.ts` and stays deterministic.
- **Fail closed.** Missing data fails a gate; it never passes one silently.
- **Do not tune rules to the backtest.** One year is one regime. Changes are
  justified by correctness or by the paper journal, not by a better backtest.

## Running things

- Node 24 runs `.ts` directly (type stripping). Relative imports use the `.ts`
  extension. Enums, namespaces and parameter properties are not allowed
  (`erasableSyntaxOnly`).
- `npm test` after every change; `npm run typecheck` before finishing.
- npm cannot install into this synced folder. Do not try; use the toolchain in
  `%LOCALAPPDATA%\stocks-advisor-toolchain` (`scripts/toolchain.mjs`) and the
  bundles in `vendor/` (`npm run vendor` to rebuild).
- HTTP uses native `fetch` for TradingView's scanner and Jev (no axios: nothing
  can be installed here). Claude runs through the Claude Code program on the
  owner's own plan (`src/data/claude-code.ts`), never with an API key; that login
  is for the owner only.

## Layout and naming

- `src/core` holds pure functions with no I/O. `src/data` holds every network
  call. `src/engine` combines them into judgements; `src/pipeline` orchestrates.
- Tests sit next to their module as `*.test.ts` and use `node:test` with the
  helpers in `src/core/testing.ts`; tolerances are explicit digits.
- Every tunable number goes in `src/config.ts` and is validated there.
- User-facing strings are plain language for a non-professional trader.

## Off-limits without asking

- `vendor/*.cjs` (generated; rebuild, do not edit).
- `.env` (secrets).
- `data/journal.json` (the forward track record; never reset it once real use
  has begun).
- `data/portfolio.json` (the owner's real positions; only the owner changes it,
  through the dashboard).
