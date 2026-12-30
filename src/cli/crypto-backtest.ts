/**
 * Works out how the ten crypto strategies would have done: npm run crypto-backtest
 *
 * Reads the full history of every coin Binance ever listed against USDT, about 800 of
 * them. The candles are kept in the computer's temporary folder for the rest of the day,
 * so a second run is quicker and nothing large lands in the project folder.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runCryptoBacktest } from "../backtest/crypto.ts";
import { closedBars, type CoinBar, dayText, lastClosedDay } from "../core/coin-history.ts";
import { CryptoData } from "../data/crypto.ts";
import { historiesOf, isOrdinaryCoin } from "../engine/crypto-universe.ts";
import { mapLimit } from "../pipeline/scan.ts";
import { loadConfig } from "../settings.ts";
import { paths, writeTextAtomic } from "../store/files.ts";

const config = loadConfig().crypto;
const data = new CryptoData();
const now = Date.now();
const today = dayText(lastClosedDay(now));
const cache = join(tmpdir(), "stock-advisor-crypto", today);
mkdirSync(cache, { recursive: true });

async function candles(symbol: string): Promise<CoinBar[]> {
  const file = join(cache, `${encodeURIComponent(symbol)}.json`);
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8")) as CoinBar[];
  const bars = closedBars(await data.coinCandles(symbol, null), now);
  writeFileSync(`${file}.part`, JSON.stringify(bars));
  renameSync(`${file}.part`, file);
  return bars;
}

console.log("Reading the list of coins");
const pairs = [...(await data.usdtPairs())].filter(([symbol]) => symbol === "BTC" || isOrdinaryCoin(symbol));
let read = 0;
const loaded = await mapLimit(pairs, 10, async ([symbol, trading]) => {
  const bars = await candles(symbol);
  if (++read % 100 === 0) console.log(`Read the prices of ${read} of ${pairs.length} coins`);
  return { symbol, trading, histories: historiesOf(symbol, bars) };
});
const bitcoin = loaded.find((c) => c.symbol === "BTC")?.histories.at(-1);
if (bitcoin === undefined) throw new Error("Bitcoin's prices are missing");
const lastDay = bitcoin.lastDay;
const coins = loaded.filter((c) => c.symbol !== "BTC").flatMap((c) => c.histories).filter((h) => h.bars.length >= config.minHistoryDays);
const gone = coins.filter((h) => h.lastDay < lastDay).length;
console.log(`Testing on ${coins.length} coins, ${gone} of which no longer trade`);

const result = await runCryptoBacktest(bitcoin, coins, gone, config, now, async (done, total) => {
  if (done % 50 === 0 || done === total) console.log(`Tested ${done} of ${total} versions`);
});
writeTextAtomic(paths.cryptoBacktest, `${JSON.stringify(result)}\n`);
console.log(`Past results are ready, ${result.from} to ${result.to}`);
