import { describe, it } from "node:test";

import type { CoinHistory } from "../core/coin-history.ts";
import { dayText } from "../core/coin-history.ts";
import { closeTo, equal, isNull, notNull } from "../core/testing.ts";
import { coinAgainst, signalsAt } from "./crypto-signals.ts";
import { type Entry, type Rules, standardSettings, STRATEGIES, type StrategyDef, strategyById } from "./crypto-strategies.ts";
import { coinOf, DAY0, flat, marketOf, wander } from "./crypto-testing.ts";

const N = 10;
const last = DAY0 + N - 1;
const BTC = coinOf("BTC", flat(N));
/** An altcoin rule that buys and sells what it is told, by day. */
const scripted = (buys: Record<number, Entry[]>, sells: Record<number, CoinHistory> = {}, picksOn: Rules["picksOn"] = () => true): StrategyDef => ({
  id: "alt1",
  group: "altcoin",
  name: "Test",
  traderName: "",
  idea: "",
  settings: [],
  describe: () => ({ buy: [], sell: [] }),
  build: () => ({
    picksOn,
    entries: (day, held) => (buys[day - DAY0] ?? []).filter((e) => !held.has(e.coin)),
    exit: (coin, day) => (sells[day - DAY0] === coin ? "it fell" : null),
    checks: () => [{ label: "a", ok: true, detail: "" }],
  }),
});

describe("Today's signals", () => {
  const [held, leaving, fresh] = [coinOf("HELD", flat(N, 10).map((x, i) => (i > 4 ? 12 : x))), coinOf("LEAVING", flat(N)), coinOf("FRESH", flat(N))];
  const market = marketOf(BTC, [held, leaving, fresh]);
  const def = scripted({ 2: [{ coin: held, stop: 8 }, { coin: leaving, stop: null }], 9: [{ coin: fresh, stop: 90 }] }, { 9: leaving });

  it("tells coins to buy, keep and sell apart, with where they stand", () => {
    const { coins, nextPick } = signalsAt(def, {}, market, last, null);
    equal(coins.map((c) => [c.symbol, c.state]), [["FRESH", "buy"], ["LEAVING", "sell"], ["HELD", "hold"]]);
    const kept = notNull(coins[2]);
    equal([kept.since, kept.entryPrice, kept.stop], [dayText(DAY0 + 3), 10, 8]);
    closeTo(kept.changePct, 20);
    equal(coins[1]?.reason, "it fell");
    equal([coins[0]?.stop, coins[0]?.since], [90, null]);
    isNull(nextPick);
  });

  it("makes new buys wait while the Bitcoin switch is off, and still says when to sell", () => {
    const { coins } = signalsAt(def, {}, market, last, (day) => day < last);
    equal(coins.map((c) => [c.symbol, c.state]), [["FRESH", "wait"], ["LEAVING", "sell"], ["HELD", "hold"]]);
  });

  it("does not list coins as held that the switch would have kept out", () => {
    equal(signalsAt(def, {}, market, last, () => false).coins.map((c) => [c.symbol, c.state]), [["FRESH", "wait"]]);
  });

  it("names the next pick day of a weekly rule and says when a coin only waits for it", () => {
    const weekly = scripted({}, {}, (day) => day === last + 4);
    const signals = signalsAt(weekly, {}, market, last, null);
    equal(signals.nextPick, dayText(last + 4));
    equal(coinAgainst(weekly, {}, market, last, fresh, signals), { strategy: "alt1", state: null, checks: [{ label: "a", ok: true, detail: "" }], waitsFor: dayText(last + 4) });
  });

  it("says since when a Bitcoin rule is in cash", () => {
    // Above its average, then far below it on day 260.
    const closes = [...flat(250), ...flat(10, 130), ...flat(20, 60)];
    const btc = coinOf("BTC", closes);
    const rule = strategyById("btc3");
    const signals = signalsAt(rule, standardSettings(rule), marketOf(btc), DAY0 + closes.length - 1, null);
    equal(signals.coins, []);
    equal(signals.lastSale, dayText(DAY0 + 260));
  });

  it("gives the same answer whatever comes later", () => {
    const n = 500;
    const day = DAY0 + 420;
    const make = (cut: number) => marketOf(coinOf("BTC", wander(n, 5, 0.001).slice(0, cut)), [1, 2, 3, 4].map((s) => coinOf(`C${s}`, wander(n, s).slice(0, cut))));
    for (const rule of STRATEGIES) {
      const s = standardSettings(rule);
      equal(signalsAt(rule, s, make(421), day, null).coins, signalsAt(rule, s, make(n), day, null).coins, rule.id);
    }
  });
});
