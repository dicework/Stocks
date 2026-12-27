import { describe, it } from "node:test";

import { equal, throwsMatching } from "../core/testing.ts";
import { parseReading, parseSymbols, symbolList } from "./mt5.ts";

const position = {
  ticket: 7,
  symbol: "NVIDIA",
  isin: "US67066G1040",
  description: "NVIDIA CORP",
  path: "Stocks\\US\\NVIDIA",
  side: "buy",
  volume: 2.5,
  priceOpen: 180,
  priceCurrent: 185,
  sl: 170,
  tp: null,
  swap: -0.4,
  profit: 12.5,
  openTime: 1_790_000_000_000,
  magic: 0,
  comment: "",
  riskToStop: 37.5,
  riskAtEntry: 25,
  value: 462.5,
};

const reading = {
  ok: true,
  time: 1_790_100_000_000,
  terminal: { connected: true, algoTrading: false },
  account: {
    login: 12_345_678,
    server: "Broker-Demo",
    company: "Broker Ltd",
    mode: "demo",
    currency: "EUR",
    balance: 1000,
    equity: 1010,
    margin: 50,
    freeMargin: 960,
    marginLevel: 2020,
    leverage: 500,
    tradeAllowed: true,
  },
  usdPerUnit: 1.15,
  fxSymbol: "EURUSD",
  positions: [position],
  orders: [],
};

describe("parseReading", () => {
  it("accepts a complete snapshot", () => {
    const r = parseReading(reading);
    equal(r.ok, true);
    if (r.ok) {
      equal(r.snapshot.account.currency, "EUR");
      equal(r.snapshot.positions[0]?.riskAtEntry, 25);
      equal(r.snapshot.positions[0]?.tp, null);
    }
  });

  it("passes the bridge's own error through", () => {
    equal(parseReading({ ok: false, time: 5, error: "no account is logged in" }), { ok: false, time: 5, error: "no account is logged in" });
  });

  it("refuses a snapshot with a malformed field instead of filling in a guess", () => {
    const broken = { ...reading, positions: [{ ...position, volume: "2.5" }] };
    const r = parseReading(broken);
    equal(r.ok, false);
    if (!r.ok) equal(r.error, "MT5 bridge: volume is not a number");
    equal(parseReading({ ...reading, account: { ...reading.account, mode: "live" } }).ok, false);
    equal(parseReading("not json").ok, false);
  });
});

describe("parseSymbols", () => {
  it("reads the broker's shares and refuses a failed listing", () => {
    const list = parseSymbols({
      ok: true,
      time: 1,
      server: "Broker-Demo",
      company: "Broker Ltd",
      symbols: [
        { name: "NVIDIA", isin: "US67066G1040", description: "NVIDIA", path: "Stocks", currency: "USD", contractSize: 1, volumeMin: 0.1, volumeStep: 0.1, financingPctPerYear: 6 },
      ],
    });
    equal(list.symbols[0]?.financingPctPerYear, 6);
    throwsMatching(() => parseSymbols({ ok: false, error: "not logged in" }), /not logged in/);
    // What is saved to disk reads back as the same list.
    equal(symbolList(JSON.parse(JSON.stringify(list))), list);
    throwsMatching(() => symbolList({ ...list, symbols: [{ name: 1 }] }), /name is not text/);
  });
});
