"use strict";
/*
 * The Crypto side of the page. Loaded before the page's own script, whose helpers
 * ($, esc, usd, pct, load, start …) it uses once both are there: this file only
 * declares things and runs nothing by itself.
 */

/** The last scan with every strategy's signals; `cryptoShown` is the one on screen. */
let cryptoData = null;
let cryptoShown = null;
/** Live prices and market numbers, and the headlines. */
let cryptoLive = null;
let cryptoNews = null;
let cryptoTimer = null;
let cryptoNewsAt = 0;
let openCoin = null;
let cryptoMessage = "";
let cryptoNewsMine = false;

const NEWS_EVERY_MS = 180_000;
const SCANNER_ROWS = 10;
const NEWS_ROWS = 12;
/** Older headlines than these are not worth scrolling through. */
const NEWS_MOST = 60;

/** The strategy shown in each half, remembered on this computer only. */
const cryptoPick = (() => {
  const saved = (group, fallback) => { try { return localStorage.getItem(`crypto-${group}`) ?? fallback; } catch { return fallback; } };
  return { bitcoin: saved("bitcoin", "btc1"), altcoin: saved("altcoin", "alt4") };
})();

const CRYPTO_STATES = {
  buy: { text: "BUY", cls: "good", say: "Every condition is met" },
  wait: { text: "WAIT", cls: "warn", say: "The coin fits, but Bitcoin says cash" },
  hold: { text: "HOLD", cls: "good", say: "Bought earlier, nothing says sell" },
  sell: { text: "SELL", cls: "bad", say: "Leave it: back to cash" },
  cash: { text: "CASH", cls: "neutral", say: "Stay out" },
};
const statePill = (state) => `<span class="pill ${CRYPTO_STATES[state].cls}" title="${CRYPTO_STATES[state].say}">${CRYPTO_STATES[state].text}</span>`;

/** Coin prices run from a hundred thousand dollars to a millionth of one. */
const coinPrice = (x) => {
  if (x === null || x === undefined) return "–";
  if (x >= 1) return usd(x, x >= 10_000 ? 0 : 2);
  return `$${x.toLocaleString("en-US", { maximumSignificantDigits: 4, useGrouping: false })}`;
};
const bigMoney = (x) => (x === null || x === undefined ? "–" : x >= 1e12 ? `$${(x / 1e12).toFixed(2)} trillion` : x >= 1e9 ? `$${(x / 1e9).toFixed(1)} billion` : `$${(x / 1e6).toFixed(0)} million`);
const cryptoDay = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const ago = (ms) => {
  const minutes = Math.max(0, Math.round((Date.now() - ms) / 60_000));
  return minutes < 1 ? "just now" : minutes < 60 ? `${minutes} min ago` : minutes < 2880 ? `${Math.round(minutes / 60)} h ago` : `${Math.round(minutes / 1440)} days ago`;
};
const cryptoStrategy = (id) => cryptoData.strategies.find((s) => s.id === id);
const shortName = (s) => s.name.replace(/^.*?: /, "");
const strategyNumber = (s) => s.name.replace(/:.*$/, "");
const coinName = (symbol) => (symbol === "BTC" ? "Bitcoin" : cryptoData.names[symbol] ?? symbol);
/** Filled in place by every live refresh, so a price never waits for a redraw. */
const livePrice = (symbol) => `<span class="num" data-live="${esc(symbol)}">–</span>`;
const liveDay = (symbol) => `<span class="num small" data-live-day="${esc(symbol)}"></span>`;

// ---------------------------------------------------------------- loading

async function loadCrypto() {
  const res = await fetch("/api/crypto", { cache: "no-store" });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? `Failed (${res.status})`);
  cryptoData = data;
}

/** Live figures are asked for only while this side is open and the window can be seen. */
function syncCryptoLive() {
  const on = tab === "crypto";
  if (!on) { clearInterval(cryptoTimer); cryptoTimer = null; return; }
  if (cryptoTimer !== null || !cryptoData) return;
  refreshCryptoLive();
  cryptoTimer = setInterval(() => { if (!document.hidden) refreshCryptoLive(); }, cryptoData.settings.liveSeconds * 1000);
}

async function refreshCryptoLive() {
  const get = async (path) => {
    try {
      const res = await fetch(path, { cache: "no-store" });
      return res.ok ? await res.json() : null;
    } catch { return null; }
  };
  const wantNews = Date.now() - cryptoNewsAt >= NEWS_EVERY_MS;
  const [live, news] = await Promise.all([get("/api/crypto/live"), wantNews ? get("/api/crypto/news") : null]);
  if (tab !== "crypto") return;
  if (live) cryptoLive = live;
  else cryptoLive = { prices: {}, market: null, mood: null, at: null, ...cryptoLive, problem: "the dashboard does not answer" };
  if (news) { cryptoNews = news; cryptoNewsAt = Date.now(); renderCryptoNews(); }
  paintCryptoLive();
  // The daily scan runs by itself: show its result without a reload.
  if (live && live.scan !== cryptoData?.scan?.candlesAt && !state?.job?.running) load().catch(() => {});
}

// ---------------------------------------------------------------- drawing

function renderCrypto() {
  const el = $("crypto-view"), pill = $("market");
  if (!cryptoData) { el.innerHTML = `<p class="muted">Loading…</p>`; return; }
  const c = cryptoData;
  // Staying in cash is a normal answer, so it is not shown in a warning colour.
  pill.className = `pill crypto-pill ${c.switchOn ? "good" : "neutral"}`;
  pill.textContent = c.switchOn === null ? "No scan yet" : c.switchOn ? "Bitcoin: in the market" : "Bitcoin: stay in cash";
  $("asof").textContent = c.scan ? `Signals from the ${cryptoDay(c.scan.day)} close (00:00 UTC)` : "";
  // While a job runs only its progress changes; redrawing would take away what is being typed or read.
  if (cryptoShown === c) return;
  cryptoShown = c;
  if (!c.scan) {
    el.innerHTML = `<section class="today"><h2>No crypto scan yet</h2><p class="muted">Press <b>Run scan</b> at the top. It checks every coin in about ten seconds and starts the paper record.</p></section>${cryptoPast()}${cryptoHow()}`;
    return;
  }
  const open = new Set([...el.querySelectorAll("details[open][id]")].map((d) => d.id));
  const focus = el.contains(document.activeElement) ? document.activeElement.id : "";
  const typed = $("favourite-name")?.value ?? "";
  el.innerHTML = `<div id="crypto-alerts" aria-live="polite"></div>${cryptoToday()}${cryptoTiles()}${cryptoJumps()}
    ${cryptoHalf("bitcoin")}${cryptoHalf("altcoin")}${cryptoCompare()}${cryptoFavourites()}
    <section class="crypto-part" id="part-news"><h2>Crypto news</h2><div class="panel" id="crypto-news"></div></section>
    ${cryptoMoving()}${cryptoPast()}${cryptoHow()}`;
  for (const id of open) $(id)?.setAttribute("open", "");
  if (typed) $("favourite-name").value = typed;
  if (focus) $(focus)?.focus({ preventScroll: true });
  renderCryptoNews();
  paintCryptoLive();
  showPair();
}

const countOf = (s, state) => s.signals.coins.filter((c) => c.state === state).length;
const pickedStrategies = () => [cryptoStrategy(cryptoPick.bitcoin), cryptoStrategy(cryptoPick.altcoin)];

/** Coins a strategy holds whose live price has reached the stop since the last close. */
function stopsHit() {
  const prices = cryptoLive?.prices ?? {};
  return cryptoData.strategies.flatMap((s) => s.signals.coins
    .filter((c) => c.stop !== null && c.state === "hold" && prices[c.symbol] !== undefined && prices[c.symbol].price <= c.stop)
    .map((c) => ({ strategy: s, coin: c, now: prices[c.symbol].price })));
}

