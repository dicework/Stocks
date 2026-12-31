/** Reads every account's record for the "What we have" page. It reads only; nothing here is changed. */

import { loadJournal, loadPortfolio } from "./app.ts";
import { loadClaudePaper } from "./app-claude-paper.ts";
import { loadCryptoScan, readChoices } from "./app-crypto.ts";
import { loadTrendPaper, loadTrendPortfolio } from "./app-trends.ts";
import type { AppConfig } from "./config.ts";
import { mt5InUse } from "./data/mt5.ts";
import { CRYPTO_PAPER_VERSION, type CryptoPaper } from "./journal/crypto-paper.ts";
import type { GoldPaper } from "./journal/gold-paper.ts";
import { type Held, heldNow } from "./journal/held.ts";
import { paths, readJson } from "./store/files.ts";

/** `stocks` are the ones on our lists, for the names. While MetaTrader 5 is on, the Momentum account is the one there, not the one recorded by hand. */
export function heldState(config: AppConfig, stocks: readonly { symbol: string; name: string | null }[]): Held & { mt5: boolean } {
  const mt5 = mt5InUse(config);
  const crypto = readJson<CryptoPaper | null>(paths.cryptoPaper, null);
  const held = heldNow({
    mine: [
      { account: "Trends", portfolio: loadTrendPortfolio(config) },
      ...(mt5 ? [] : [{ account: "Momentum", portfolio: loadPortfolio(config, "momentum") }]),
      { account: "Corrections", portfolio: loadPortfolio(config, "dip") },
    ],
    claude: loadClaudePaper(),
    trends: loadTrendPaper(),
    gold: readJson<GoldPaper | null>(paths.goldPaper, null),
    journals: [
      { account: "Momentum", journal: loadJournal(config, "momentum") },
      { account: "Corrections", journal: loadJournal(config, "dip") },
    ],
    crypto: crypto === null || crypto.version !== CRYPTO_PAPER_VERSION ? null : { paper: crypto, useSwitch: readChoices(readJson<unknown>(paths.cryptoChoices, null)).useSwitch },
    stockNames: new Map(stocks.map((s) => [s.symbol, s.name])),
    // The scan lists the altcoins; Bitcoin is not among them.
    coinNames: new Map([["BTC", "Bitcoin"], ...(loadCryptoScan()?.coins ?? []).map((c): [string, string] => [c.symbol, c.name])]),
  });
  return { ...held, mt5 };
}
