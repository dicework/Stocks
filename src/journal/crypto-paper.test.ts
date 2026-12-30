import { describe, it } from "node:test";

import { DEFAULT_CONFIG } from "../config.ts";
import { closeTo, equal, notNull } from "../core/testing.ts";
import type { CryptoTrade } from "../engine/crypto-account.ts";
import { coinOf, DAY0, marketOf, steps, wander } from "../engine/crypto-testing.ts";
import { advanceCryptoPaper, cryptoPaperRow, emptyCryptoPaper, paperKey, paperSymbols } from "./crypto-paper.ts";

const config = DEFAULT_CONFIG.crypto;
const n = 600;
const make = (count: number) => marketOf(coinOf("BTC", wander(n, 9, 0.002).slice(0, count)), [1, 2, 3, 4, 5].map((s) => coinOf(`C${s}`, wander(n, s, 0.001).slice(0, count))));

describe("The crypto paper record", () => {
  it("follows the ten strategies, the altcoin ones twice", () => {
    equal(Object.keys(emptyCryptoPaper(DAY0).accounts).length, 15);
  });

  it("buys nothing on the day it starts: only at the next open", () => {
    const { paper } = advanceCryptoPaper(emptyCryptoPaper(DAY0 + 400), make(401), DAY0 + 400, config);
    equal(Object.values(paper.accounts).every((a) => a.positions.length === 0 && a.value === 1 && a.day === DAY0 + 400), true);
  });

  it("comes out the same when the computer was off for a while", () => {
    const start = emptyCryptoPaper(DAY0 + 400);
    let daily = start;
    for (let d = 400; d < n; d++) daily = advanceCryptoPaper(daily, make(d + 1), DAY0 + d, config).paper;
    const late = advanceCryptoPaper(advanceCryptoPaper(start, make(431), DAY0 + 430, config).paper, make(n), DAY0 + n - 1, config);
    equal(late.problems, []);
    equal(late.paper, daily);
    equal(Object.values(daily.accounts).some((a) => a.trades.length > 0), true);
  });

  it("leaves an account where it is when a held coin has no candles, and moves the others", () => {
    const market = make(n);
    const base = advanceCryptoPaper(emptyCryptoPaper(DAY0 + 400), market, DAY0 + 500, config).paper;
    const key = paperKey("alt3", false);
    const account = notNull(base.accounts[key]);
    const gone = { symbol: "GONE", units: 1, paid: 1, enteredDay: DAY0 + 480, entryPrice: 1, stop: null, lastPrice: 1, sell: null, strongerThanBtc: null };
    const withGone = { ...base, accounts: { ...base.accounts, [key]: { ...account, positions: [gone] } } };
    equal(paperSymbols(withGone).includes("GONE"), true);
    const { paper, problems } = advanceCryptoPaper(withGone, market, DAY0 + n - 1, config);
    equal(problems.length, 1);
    equal([paper.accounts[key]?.day, paper.accounts.btc1?.day], [DAY0 + 500, DAY0 + n - 1]);
  });

  it("compares with Bitcoin from the first possible purchase on", () => {
    const btc = coinOf("BTC", steps(10, 100, 10));
    const paper = emptyCryptoPaper(DAY0 + 2);
    const t = (pct: number, strongerThanBtc: boolean): CryptoTrade => ({ symbol: "A", enteredDay: DAY0 + 3, exitedDay: DAY0 + 5, entryPrice: 1, exitPrice: 1, pct, btcPct: 5, reason: "x", strongerThanBtc });
    paper.accounts.alt4 = { day: DAY0 + 9, cash: 1.2, value: 1.2, positions: [], buys: [], trades: [t(10, true), t(-4, false), t(6, false)] };
    const row = notNull(cryptoPaperRow(paper, "alt4", btc));
    closeTo(row.netPct, 20);
    // Opened day 3 at 120, stands at 190.
    closeTo(row.btcPct, (190 / 120 - 1) * 100);
    equal([row.closed, row.won, row.beatBtc], [3, 2, 2]);
    equal(row.byStrength, { stronger: { trades: 1, averagePct: 10 }, weaker: { trades: 2, averagePct: 1 } });
  });
});