/** The answer to "do I need to do anything?", from the two strategies picked and any stop that was hit. */
function todayHead() {
  const { scan } = cryptoData, [bitcoin, alt] = pickedStrategies();
  const when = scan.due ? `at the ${cryptoDay(scan.day)} close` : "today";
  const coins = (state, text) => { const n = countOf(alt, state); return n ? [`${n} altcoin${n === 1 ? "" : "s"} ${text}`] : []; };
  const stops = [...new Set(stopsHit().map((x) => x.coin.symbol))];
  const parts = [
    ...(bitcoinState(bitcoin) === "buy" ? ["Bitcoin to buy"] : bitcoinState(bitcoin) === "sell" ? ["Bitcoin to sell"] : []),
    ...coins("buy", "to buy"), ...coins("sell", "to sell"),
  ];
  // A stop can be hit at any time, so it is not part of what the close brought.
  const atStop = stops.length ? `${stops.join(", ")} fell to ${stops.length === 1 ? "its stop" : "their stops"}` : "";
  if (!parts.length) return atStop || `Nothing to buy or sell ${when}`;
  return `${atStop ? `${atStop}. ` : ""}New ${when}: ${parts.join(", ")}`;
}

/** The whole page in a few lines, for someone who reads nothing else. */
function cryptoToday() {
  const c = cryptoData, [bitcoin, alt] = pickedStrategies();
  const rules = c.strategies.filter((s) => s.group === "bitcoin");
  const inCash = rules.filter((s) => bitcoinState(s) === "cash" || bitcoinState(s) === "sell").length;
  const agree = `${inCash === rules.length ? `All ${inCash}` : inCash === 0 ? `None of the ${rules.length}` : `${inCash} of the ${rules.length}`} Bitcoin strategies ${inCash === 1 ? "says" : "say"} cash.`;
  const parts = [["buy", "to buy"], ["wait", "waiting"], ["hold", "to keep if you own them"], ["sell", "to sell"]].filter(([s]) => countOf(alt, s) > 0).map(([s, text]) => `${countOf(alt, s)} ${text}`);
  const waits = c.switchOn || !c.useSwitch ? "" : " New purchases wait until Bitcoin's rule turns.";
  const others = c.strategies.filter((s) => s !== bitcoin && s !== alt && countOf(s, "buy") + countOf(s, "sell") > 0);
  return `<section class="today" aria-labelledby="today-head">
    <h2 id="today-head">${esc(todayHead())}</h2>
    <p class="small muted">From the two strategies picked below: ${esc(strategyNumber(bitcoin))} and ${esc(strategyNumber(alt))}. You decide and place every order yourself.</p>
    <div class="today-answers">
      <div><span class="small muted">Bitcoin's rule says</span><b>${c.switchOn ? "Be in the market" : "Stay in cash"}</b><span class="small muted">${agree}</span></div>
      <div><span class="small muted">${esc(strategyNumber(alt))} says</span><b>${parts.length ? parts.join(", ") : "No altcoin to buy or keep"}</b><span class="small muted">${parts.length ? "" : "That is normal: waiting is part of it."}${waits}</span></div>
    </div>
    ${others.length ? `<p class="small muted today-others">New signals in strategies you did not pick: ${others.map((s) => `<button class="linkish" type="button" data-strategy="${s.id}">${esc(strategyNumber(s))}</button>`).join(" ")}</p>` : ""}
  </section>`;
}

function cryptoTiles() {
  const b = cryptoData.bitcoin, gap = b.fromSma200Pct;
  return `<section class="tiles crypto-tiles" aria-label="The market now">
    <div class="tile"><div class="label">Bitcoin now</div><div class="value num">${livePrice("BTC")}</div><div class="sub">${liveDay("BTC")}</div></div>
    <div class="tile"><div class="label">Bitcoin against its 200-day average</div><div class="value num">${gap === null ? "–" : `${pct(Math.abs(gap), 0)} <small>${gap < 0 ? "below" : "above"}</small>`}</div><div class="sub">the average is ${coinPrice(b.sma200)}</div></div>
    <div class="tile"><div class="label">All altcoins together</div><div class="value num"><span id="crypto-altcoins">–</span> <small>in a month</small></div><div class="sub" id="crypto-altcoins-sub"></div></div>
    <div class="tile"><div class="label">Market mood</div><div class="value num"><span id="crypto-mood">–</span> <small>of 100</small></div><div class="sub" id="crypto-mood-sub"></div></div>
  </section>`;
}

/** The page is long; these lead to its parts. */
function cryptoJumps() {
  const to = [["part-bitcoin", "Bitcoin"], ["part-altcoin", "Altcoins"], ...(pairCoins() ? [["part-compare", "Compare two coins"]] : []), ["part-favourites", "Favourites"], ["part-news", "News"], ["part-scanner", "Scanner"], ["part-past", "Past results"], ["crypto-how", "How it works"]];
  return `<nav class="jumps small" aria-label="On this page"><span class="muted">On this page</span>${to.map(([id, text]) => `<button type="button" data-jump="${id}">${text}</button>`).join("")}</nav>`;
}

