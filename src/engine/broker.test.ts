import { describe, it } from "node:test";

import { equal } from "../core/testing.ts";
import type { BrokerSymbol } from "../data/mt5.ts";
import { brokerIndex, brokerSymbolFor, tickerLike } from "./broker.ts";

const share = (name: string, isin: string | null, extra: Partial<BrokerSymbol> = {}): BrokerSymbol => ({
  name,
  isin,
  description: name,
  path: "Stocks",
  currency: "USD",
  contractSize: 1,
  volumeMin: 0.1,
  volumeStep: 0.1,
  financingPctPerYear: 6,
  marginPct: 5,
  ...extra,
});

const index = brokerIndex({
  time: 0,
  server: "Broker-Demo",
  company: "Broker Ltd",
  symbols: [
    share("AAPL.24H", "US0378331005", { financingPctPerYear: 7.41 }),
    share("AAPL", "US0378331005"),
    share("AAPLUSD", "US0378331005", { financingPctPerYear: 22 }),
    share("NVIDIA", "US67066G1040"),
    share("HSBCn", null),
    share("META", "US30303M1027"),
  ],
});

describe("tickerLike", () => {
  it("strips the decorations brokers add to tickers", () => {
    equal(["#AAPL", "AAPL.US", "AAPL.24H", "HSBCn", "AAPLm", "BRK_B", "NVIDIA"].map(tickerLike), ["AAPL", "AAPL", "AAPL", "HSBC", "AAPL", "BRK", "NVIDIA"]);
  });
});

describe("brokerSymbolFor", () => {
  it("matches by ISIN, whatever the broker calls the share", () => {
    equal(brokerSymbolFor({ symbol: "NVDA", isin: "US67066G1040" }, index)?.name, "NVIDIA");
  });

  it("prefers the version that is cheapest to hold when a share is listed several ways", () => {
    equal(brokerSymbolFor({ symbol: "AAPL", isin: "US0378331005" }, index)?.name, "AAPL");
  });

  it("falls back to the name only where one side has no ISIN", () => {
    equal(brokerSymbolFor({ symbol: "HSBC", isin: "US4042804066" }, index)?.name, "HSBCn");
    equal(brokerSymbolFor({ symbol: "AAPL", isin: null }, index)?.name, "AAPL");
  });

  it("refuses a name match when the two ISINs disagree", () => {
    // Same letters, different company.
    equal(brokerSymbolFor({ symbol: "META", isin: "US0000000001" }, index), null);
  });

  it("returns null for a share the broker does not list", () => {
    equal(brokerSymbolFor({ symbol: "HALO", isin: "US40637H1095" }, index), null);
  });
});