/** Brings a part of the page into view, without the glide for those who asked for less movement. */
function cryptoScroll(el, block) {
  el?.scrollIntoView({ block, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}

/** A Bitcoin strategy is about one coin, so its state is the whole signal. */
const bitcoinState = (s) => s.signals.coins[0]?.state ?? "cash";

function verdictOf(past) {
  if (!past || !cryptoData.past) return null;
  const since = cryptoData.past.recentFrom.slice(0, 4);
  if (past.netPct < 0) return { cls: "bad", text: "Lost money" };
  if (past.recentPct < 0) return { cls: "bad", text: `Losing since ${since}` };
  if (past.netPct < cryptoData.past.hold.netPct) return { cls: "warn", text: "Less than just holding Bitcoin" };
  return { cls: "good", text: "Beat just holding Bitcoin" };
}

function strategyButton(s) {
  const now = s.group === "bitcoin"
    ? statePill(bitcoinState(s))
    : ["buy", "wait", "hold", "sell"].filter((x) => countOf(s, x)).map((x) => `<span class="pill ${CRYPTO_STATES[x].cls}" title="${CRYPTO_STATES[x].say}">${countOf(s, x)} ${CRYPTO_STATES[x].text}</span>`).join(" ") || `<span class="pill neutral">No coins</span>`;
  const v = verdictOf(s.past);
  return `<button type="button" class="strategy" id="pick-${s.id}" data-strategy="${s.id}" aria-pressed="${cryptoPick[s.group] === s.id}">
      <span class="strategy-no small muted">${esc(strategyNumber(s))}${s.standard ? "" : ` · <b>your settings</b>`}</span><b class="strategy-name">${esc(shortName(s))}</b><span class="strategy-now">${now}</span>
      ${v ? `<span class="strategy-past ${v.cls}"><span class="muted">Past:</span> ${esc(v.text)}</span>` : ""}
    </button>`;
}

function cryptoHalf(group) {
  const list = cryptoData.strategies.filter((s) => s.group === group);
  const s = cryptoStrategy(cryptoPick[group]);
  const head = group === "bitcoin"
    ? `<h2>Bitcoin: be in it, or in cash?</h2><p class="muted crypto-lead">Five ways to answer the same question. Pick one to see what it says today and why.</p>`
    : `<h2>Altcoins: which coins to buy, keep or sell?</h2><p class="muted crypto-lead">Five ways to find coins among the ${cryptoData.scan.steps.at(-1).left} that pass the filters. Leave a coin with the same strategy you bought it with.</p>`;
  const toggle = group === "altcoin"
    ? `<label class="switch-line"><input type="checkbox" id="use-switch" ${cryptoData.useSwitch ? "checked" : ""}> <span><b>Buy altcoins only while Bitcoin 1 says be in the market</b><span class="small muted block">${cryptoData.useSwitch ? `It says ${cryptoData.switchOn ? "yes, so buying is allowed" : "no, so new purchases wait"}` : `This is off, so new purchases do not wait. Bitcoin 1 says ${cryptoData.switchOn ? "be in the market" : "stay in cash"}`}. In the past this improved all five altcoin strategies.</span></span></label>`
    : "";
  return `<section class="crypto-part" id="part-${group}">${head}<div class="strategy-box">${toggle}<div class="strategies" role="group" aria-label="${group === "bitcoin" ? "Bitcoin" : "Altcoin"} strategies">${list.map(strategyButton).join("")}</div>${strategyPanel(s)}</div></section>`;
}

function strategyPanel(s) {
  const list = (items) => `<ul class="reasons">${items.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`;
  const setting = (x) => `<label class="pick"><span class="small muted">${esc(x.label)}</span><select id="opt-${s.id}-${x.key}" data-setting="${x.key}" data-of="${s.id}" ${x.value === x.standard ? "" : `class="changed"`}>${x.options.map((o) => `<option value="${esc(o.value)}" ${o.value === x.value ? "selected" : ""}>${esc(o.label)}${o.value === x.standard ? " (standard)" : ""}</option>`).join("")}</select></label>`;
  return `<div class="strategy-panel">
    <h3 class="strategy-title">${esc(s.name)}</h3><p class="muted strategy-idea">${esc(s.idea)}</p><p class="small muted">In trading terms: <b>${esc(s.traderName)}</b></p>
    ${s.group === "bitcoin" ? bitcoinSignal(s) : altcoinSignals(s)}
    <div class="two"><div><h3>Buys when</h3>${list(s.buy)}</div><div><h3>Sells when</h3>${list(s.sell)}</div></div>
    <div class="two strategy-results"><div><h3>In the past</h3>${pastBlock(s)}</div><div><h3>On paper since ${cryptoData.paperSince ? cryptoDay(cryptoData.paperSince) : "the first scan"}</h3>${paperBlock(s)}</div></div>
    <div class="strategy-settings"><h3>Settings</h3><div class="picks">${s.settings.map(setting).join("")}</div>${s.standard ? "" : `<div class="own-settings small"><span>These are your settings, not the standard ones.</span> <button class="btn secondary small" type="button" data-standard="${s.id}">Back to standard</button></div>`}</div>
  </div>`;
}

function bitcoinSignal(s) {
  const state = bitcoinState(s), held = s.signals.coins[0];
  const line = {
    buy: "It turned today: buy Bitcoin.",
    hold: held ? `In Bitcoin since ${cryptoDay(held.since)}, bought at ${coinPrice(held.entryPrice)}: ${pct(held.changePct, 1, true)} up to the last close.` : "",
    sell: held ? `It turned today: sell Bitcoin, because ${held.reason}.` : "",
    cash: s.signals.lastSale ? `Out of Bitcoin since ${cryptoDay(s.signals.lastSale)}. Wait for the buy conditions below.` : "It has not bought yet.",
  }[state];
  return `<div class="signal-line">${statePill(state)}<span class="signal-say">${esc(line)}</span><button class="btn secondary small" type="button" data-coin="BTC">See the numbers</button></div>`;
}

/** Tables turn into short cards on a phone; `label` is what a cell is called there. */
const cell = (label, html, cls = "num") => `<td class="${cls}${html === "–" ? " none" : ""}" data-label="${label}">${html}</td>`;

function altcoinSignals(s) {
  const { coins, nextPick } = s.signals;
  const weekly = nextPick ? `<p class="small muted">New coins are picked only every few days; the next pick is at the ${cryptoDay(nextPick)} close. Whether to sell is checked every day.</p>` : "";
  if (!coins.length) return `<div class="signal-line">${statePill("cash")}<span class="signal-say">No coin fits this strategy today. That is normal: waiting is part of it.</span></div>${weekly}`;
  // Only some strategies set a stop; for the others the column would be empty.
  const stops = coins.some((c) => c.stop !== null);
  const row = (c) => `<tr data-coin="${esc(c.symbol)}" tabindex="0"><td class="coin"><b>${esc(c.symbol)}</b><span class="small muted block">${esc(coinName(c.symbol))}</span></td><td class="says">${statePill(c.state)}${c.reason ? `<span class="small muted block">${esc(c.reason)}</span>` : ""}</td>
      ${cell("Now", `${livePrice(c.symbol)}<span class="block">${liveDay(c.symbol)}</span>`)}${cell("Bought at", c.since ? `${coinPrice(c.entryPrice)}<span class="small muted block">${cryptoDay(c.since)}</span>` : "–")}
      ${cell("Since then", c.changePct === null ? "–" : `<span data-live-since="${esc(c.symbol)}" data-entry="${c.entryPrice}">${signedPct(c.changePct)}</span>`)}${stops ? cell("Stop", c.stop === null ? "–" : `${coinPrice(c.stop)}<span class="small down block" data-stop-hit="${esc(c.symbol)}" hidden>was hit</span>`) : ""}${cell("Against Bitcoin", c.strongerThanBtc === null ? "–" : c.strongerThanBtc ? "stronger" : "weaker", "")}</tr>`;
  return `<div class="table-wrap"><table class="coins stack"><thead><tr><th>Coin</th><th>Signal</th><th class="num">Now</th><th class="num">Bought at</th><th class="num">Since then</th>${stops ? `<th class="num">Stop</th>` : ""}<th title="Its price against Bitcoin's: 12-day average above the 21-day">Against Bitcoin</th></tr></thead><tbody>${coins.map(row).join("")}</tbody></table></div>${coins.some((c) => c.state === "hold") ? `<p class="small muted">HOLD is for someone who already owns the coin. It is not a signal to buy it now.</p>` : ""}${weekly}`;
}

const facts = (rows) => `<dl class="facts num">${rows.map(([name, value]) => `<dt>${name}</dt><dd>${value}</dd>`).join("")}</dl>`;

function pastBlock(s) {
  const p = s.past, all = cryptoData.past;
  if (!p) return `<p class="small muted">Not worked out yet${s.standard ? "" : " for these settings"}. Press "${all ? "Work out again" : "Work out past results"}" under Past results, further down.</p>`;
  const v = verdictOf(p), worth = (netPct) => 1000 * (1 + netPct / 100), most = Math.max(worth(p.netPct), worth(all.hold.netPct));
  const bar = (name, netPct, cls) => `<span>${name}</span><span class="worth-bar"><span class="${cls}" style="width:${Math.max(0, (worth(netPct) / most) * 100).toFixed(1)}%"></span></span><b>${usd(worth(netPct), 0)}</b>`;
  return `<div class="verdict ${v.cls}"><b>${esc(v.text)}</b></div>
    <p class="small muted worth-head">What $1,000 became from ${all.from.slice(0, 4)} on</p>
    <div class="worth num">${bar("This strategy", p.netPct, "own")}${bar("Just holding Bitcoin", all.hold.netPct, "hold")}</div>
    ${facts([[`Since ${all.recentFrom.slice(0, 4)}`, signedPct(p.recentPct, 0)], ["Deepest fall on the way", pct(p.worstFallPct, 0)], ["Trades won", p.winPct === null ? "–" : `${pct(p.winPct, 0)} of ${p.trades}`], ["Usual stay", p.typicalDays === null ? "–" : `${Math.round(p.typicalDays)} days`], ["Good trades lasted", p.winnerDays === null ? "–" : `${Math.round(p.winnerDays)} days`]])}`;
}

function paperBlock(s) {
  const p = s.paper;
  if (!p) return `<p class="small muted">It starts with the first scan.</p>`;
  const note = s.standard ? "" : `<p class="small muted">The paper record always follows the standard settings.</p>`;
  const strong = p.byStrength, group = (g) => (g.trades ? `${pct(g.averagePct, 1, true)} on average, ${g.trades} trade${g.trades === 1 ? "" : "s"}` : "none yet");
  const rows = [["Result so far", signedPct(p.netPct)], ["Just holding Bitcoin", p.btcPct === null ? "starts tomorrow" : signedPct(p.btcPct)], ["Holds now", p.open], ["Finished trades", `${p.closed}${p.closed ? `, ${p.won} won` : ""}`]];
  // Before the first finished trade these would only say "0 of 0" and "none yet".
  if (s.group === "altcoin" && p.closed) rows.push(["Beat Bitcoin", `${p.beatBtc} of ${p.closed}`], ["Bought while stronger than Bitcoin", group(strong.stronger)], ["Bought while weaker than Bitcoin", group(strong.weaker)]);
  const trades = p.recent.length ? `<details class="fold" id="paper-${s.id}"><summary>Latest finished trades</summary><div class="table-wrap"><table class="stack"><thead><tr><th>Coin</th><th class="num">From</th><th class="num">To</th><th class="num">Result</th><th class="num">Bitcoin</th></tr></thead><tbody>${p.recent.map((t) => `<tr><td class="coin"><b>${esc(t.symbol)}</b><span class="small muted block">${esc(t.reason)}</span></td>${cell("From", cryptoDay(t.from))}${cell("To", cryptoDay(t.to))}${cell("Result", signedPct(t.pct))}${cell("Bitcoin meanwhile", signedPct(t.btcPct))}</tr>`).join("")}</tbody></table></div></details>` : "";
  return `${facts(rows)}${note}
    <p class="small muted">Simulated money, never something you own.${s.group === "altcoin" ? ` At most ${cryptoData.settings.maxCoins} coins, an equal part in each.` : ""}</p>${trades}`;
}

function cryptoFavourites() {
  const row = (f) => `<li class="fav" data-coin="${esc(f.symbol)}"><button class="fav-name" type="button" data-coin="${esc(f.symbol)}"><b>${esc(f.symbol)}</b><span class="small muted block">${esc(f.name)}</span></button>
      <span class="num fav-price">${livePrice(f.symbol)}<span class="block">${liveDay(f.symbol)}</span></span>
      <span class="fav-say small">${f.signals.length ? f.signals.map((s) => `<span class="fav-signal">${statePill(s.state)} <span class="muted">${esc(strategyNumber(cryptoStrategy(s.strategy)))}</span></span>`).join(" ") : `<span class="muted">${f.refused ? "Left out: " + esc(f.refused) : "No strategy is in it"}</span>`}</span>
      <button class="linkish" type="button" data-unfavourite="${esc(f.symbol)}" aria-label="Remove ${esc(f.symbol)} from favourites">Remove</button></li>`;
  return `<section class="crypto-part" id="part-favourites"><h2>Favourites</h2>${cryptoData.favourites.length ? `<ul class="favs">${cryptoData.favourites.map(row).join("")}</ul>` : `<p class="muted crypto-lead">Coins you add here are always shown, even when no strategy picks them.</p>`}
    <form class="fav-add" id="favourite-form"><input id="favourite-name" maxlength="19" autocomplete="off" placeholder="Add a coin, such as XRP" aria-label="Coin to add"><button class="btn secondary small" type="submit">Add</button><span class="small" id="favourite-message" role="status">${esc(cryptoMessage)}</span></form></section>`;
}

/** Columns marked `extra` leave the table on a phone; the coin's own page has them all. */
function cryptoMoving() {
  const rows = cryptoData.scanner;
  const line = (r, i) => `<tr data-coin="${esc(r.symbol)}" tabindex="0"><td class="num muted rank">${i + 1}</td><td class="coin"><b>${esc(r.symbol)}</b><span class="small muted block">${esc(coinName(r.symbol))}</span></td><td class="num"><b>${r.score.toFixed(0)}</b></td><td class="num now">${livePrice(r.symbol)}<span class="block">${liveDay(r.symbol)}</span></td>
      <td class="num extra">${signedPct(r.week, 0)}</td><td class="num">${signedPct(r.month, 0)}</td><td class="num extra">${signedPct(r.quarter, 0)}</td><td class="num extra">${aheadText(r)}</td><td class="num extra">${r.volumeRatio.toFixed(1)}×</td><td class="num extra">${r.rsi.toFixed(0)}</td><td class="num extra">${pct(r.dailyMovePct)}</td></tr>`;
  const table = (list, from) => `<div class="table-wrap"><table class="coins quiet"><thead><tr><th class="num">#</th><th>Coin</th><th class="num">Score</th><th class="num">Now</th><th class="num extra">7 days</th><th class="num">30 days</th><th class="num extra">90 days</th><th class="num extra" title="Percentage points ahead of Bitcoin over 30 days">vs Bitcoin</th><th class="num extra" title="The day's trading against the 20 days before">Volume</th><th class="num extra" title="Above 70 is hot, below 30 is cold">RSI</th><th class="num extra" title="How much it moves on a typical day">Daily move</th></tr></thead><tbody>${list.map((r, i) => line(r, from + i)).join("")}</tbody></table></div>`;
  const rest = rows.slice(SCANNER_ROWS);
  return `<section class="crypto-part" id="part-scanner"><h2>What is moving: the daily coin scanner</h2><p class="muted crypto-lead">Every coin that passes the filters, scored from 0 to 100 on strength against Bitcoin, price rise, trend, volume and breakout. <b>A high score is not a buy signal:</b> since 2022 the highest scores did worst in the week that followed. Press a coin to see all its numbers.</p>
    ${rows.length ? table(rows.slice(0, SCANNER_ROWS), 0) : `<div class="panel empty">No coin could be scored.</div>`}${rest.length ? `<details class="fold" id="crypto-more"><summary>Show ${rest.length} more</summary>${table(rest, SCANNER_ROWS)}</details>` : ""}</section>`;
}

const aheadText = (r) => `${r.aheadOfBtc >= 0 ? "+" : "−"}${Math.abs(r.aheadOfBtc).toFixed(0)}`;

function cryptoPast() {
  const p = cryptoData.past, busy = Boolean(state.job?.running);
  const button = `<button class="btn secondary small" type="button" id="crypto-backtest" ${busy ? "disabled" : ""}>${p ? "Work out again" : "Work out past results"}</button>`;
  const head = `<section class="crypto-part" id="part-past"><h2>How the ten strategies did in the past</h2>`;
  if (!p) return `${head}<div class="panel past-start"><p>Not worked out yet. It reads the full history of about 800 coins and takes a minute or two.</p>${button}</div></section>`;
  const cells = (r) => `<td class="num">${signedPct(r.netPct, 0)}</td><td class="num">${signedPct(r.yearPct, 0)}</td><td class="num">${pct(r.worstFallPct, 0)}</td><td class="num">${r.sharpe.toFixed(2).replace("-", "−")}</td><td class="num">${pct(r.winPct, 0)}</td><td class="num">${r.trades}</td><td class="num">${signedPct(r.recentPct, 0)}</td>`;
  const row = (s) => {
    const v = verdictOf(s.past);
    return `<tr data-strategy="${s.id}" tabindex="0"><td><b>${esc(s.name)}</b>${s.standard ? "" : ` <span class="small muted">with your settings</span>`}<span class="block"><span class="strategy-past ${v?.cls ?? ""}">${esc(v?.text ?? "")}</span></span></td>${s.past ? cells(s.past) : `<td colspan="7" class="muted">not worked out for these settings</td>`}</tr>`;
  };
  return `${head}<p class="muted crypto-lead">${cryptoDay(p.from)} to ${cryptoDay(p.to)}, costs included. Past results say little about the future, and choosing the best of many settings is often just luck.</p>
    ${p.setupChanged ? `<div class="banner">The settings changed since these results were worked out.</div>` : ""}
    <div class="panel">${pastGroups()}<div class="past-again">${button}</div></div>
    <details class="fold" id="crypto-past-all"><summary>All ten in numbers</summary><div class="table-wrap"><table class="past quiet"><thead><tr><th>Strategy</th><th class="num">Net return</th><th class="num" title="CAGR">Per year</th><th class="num" title="Max drawdown">Deepest fall</th><th class="num" title="The result against how much it swung: higher is steadier">Sharpe</th><th class="num">Won</th><th class="num">Trades</th><th class="num">Since ${p.recentFrom.slice(0, 4)}</th></tr></thead><tbody>
      <tr class="hold-row"><td><b>Just holding Bitcoin</b><span class="small muted block">for comparison</span></td>${cells(p.hold)}</tr>${cryptoData.strategies.map(row).join("")}</tbody></table></div>
    <p class="small muted">Per year is the CAGR, deepest fall the max drawdown. Sharpe sets the result against how much it swung: higher is steadier.</p>
    <p class="small muted">Bought and sold at the next day's opening price, ${pct(p.setup.bitcoinCostPct, 2)} cost per Bitcoin trade side and ${pct(p.setup.altcoinCostPct, 2)} for altcoins. Tested on ${p.coins} coins, ${p.gone} of which no longer trade.${cryptoData.useSwitch ? " The altcoin rows buy only while Bitcoin 1 is in the market." : ""} Not known for the past: each coin's total value, so smaller coins than today's filter allows are part of this test.</p></details></section>`;
}

/** The ten strategies sorted by how they did, in words: the table holds the numbers. */
function pastGroups() {
  const groups = new Map();
  for (const s of cryptoData.strategies) {
    const v = verdictOf(s.past) ?? { cls: "", text: "Not worked out for your settings" };
    if (!groups.has(v.text)) groups.set(v.text, { cls: v.cls, list: [] });
    groups.get(v.text).list.push(s);
  }
  const rank = ["good", "warn", "bad", ""];
  return `<div class="past-groups">${[...groups].sort(([, a], [, b]) => rank.indexOf(a.cls) - rank.indexOf(b.cls)).map(([text, g]) => `<div><b class="strategy-past ${g.cls}">${esc(text)}</b><span class="past-names">${g.list.map((s) => `<button type="button" data-strategy="${s.id}">${esc(strategyNumber(s))} <span class="muted">${esc(shortName(s))}</span></button>`).join("")}</span></div>`).join("")}</div>`;
}

function cryptoHow() {
  const s = cryptoData.scan, d = cryptoData.settings;
  const steps = s ? `<h3>How ${s.steps[0].left} coins became ${s.steps.at(-1).left}</h3><div class="table-wrap filter-steps"><table><thead><tr><th>Filter</th><th class="num">Left</th></tr></thead><tbody>${s.steps.map((x) => `<tr><td>${esc(x.step)}</td><td class="num">${x.left}</td></tr>`).join("")}</tbody></table></div>` : "";
  const word = (state, text) => `<dt>${statePill(state)}</dt><dd>${text}</dd>`;
  return `<details class="fold crypto-part" id="crypto-how"><summary>How it works, and what the words mean</summary><div class="panel">
    <h3>The words</h3><dl class="words">${word("buy", "Every condition was met at the last close.")}${word("hold", "The strategy bought it earlier and nothing says sell.")}${word("sell", "Leave it now, back to cash.")}${word("cash", "Stay out and wait.")}${word("wait", "The coin fits, but Bitcoin's rule says cash.")}</dl>
    <h3>Once a day</h3><p>A crypto day ends at 00:00 UTC. ${d.autoScan ? "Shortly after that the scan runs by itself while the dashboard is running, or when you next start it." : "The daily scan is switched off in Settings; press Run scan yourself."} Pressing <b>Run scan</b> again on the same day gives the same signals. Live prices and news keep moving in between.</p>
    <h3>It never trades</h3><p>It has no access to an exchange. You decide and place every order yourself.</p>
    ${steps}
    <p class="small muted">Prices and volume: Binance. Coin values, market totals and headlines: TradingView. Mood: alternative.me. This is a research tool, not financial advice.</p></div></details>`;
}

// ---------------------------------------------------------------- two coins against each other

/** What was picked in the comparison, remembered on this computer only. */
const pairPick = (() => {
  const standard = { first: "BTC", second: "SOL", amount: 1, period: "365" };
  try {
    const saved = { ...standard, ...JSON.parse(localStorage.getItem("crypto-pair") ?? "{}") };
    return saved.amount > 0 && saved.first !== saved.second ? saved : standard;
  } catch { return standard; }
})();
/** The last answer, and the pair and scan it is about. */
let pairData = null;
let pairKey = "";
let pairProblem = "";
let pairWatcher = null;

function savePair(change) {
  Object.assign(pairPick, change);
  try { localStorage.setItem("crypto-pair", JSON.stringify(pairPick)); } catch {}
}

/** A number of coins: 828 SOL, 0.001208 BTC, 8.12 billion PEPE. */
const coinCount = (x) => (x >= 1e9 ? `${(x / 1e9).toFixed(2)} billion` : x >= 1e6 ? `${(x / 1e6).toFixed(1)} million` : x >= 1 ? x.toLocaleString("en-US", { maximumFractionDigits: x >= 1000 ? 0 : x >= 100 ? 1 : 2 }) : x.toLocaleString("en-US", { maximumSignificantDigits: 4 }));
const pairDay = (n) => cryptoDay(new Date(n * 86_400_000).toISOString().slice(0, 10));

/** A picked coin that is no longer part of the scan gives way to one that is. */
function pairCoins() {
  const known = cryptoData.comparable ?? [];
  const first = known.includes(pairPick.first) ? pairPick.first : "BTC";
  const second = [pairPick.second, "SOL", "ETH", "BTC", ...known].find((s) => s !== first && known.includes(s));
  return second === undefined ? null : { first, second };
}

function cryptoCompare() {
  const pair = pairCoins();
  if (!pair) return "";
  const mine = ["BTC", ...cryptoData.favourites.map((f) => f.symbol)].filter((s) => cryptoData.comparable.includes(s));
  const option = (s, picked) => `<option value="${esc(s)}" ${s === picked ? "selected" : ""}>${esc(s)}${coinName(s) === s ? "" : ` · ${esc(coinName(s))}`}</option>`;
  const choose = (which, label) => `<select id="pair-${which}" aria-label="${label}"><optgroup label="Bitcoin and favourites">${mine.map((s) => option(s, pair[which])).join("")}</optgroup><optgroup label="The other coins">${cryptoData.comparable.filter((s) => !mine.includes(s)).map((s) => option(s, pair[which])).join("")}</optgroup></select>`;
  return `<section class="crypto-part" id="part-compare"><h2>Compare two coins</h2><p class="muted crypto-lead">How many of one coin the other one buys, today and before. For when you think about switching from one to the other.</p>
    <div class="panel"><div class="pair-pick"><span class="pair-side"><label for="pair-amount">I have</label><input id="pair-amount" type="number" min="0" step="any" inputmode="decimal" value="${pairPick.amount}">${choose("first", "The coin you have")}</span><span class="pair-side"><span>and could switch to</span>${choose("second", "The coin you could switch to")}</span><button class="btn secondary small" type="button" id="pair-swap">Swap them</button></div><div id="pair-answer"></div></div></section>`;
}

/** Shows the pair picked now, asking for it only when it is not the one already here. */
async function showPair() {
  const pair = cryptoData?.scan ? pairCoins() : null;
  if (!pair || !$("pair-answer")) return;
  const key = `${pair.first}/${pair.second}/${cryptoData.scan.candlesAt}`;
  if (key === pairKey) { renderPair(); return; }
  pairKey = key;
  $("pair-answer").classList.add("asking");
  if (!pairData) $("pair-answer").innerHTML = `<p class="muted">Loading…</p>`;
  let data = null, problem = "";
  try {
    const res = await fetch(`/api/crypto/compare?first=${encodeURIComponent(pair.first)}&second=${encodeURIComponent(pair.second)}`, { cache: "no-store" });
    const body = await res.json();
    if (res.ok) data = body; else problem = body.error;
  } catch { problem = "The dashboard does not answer"; }
  // Another pair was picked meanwhile.
  if (pairKey !== key) return;
  pairData = data; pairProblem = problem;
  if (!data) pairKey = "";
  renderPair();
}

/** The period picked, or the longest one the two coins have. */
const pairPeriod = () => pairData.periods.find((p) => String(p.key) === pairPick.period) ?? pairData.periods.at(-1) ?? null;

function pairVerdict(p) {
  const { first, second } = pairData, one = `${coinCount(pairPick.amount)} ${first}`;
  const time = p.key === "all" ? `since ${pairDay(p.from)}` : p.key === 90 ? "in the last 3 months" : "in the last year";
  // 99.7% must not read as "all of them".
  const days = (share) => (share >= 100 ? `on any other day ${time}` : `on ${Math.min(99, Math.round(share))}% of the days ${time}`);
  const only = (to, from) => `It pays off only if ${to} then does better than ${from}: a coin that got cheaper can still get cheaper.`;
  if (p.level === "many") return { head: `${second} is cheaper than usual, counted in ${first}`, say: `At the last close ${one} bought more ${second} than ${days(p.abovePct)}.`, mean: `Switching from ${first} to ${second} now gets you more ${second} than on most days. ${only(second, first)}` };
  if (p.level === "few") return { head: `${second} is more expensive than usual, counted in ${first}`, say: `At the last close ${one} bought fewer ${second} than ${days(100 - p.abovePct)}.`, mean: `Switching from ${first} to ${second} now gets you fewer ${second} than on most days. The other way round, from ${second} to ${first}, gets you more ${first} than on most days. ${only(first, second)}` };
  return { head: "Nothing unusual now", say: `At the last close ${one} bought more ${second} than ${days(p.abovePct)}, and fewer than on the rest.`, mean: "Neither switch gets you clearly more than on other days." };
}

function renderPair() {
  const el = $("pair-answer"), d = pairData;
  if (!el) return;
  el.classList.remove("asking");
  if (!d) { el.innerHTML = `<p class="muted">${esc(pairProblem)}.</p>`; return; }
  const n = pairPick.amount, first = esc(d.first), second = esc(d.second), one = `${coinCount(n)} ${first}`, p = pairPeriod(), v = p && pairVerdict(p);
  const name = (x) => (x.key === 90 ? "3 months" : x.key === 365 ? "1 year" : `Since ${pairDay(x.from).replace(/^\d+ /, "")}`);
  const choice = d.periods.length > 1 ? `<div class="choice" role="group" aria-label="Compared with">${d.periods.map((x) => `<button type="button" id="pair-period-${x.key}" data-pair-period="${x.key}" aria-pressed="${x === p}">${name(x)}</button>`).join("")}</div>` : "";
  const when = { 1: "The day before", 7: "7 days before", 30: "30 days before", 90: "90 days before", 365: "A year before" };
  const row = (c) => `<tr><td class="coin"><b>${when[c.days]}</b><span class="small muted block">${pairDay(c.day)}</span></td>${cell(`${one} bought`, `${coinCount(n * c.ratio)} ${second}`)}${cell(`${first} since then`, signedPct(c.firstPct))}${cell(`${second} since then`, signedPct(c.secondPct))}${cell(`Switched to ${second} then, back now`, `${coinCount(n * c.back)} ${first}<span class="small block">${signedPct((c.back - 1) * 100)}</span>`)}</tr>`;
  const costs = (1 - ((1 - d.costs[0] / 100) * (1 - d.costs[1] / 100)) ** 2) * 100;
  el.innerHTML = `<div class="pair-now"><span>${one} buys</span><b><span id="pair-live">${coinCount(n * d.ratio)}</span> ${second}</b><span class="small muted" id="pair-when">at the last close</span></div>
    ${v ? `${choice}<div class="pair-say"><h3>${esc(v.head)}</h3><p>${esc(v.say)}</p><p class="muted">${esc(v.mean)}</p></div>
    <h4 class="pair-title">How many ${second} ${one} bought<span id="pair-usual" hidden>; dashed line: the usual ${coinCount(n * p.usual)}</span></h4><div class="chart" id="pair-chart"></div>` : `<p class="muted">These two have too few days together to say what is usual.</p>`}
    ${d.changes.length ? `<h3>Which one did better?</h3><div class="table-wrap"><table class="stack pair-table"><thead><tr><th>Before the last close</th><th class="num">${one} bought</th><th class="num">${first} since then</th><th class="num">${second} since then</th><th class="num">Switched to ${second} then, back now</th></tr></thead><tbody>${d.changes.map(row).join("")}</tbody></table></div>
    <p class="small muted">Up to the ${cryptoDay(d.day)} close (00:00 UTC). “Switched to ${second} then, back now” is what your ${one} would be today, after about ${pct(costs, 1)} in costs for switching there and back. This only compares: it is not a signal, and none of the ten strategies uses it.</p>` : ""}`;
  drawPairChart();
  pairWatcher?.disconnect();
  if ($("pair-chart")) { pairWatcher = new ResizeObserver(drawPairChart); pairWatcher.observe($("pair-chart")); }
  paintPair();
}

/** The big number follows live prices when both coins have one. */
function paintPair() {
  if (!pairData || !$("pair-live")) return;
  const [a, b] = [pairData.first, pairData.second].map((s) => cryptoLive?.prices?.[s]?.price);
  const live = a > 0 && b > 0;
  $("pair-live").textContent = coinCount(pairPick.amount * (live ? a / b : pairData.ratio));
  $("pair-when").textContent = live && !cryptoLive.problem ? "at live prices" : live ? "at the last prices that arrived" : "at the last close";
}

/** Drawn at the size it is shown, so its text stays readable on a phone. */
function drawPairChart() {
  const box = $("pair-chart"), p = pairData && pairPeriod();
  if (!box || !p || !box.clientWidth) return;
  const w = box.clientWidth, narrow = w < 560, h = narrow ? 210 : 250, top = 10, bottom = 26, n = pairPick.amount;
  if (box.dataset.width === String(w)) return;
  box.dataset.width = w;
  // Beside the chart its name would take a third of a phone's width, so there it stands above it.
  $("pair-usual").hidden = !narrow;
  const points = pairData.points.filter(([d]) => d >= p.from).map(([d, r]) => [d, r * n]);
  const [lo, hi] = [p.low.ratio * n, p.high.ratio * n], usual = p.usual * n;
  const rough = (hi - lo || hi * 0.1) / 4, unit = 10 ** Math.floor(Math.log10(rough)), step = [1, 2, 5, 10].map((x) => x * unit).find((x) => x >= rough);
  const from = Math.floor(lo / step + 1e-9), to = Math.max(from + 1, Math.ceil(hi / step - 1e-9));
  const mark = (v) => (hi >= 10_000 ? v.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 2 }) : v.toLocaleString("en-US", { maximumFractionDigits: Math.min(20, Math.max(0, -Math.floor(Math.log10(step) + 1e-9))) }));
  const ticks = Array.from({ length: to - from + 1 }, (_, i) => (from + i) * step);
  const usualText = `usual ${coinCount(usual)}`;
  const left = 10 + 7 * Math.max(...ticks.map((t) => mark(t).length)), right = narrow ? 8 : 14 + 7 * usualText.length;
  const first = points[0][0], last = points.at(-1)[0];
  const x = (d) => left + ((d - first) / (last - first)) * (w - left - right), y = (v) => top + ((to * step - v) / ((to - from) * step)) * (h - top - bottom);
  const dates = narrow ? [0, 1] : [0, 1 / 3, 2 / 3, 1], end = points.at(-1);
  box.innerHTML = `<svg viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="How many ${esc(pairData.second)} ${coinCount(n)} ${esc(pairData.first)} bought from ${pairDay(first)} to ${pairDay(last)}: lowest ${coinCount(lo)}, highest ${coinCount(hi)}, usual ${coinCount(usual)}.">
    ${ticks.map((t) => `<line x1="${left}" x2="${w - right}" y1="${y(t)}" y2="${y(t)}" stroke="var(--border)"/><text x="${left - 6}" y="${y(t) + 4}" text-anchor="end">${mark(t)}</text>`).join("")}
    ${dates.map((s) => { const d = Math.round(first + s * (last - first)); return `<text x="${x(d)}" y="${h - 5}" text-anchor="${s === 0 ? "start" : s === 1 ? "end" : "middle"}">${pairDay(d)}</text>`; }).join("")}
    <line x1="${left}" x2="${w - right}" y1="${y(usual)}" y2="${y(usual)}" stroke="var(--muted)" stroke-width="1.5" stroke-dasharray="6 4"/>${narrow ? "" : `<text x="${w - right + 8}" y="${y(usual) + 4}">${usualText}</text>`}
    <path d="${points.map(([d, r], i) => `${i ? "L" : "M"}${x(d).toFixed(1)},${y(r).toFixed(1)}`).join("")}" fill="none" stroke="var(--series-1)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
    <line data-cross y1="${top}" y2="${h - bottom}" stroke="var(--muted)" visibility="hidden"/><circle data-dot cx="${x(end[0])}" cy="${y(end[1])}" r="4" fill="var(--series-1)" stroke="var(--panel)" stroke-width="2"/>
  </svg><div class="chart-tip" hidden></div>`;
  const cross = box.querySelector("[data-cross]"), dot = box.querySelector("[data-dot]"), tip = box.querySelector(".chart-tip");
  const place = ([d, r]) => { dot.setAttribute("cx", x(d)); dot.setAttribute("cy", y(r)); cross.setAttribute("x1", x(d)); cross.setAttribute("x2", x(d)); };
  box.onpointermove = (e) => {
    const at = first + ((e.clientX - box.getBoundingClientRect().left - left) / (w - left - right)) * (last - first);
    const near = points.reduce((a, b) => (Math.abs(b[0] - at) < Math.abs(a[0] - at) ? b : a));
    place(near);
    cross.setAttribute("visibility", "visible");
    tip.innerHTML = `<b>${pairDay(near[0])}</b><span>${coinCount(n)} ${esc(pairData.first)} bought</span><span class="num">${coinCount(near[1])} ${esc(pairData.second)}</span><span>Against the usual</span><span class="num">${pct((near[1] / usual - 1) * 100, 0, true)}</span>`;
    tip.hidden = false;
    tip.style.left = `${x(near[0]) > w / 2 ? x(near[0]) - tip.offsetWidth - 10 : x(near[0]) + 10}px`;
  };
  box.onpointerleave = () => { place(end); cross.setAttribute("visibility", "hidden"); tip.hidden = true; };
}

function pickPair(change) {
  savePair({ ...pairCoins(), ...change });
  const pair = pairCoins();
  for (const which of ["first", "second"]) if ($(`pair-${which}`)) $(`pair-${which}`).value = pair[which];
  if ($("pair-amount")) $("pair-amount").value = pairPick.amount;
  showPair();
}

// ---------------------------------------------------------------- live prices and news

function paintCryptoLive() {
  const live = cryptoLive;
  if (!live || !cryptoData) return;
  for (const el of document.querySelectorAll("[data-live]")) {
    const p = live.prices[el.dataset.live];
    el.textContent = p ? coinPrice(p.price) : "–";
  }
  for (const el of document.querySelectorAll("[data-live-day]")) {
    const p = live.prices[el.dataset.liveDay];
    el.innerHTML = p ? `${signedPct(p.dayPct)}${el.closest(".tile, .coin-now") ? " in 24 hours" : ""}` : "";
  }
  for (const el of document.querySelectorAll("[data-live-since]")) {
    const p = live.prices[el.dataset.liveSince], entry = Number(el.dataset.entry);
    if (p && entry > 0) el.innerHTML = signedPct((p.price / entry - 1) * 100);
  }
  const m = live.market, mood = live.mood;
  if ($("crypto-altcoins") && m) {
    $("crypto-altcoins").textContent = m.altcoinsMonthPct === null ? "–" : pct(m.altcoinsMonthPct, 0, true);
    $("crypto-altcoins-sub").textContent = m.bitcoinShare === null ? "" : `Bitcoin is ${pct(m.bitcoinShare, 0)} of the market`;
  }
  if ($("crypto-mood") && mood) { $("crypto-mood").textContent = mood.value; $("crypto-mood-sub").textContent = mood.label.toLowerCase(); }
  paintPair();
  renderCryptoAlerts();
}

/** What needs attention now: a stop that was hit since the last close, and anything out of date. */
function renderCryptoAlerts() {
  const el = $("crypto-alerts");
  if (!el || !cryptoData.scan) return;
  const live = cryptoLive;
  const out = stopsHit().map(({ strategy, coin, now }) => `<div class="banner bad"><b>${esc(coin.symbol)} fell to its stop.</b> ${esc(strategyNumber(strategy))} says sell now: it is at ${coinPrice(now)}, the stop was ${coinPrice(coin.stop)}. <button class="linkish" type="button" data-coin="${esc(coin.symbol)}">See ${esc(coin.symbol)}</button></div>`);
  if (cryptoData.scan.due) out.push(`<div class="banner">These signals are from ${cryptoDay(cryptoData.scan.day)}. A newer day has closed: press <b>Run scan</b>.</div>`);
  if (cryptoData.scan.filtersChanged) out.push(`<div class="banner">The coin filters changed in Settings. Press <b>Run scan</b> to use them.</div>`);
  if (live?.problem) out.push(`<div class="banner">Live prices are not updating${live.at ? `; these are from ${new Date(live.at).toLocaleTimeString()}` : ""}.</div>`);
  if (cryptoData.scan.problems.length) out.push(`<details class="fold small" id="crypto-problems"><summary>${cryptoData.scan.problems.length} problem${cryptoData.scan.problems.length === 1 ? "" : "s"} with the data</summary><ul class="notes">${cryptoData.scan.problems.map((p) => `<li>${esc(p)}</li>`).join("")}</ul></details>`);
  const html = out.join(""), head = todayHead();
  if (el.dataset.shown !== html) {
    const open = $("crypto-problems")?.open;
    el.dataset.shown = html; el.innerHTML = html;
    if (open) $("crypto-problems")?.setAttribute("open", "");
  }
  if ($("today-head").textContent !== head) $("today-head").textContent = head;
  // The signal in the table is the close's; a stop hit since then is said beside it.
  const hit = new Set(stopsHit().filter((x) => x.strategy === pickedStrategies()[1]).map((x) => x.coin.symbol));
  for (const mark of document.querySelectorAll("[data-stop-hit]")) mark.hidden = !hit.has(mark.dataset.stopHit);
}

function newsLine(h) {
  const url = safeUrl(h.url ?? ""), coins = h.relatedSymbols.slice(0, 3);
  return `<li>${url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(h.title)}</a>` : `<span class="headline">${esc(h.title)}</span>`}<span class="small muted block">${coins.length ? `<b>${coins.map(esc).join(", ")}</b> · ` : ""}${esc(h.source ?? "")} · ${ago(h.published)}</span></li>`;
}

function renderCryptoNews() {
  const el = $("crypto-news");
  if (!el) return;
  // Empty lines of the same height hold the place, so nothing below moves when the headlines arrive.
  if (!cryptoNews) { el.innerHTML = `${newsChoice()}<p class="unseen" role="status">Loading the news…</p><ul class="headlines wide waiting" aria-hidden="true">${"<li><span></span><span></span></li>".repeat(NEWS_ROWS)}</ul>`; return; }
  const open = $("crypto-news-more")?.open;
  const mine = new Set(["BTC", ...cryptoData.favourites.map((f) => f.symbol)]);
  const list = cryptoNewsMine ? cryptoNews.news.filter((h) => h.relatedSymbols.some((c) => mine.has(c))) : cryptoNews.news;
  const rest = list.slice(NEWS_ROWS, NEWS_MOST);
  el.innerHTML = `${newsChoice()}
    ${list.length ? `<ul class="headlines wide">${list.slice(0, NEWS_ROWS).map(newsLine).join("")}</ul>` : `<p class="muted">${cryptoNews.problem ? "The news could not be read; it is tried again in a few minutes." : "No headlines right now."}</p>`}
    ${rest.length ? `<details class="fold" id="crypto-news-more" ${open ? "open" : ""}><summary>Show ${rest.length} more</summary><ul class="headlines wide">${rest.map(newsLine).join("")}</ul></details>` : ""}`;
}

const newsChoice = () => `<div class="choice" role="group" aria-label="Which news"><button type="button" id="news-all" data-news="all" aria-pressed="${!cryptoNewsMine}">All</button><button type="button" id="news-mine" data-news="mine" aria-pressed="${cryptoNewsMine}">Bitcoin and favourites</button></div>`;

// ---------------------------------------------------------------- one coin

async function openCoinDrawer(symbol) {
  openSymbol = null; openTrend = null; settingsData = null; openCoin = symbol;
  $("drawer-title").innerHTML = `<div class="sym">${esc(symbol)}</div><div class="company">${esc(coinName(symbol))}</div>`;
  $("drawer-body").innerHTML = `<p class="muted">Loading…</p>`;
  $("drawer").scrollTop = 0;
  $("drawer").classList.add("open"); $("scrim").classList.add("open"); $("drawer").setAttribute("aria-hidden", "false");
  $("drawer-close").focus();
  let data, ok;
  try {
    const res = await fetch(`/api/crypto/coin?symbol=${encodeURIComponent(symbol)}`, { cache: "no-store" });
    ok = res.ok; data = await res.json();
  } catch { ok = false; data = { error: "The dashboard does not answer" }; }
  // The reader may have opened something else meanwhile.
  if (openCoin !== symbol) return;
  $("drawer-body").innerHTML = ok ? coinDetails(data) : `<p class="muted">${esc(data.error)}.</p>`;
  paintCryptoLive();
}

function coinDetails(d) {
  const view = (v) => {
    const met = v.checks.filter((c) => c.ok).length;
    const say = v.state ? statePill(v.state) : v.waitsFor ? `<span class="pill warn">Next pick ${cryptoDay(v.waitsFor)}</span>` : `<span class="small muted">${met} of ${v.checks.length} met</span>`;
    return `<details class="coin-rule" ${v.state && v.state !== "cash" ? "open" : ""}><summary><span class="coin-rule-name">${esc(v.name)}</span>${say}</summary>${v.checks.map((c) => `<div class="gate"><span class="${c.ok ? "ok" : "no"}" role="img" aria-label="${c.ok ? "met" : "not met"}">${c.ok ? "✓" : "✗"}</span><span>${esc(c.label)}</span><span class="gd">${esc(c.detail)}</span></div>`).join("")}${v.state === "hold" ? `<p class="small muted">It was bought earlier: a buy condition that is no longer met does not mean sell.</p>` : ""}</details>`;
  };
  const news = (cryptoNews?.news ?? []).filter((h) => h.relatedSymbols.includes(d.symbol)).slice(0, 6);
  const r = d.scanner;
  const bar = (name, value) => `<div class="factor"><span>${name}</span><span class="bar"><span style="width:${value.toFixed(0)}%"></span></span><span class="num">${value.toFixed(0)}</span></div>`;
  return `<div class="coin-body"><div class="coin-now"><span class="value num">${livePrice(d.symbol)}</span> ${liveDay(d.symbol)}<span class="small muted block">Closed at ${coinPrice(d.close)} on ${cryptoDay(d.day)}</span></div>
    <div class="coin-links"><a class="btn secondary small" href="https://www.tradingview.com/chart/?symbol=BINANCE:${encodeURIComponent(d.symbol)}USDT" target="_blank" rel="noopener noreferrer">Open the chart on TradingView</a>${d.symbol === "BTC" ? "" : `<button class="btn secondary small" type="button" ${d.favourite ? `data-unfavourite="${esc(d.symbol)}"` : `data-favourite="${esc(d.symbol)}"`}>${d.favourite ? "Remove from favourites" : "Add to favourites"}</button>`}</div>
    ${d.refused ? `<div class="banner">No altcoin strategy may buy it today: ${esc(d.refused)}.</div>` : ""}
    <h3>What each strategy says</h3><div class="coin-rules">${d.strategies.map(view).join("")}</div><p class="small muted">✓ is a buy condition that was met at the last close. Press a strategy to see its conditions.</p>
    ${r ? `<h3>Scanner score ${r.score.toFixed(0)} of 100</h3>${bar("vs Bitcoin", r.parts.strength)}${bar("Rise", r.parts.momentum)}${bar("Trend", r.parts.trend)}${bar("Volume", r.parts.volume)}${bar("Breakout", r.parts.breakout)}<p class="small muted">Shows what is moving. It is not a buy signal.</p>
      <h3>Its numbers</h3>${facts([["In 7 days", signedPct(r.week, 0)], ["In 30 days", signedPct(r.month, 0)], ["In 90 days", signedPct(r.quarter, 0)], ["Against Bitcoin in 30 days", `${aheadText(r)} points`], ["Traded, against the 20 days before", `${r.volumeRatio.toFixed(1)}×`], ["RSI (above 70 is hot, below 30 is cold)", r.rsi.toFixed(0)], ["Moves on a typical day", pct(r.dailyMovePct)]])}` : ""}
    ${d.marketCap !== null || d.dollarVolume !== null ? `<h3>Size</h3>${facts([["All coins together", bigMoney(d.marketCap)], ["Traded in 24 hours, all exchanges", bigMoney(d.dollarVolume)]])}` : ""}
    <h3>News</h3>${news.length ? `<ul class="headlines">${news.map(newsLine).join("")}</ul>` : `<p class="small muted">No recent headline names it.</p>`}</div>`;
}

// ---------------------------------------------------------------- actions

/** Sends a choice and shows the page the server answers with. Returns an error message or null. */
async function cryptoPost(what, body) {
  try {
    const res = await fetch(`/api/crypto/${what}`, { method: "POST", headers: { "x-advisor-action": "1", "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok) return data.error ?? `Failed (${res.status})`;
    cryptoData = data;
    renderCrypto();
    return null;
  } catch { return "The dashboard does not answer"; }
}

async function chooseFavourite(symbol, on) {
  cryptoMessage = on ? `Reading ${symbol.toUpperCase()}…` : "";
  if ($("favourite-message")) $("favourite-message").textContent = cryptoMessage;
  const error = await cryptoPost("favourite", { symbol, on });
  cryptoMessage = error ?? "";
  if ($("favourite-message")) $("favourite-message").textContent = cryptoMessage;
  if (!error) refreshCryptoLive();
  return error;
}

function pickStrategy(id) {
  const s = cryptoStrategy(id);
  cryptoPick[s.group] = id;
  try { localStorage.setItem(`crypto-${s.group}`, id); } catch {}
  cryptoShown = null;
  renderCrypto();
}

/** A click on this side; true when it was handled. */
function cryptoClick(e) {
  const at = (selector) => e.target.closest(selector);
  const remove = at("[data-unfavourite]"), add = at("[data-favourite]");
  if (remove || add) {
    const symbol = (remove ?? add).dataset[remove ? "unfavourite" : "favourite"], inDrawer = Boolean(at("#drawer"));
    chooseFavourite(symbol, Boolean(add)).then(() => { if (inDrawer && openCoin === symbol) openCoinDrawer(symbol); });
    return true;
  }
  const news = at("[data-news]");
  if (news) { cryptoNewsMine = news.dataset.news === "mine"; renderCryptoNews(); $(`news-${news.dataset.news}`)?.focus({ preventScroll: true }); return true; }
  const period = at("[data-pair-period]");
  if (period) { savePair({ period: period.dataset.pairPeriod }); renderPair(); $(`pair-period-${pairPick.period}`)?.focus({ preventScroll: true }); return true; }
  if (at("#pair-swap")) {
    const { first, second } = pairCoins();
    // The other way round starts from what the amount buys: 0.07 BTC becomes the 57 SOL it is worth.
    const worth = pairData?.first === first && pairData.second === second ? Number((pairPick.amount * pairData.ratio).toPrecision(4)) : pairPick.amount;
    pickPair({ first: second, second: first, amount: worth });
    return true;
  }
  const jump = at("[data-jump]");
  if (jump) {
    const part = $(jump.dataset.jump);
    if (part?.tagName === "DETAILS") part.open = true;
    cryptoScroll(part, "start");
    return true;
  }
  const standard = at("[data-standard]");
  if (standard) {
    const s = cryptoStrategy(standard.dataset.standard);
    // The button goes away once the settings are standard; the keyboard stays with the settings.
    cryptoPost("settings", { strategy: s.id, values: Object.fromEntries(s.settings.map((x) => [x.key, x.standard])) }).then(() => $(`opt-${s.id}-${s.settings[0].key}`)?.focus({ preventScroll: true }));
    return true;
  }
  if (at("#crypto-backtest")) { cryptoShown = null; start("/api/crypto/backtest", {}); return true; }
  const strategy = at("[data-strategy]");
  if (strategy) {
    pickStrategy(strategy.dataset.strategy);
    // Picked from elsewhere on the page: show the strategy itself.
    if (!strategy.matches(".strategy")) {
      const button = $(`pick-${strategy.dataset.strategy}`);
      button?.focus({ preventScroll: true });
      cryptoScroll(button?.closest(".strategy-box"), "start");
    } else {
      // On a phone the panel can open below the edge of the screen: bring its first lines in.
      const title = $(`pick-${strategy.dataset.strategy}`)?.closest(".strategy-box").querySelector(".strategy-idea");
      if (title && title.getBoundingClientRect().bottom > innerHeight) cryptoScroll(title, "center");
    }
    return true;
  }
  const coin = at("[data-coin]");
  if (coin) { openCoinDrawer(coin.dataset.coin); return true; }
  return false;
}

async function cryptoChange(e) {
  const el = e.target;
  if (el.id === "use-switch") {
    const error = await cryptoPost("switch", { on: el.checked });
    if (error) { el.checked = !el.checked; alert(error); }
  } else if (el.dataset.setting) {
    const error = await cryptoPost("settings", { strategy: el.dataset.of, values: { [el.dataset.setting]: el.value } });
    if (error) alert(error);
  } else if (el.id === "pair-first" || el.id === "pair-second") {
    const now = pairCoins(), which = el.id.slice(5), other = which === "first" ? "second" : "first";
    // Picking the coin that is already on the other side means the two change places.
    pickPair({ [which]: el.value, ...(el.value === now[other] ? { [other]: now[which] } : {}) });
  } else if (el.id === "pair-amount") {
    const amount = Number(el.value);
    if (amount > 0 && amount <= 1e12) { savePair({ amount }); renderPair(); } else el.value = pairPick.amount;
  }
}

function cryptoSubmit(e) {
  if (e.target.id !== "favourite-form") return;
  e.preventDefault();
  const symbol = $("favourite-name").value.trim();
  if (symbol) chooseFavourite(symbol, true).then((error) => { if (!error && $("favourite-name")) $("favourite-name").value = ""; });
}
