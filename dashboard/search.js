"use strict";
/*
 * The search field near the top: stocks and market indexes on the Stocks side, coins on the Crypto side.
 * Loaded after the page's own script, whose helpers ($, esc, safeUrl, load, showTab …) it uses.
 *
 * Our own lists and the indexes answer at once. After a short pause in typing the server also looks beyond
 * them, so a stock or coin that is on none of them is recognised, without any opinion on it.
 * The page's own refreshes never touch the field or its list.
 */

const SEARCH_SIDES = {
  stocks: {
    label: "Search stocks and indexes",
    hint: "Search a stock or index, like S&P 500",
    ours: "On today's lists",
    outside: "Not on today's lists: no opinion on these",
    more: (n) => `${n} more on today's lists`,
    nothing: (text) => `No US company or index found for “${text}”. Check the spelling. Funds (ETFs) are not searched.`,
    noneOfOurs: "Nothing on today's lists.",
  },
  crypto: {
    label: "Search coins",
    hint: "Search a coin, such as SOL or Solana",
    ours: "On our coin list",
    outside: "Not on our coin list",
    more: (n) => `${n} more on our coin list`,
    nothing: (text) => `No coin found for “${text}”. Check the spelling.`,
    noneOfOurs: "Nothing on our coin list.",
  },
};

/** The words the tabs themselves use; the Trends labels come from TREND_LABELS. */
const SEARCH_STATUS = {
  ready: { text: "Buy", cls: "good" },
  watch: { text: "Watch", cls: "warn" },
  avoid: { text: "Not today", cls: "bad" },
  passes: { text: "Passes every rule", cls: "neutral" },
  mine: { text: "My positions", cls: "neutral" },
};

const finder = {
  side: null,
  /** The letters the shown results belong to; null while there is nothing to show. */
  text: null,
  /** Counts up with every change, so a late answer to earlier letters is dropped. */
  turn: 0,
  timer: null,
  own: [],
  indexes: [],
  outside: [],
  more: 0,
  moreIndexes: 0,
  /** Our first result is exactly what was typed, or the first index or the first one from outside fits better: the server says so. */
  sure: false,
  indexFirst: false,
  outsideFirst: false,
  /** Waiting for our own lists, or for the wider search. */
  readingOwn: false,
  readingOutside: false,
  problem: null,
  /** The marked result; `moved` once the reader chose it with the arrows or the mouse. */
  active: 0,
  moved: false,
  /** Return was pressed before the answer was there. */
  enter: false,
  open: false,
};

const searchTabName = (id) => document.querySelector(`#tabs [data-tab="${id}"]`)?.textContent ?? id;
const searchRows = () => [...finder.own, ...finder.indexes, ...finder.outside];

// ---------------------------------------------------------------- asking

/** Follows the side of the page: another side is another list, so what was typed goes. */
function syncSearch() {
  const side = tab === "crypto" ? "crypto" : "stocks";
  if (finder.side === side) return;
  finder.side = side;
  $("search-field").placeholder = SEARCH_SIDES[side].hint;
  $("search-field").setAttribute("aria-label", SEARCH_SIDES[side].label);
  clearSearch();
}

function clearSearch() {
  $("search-field").value = "";
  searchTyped();
}

async function searchAsk(path, side, text) {
  const res = await fetch(`${path}?side=${side}&q=${encodeURIComponent(text)}`, { cache: "no-store" });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? `Failed (${res.status})`);
  return data;
}

async function searchTyped() {
  const turn = ++finder.turn, side = finder.side;
  // Signs no name is written with are left out here; the server refuses them.
  const text = $("search-field").value.replace(/[^\p{L}\p{M}\p{N}.,&'’+/()!$:-]+/gu, " ").trim();
  clearTimeout(finder.timer);
  $("search-clear").hidden = $("search-field").value === "";
  Object.assign(finder, { moved: false, enter: false, sure: false, indexFirst: false, outsideFirst: false, problem: null, readingOutside: false });
  if (!/[\p{L}\p{N}]/u.test(text)) {
    Object.assign(finder, { text: null, own: [], indexes: [], outside: [], more: 0, moreIndexes: 0, readingOwn: false, open: false });
    drawSearch();
    return;
  }
  finder.readingOwn = true;
  let answer;
  try { answer = await searchAsk("/api/search", side, text); }
  catch { answer = { results: [], indexes: [], more: 0, moreIndexes: 0, askOutside: false, problem: "The dashboard does not answer." }; }
  if (turn !== finder.turn) return;
  // A dashboard started before the indexes came sends none, and still has to work.
  const { results: own, more, moreIndexes = 0 } = answer, indexes = (answer.indexes ?? []).map((r) => ({ ...r, index: true }));
  Object.assign(finder, { text, own, indexes, outside: [], sure: answer.sure === true, indexFirst: answer.indexFirst === true, more, moreIndexes, readingOwn: false, readingOutside: answer.askOutside, problem: answer.problem ?? null, open: true });
  drawSearch();
  if (finder.enter) searchEnter();
  if (answer.askOutside) finder.timer = setTimeout(() => searchOutside(turn, side, text), answer.pauseMs);
}

async function searchOutside(turn, side, text) {
  let answer;
  try { answer = await searchAsk("/api/search/outside", side, text); }
  catch { answer = { results: [], problem: "no answer" }; }
  if (turn !== finder.turn) return;
  finder.readingOutside = false;
  finder.outside = answer.results.map((r) => ({ ...r, outside: true }));
  finder.outsideFirst = answer.first === true && finder.outside.length > 0;
  if (answer.problem) finder.problem = `${finder.own.length ? "" : `${SEARCH_SIDES[side].noneOfOurs} `}The wider search does not answer right now.`;
  drawSearch();
  if (finder.enter) searchEnter();
}

// ---------------------------------------------------------------- drawing

function searchTags(r) {
  const tag = (text, cls) => `<span class="tag ${cls}">${esc(text)}</span>`;
  if (r.index) return tag(r.place, "neutral");
  if (r.outside) return finder.side === "stocks" ? tag(r.exchange, "neutral") : r.onBinance ? tag("Can be added", "neutral") : r.onBinance === false ? tag("Not on Binance", "neutral") : "";
  if (finder.side === "crypto") return r.refused ? tag("Left out by the filters", "warn") : tag("Passes the filters", "neutral");
  return r.places.map((p) => {
    const s = SEARCH_STATUS[p.status] ?? TREND_LABELS[p.status];
    return tag(`${searchTabName(p.tab)}: ${s.text}`, s.cls);
  }).join("");
}

function drawSearch() {
  const words = SEARCH_SIDES[finder.side], rows = searchRows(), field = $("search-field");
  // Until the reader chooses, the best fit is marked.
  const beforeOutside = finder.own.length + finder.indexes.length;
  if (!finder.moved) finder.active = finder.outsideFirst ? beforeOutside : finder.indexFirst ? finder.own.length : 0;
  const row = (r, i) => `<div class="found-row" role="option" id="found-${i}" data-found="${i}" aria-selected="${i === finder.active}"><b>${esc(r.symbol)}</b><span class="found-name">${r.name === r.symbol ? "" : esc(r.name)}</span><span class="found-tags">${searchTags(r)}</span></div>`;
  const group = (list, from, title, shown) => (list.length ? `<div role="group" aria-label="${esc(title)}">${shown ? `<div class="found-head" aria-hidden="true">${esc(title)}</div>` : ""}${list.map((r, i) => row(r, from + i)).join("")}</div>` : "");
  $("search-list").innerHTML = group(finder.own, 0, words.ours, false) + group(finder.indexes, finder.own.length, "Indexes: no opinion on these", true) + group(finder.outside, beforeOutside, words.outside, true);

  const notes = [];
  const more = [finder.more && words.more(finder.more), finder.moreIndexes && `${finder.moreIndexes} more index${finder.moreIndexes === 1 ? "" : "es"}`].filter(Boolean);
  if (more.length) notes.push(`${more.join(" and ")}. Type more letters.`);
  if (finder.problem) notes.push(finder.problem);
  else if (finder.readingOutside) notes.push("Looking beyond our lists…");
  else if (!rows.length && finder.text !== null) notes.push([...finder.text].length < 2 ? "Type one more letter." : words.nothing(finder.text));
  $("search-note").textContent = notes.join(" ");
  $("search-note").hidden = notes.length === 0;

  $("search-list").setAttribute("aria-label", words.label);
  $("search-list").hidden = rows.length === 0;
  $("search-results").hidden = !finder.open;
  field.setAttribute("aria-expanded", String(finder.open && rows.length > 0));
  if (finder.open && rows.length) field.setAttribute("aria-activedescendant", `found-${finder.active}`);
  else field.removeAttribute("aria-activedescendant");
  // Read out once things have settled, not with every letter.
  $("search-say").textContent = !finder.open || finder.readingOutside ? "" : `${rows.length ? `${rows.length} result${rows.length === 1 ? "" : "s"}. ` : ""}${notes.join(" ")}`;
}

function searchMark(i, scroll = true) {
  finder.active = i;
  finder.moved = true;
  for (const el of $("search-list").querySelectorAll("[data-found]")) el.setAttribute("aria-selected", String(Number(el.dataset.found) === i));
  $("search-field").setAttribute("aria-activedescendant", `found-${i}`);
  if (scroll) $(`found-${i}`)?.scrollIntoView({ block: "nearest" });
}

function showSearch(open) {
  if (finder.open === open) return;
  finder.open = open;
  if (!open) finder.enter = false;
  drawSearch();
}

// ---------------------------------------------------------------- choosing

/** Return opens the marked result. When a better one may still be on its way, it waits for it. */
function searchEnter() {
  const rows = searchRows(), picked = rows[finder.active];
  finder.enter = finder.readingOwn || (finder.readingOutside && !finder.moved && !finder.sure);
  if (finder.enter) { drawSearch(); return; }
  if (picked && finder.open) chooseFound(picked);
}

function chooseFound(r) {
  const { side } = finder;
  clearSearch();
  $("search-field").blur();
  if (r.outside || r.index) openFoundDrawer(r, side);
  else (side === "crypto" ? openFoundCoin(r) : openFoundStock(r)).catch(() => { $("job").textContent = "The dashboard does not answer"; });
}

async function openFoundCoin(r) {
  if (!cryptoData) await load();
  if (tab === "crypto") openCoinDrawer(r.symbol);
}

/** Stays on this tab when the stock is here, else goes to the first tab that has it. */
async function openFoundStock(r) {
  const place = r.places.find((p) => p.tab === tab) ?? r.places[0];
  if (place.tab !== tab) await showTab(place.tab);
  if (tab !== place.tab || showFoundStock(place, r.symbol)) return;
  // The page can be older than the lists the server searched.
  await load();
  if (tab === place.tab) showFoundStock(place, r.symbol);
}

function showFoundStock(place, symbol) {
  const inTable = (id) => [...$(id).querySelectorAll("tr")].find((tr) => tr.querySelector("td b")?.textContent === symbol);
  if (place.status === "mine") return pointAt(inTable("mine"));
  if (place.tab === "gold") return pointAt($("gold-view").querySelector(`[data-gold="${CSS.escape(symbol)}"]`));
  const c = place.tab === "trends" ? trendCompany(symbol) : bySymbol.get(symbol);
  if (!c) return false;
  if (place.tab === "trends") openTrendDrawer(c); else openDrawer(c);
  $("drawer").scrollTop = 0;
  $("drawer-close").focus();
  return true;
}

/** Where a tab has no panel for a company, its row is brought into view and marked for a moment. */
function pointAt(row) {
  if (!row) return false;
  for (let fold = row.closest("details"); fold; fold = fold.parentElement.closest("details")) fold.open = true;
  row.tabIndex = -1;
  row.focus({ preventScroll: true });
  row.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  row.classList.add("found-here");
  setTimeout(() => row.classList.remove("found-here"), 3000);
  return true;
}

// ---------------------------------------------------------------- an index, and what is on none of our lists

function openFoundDrawer(r, side) {
  openSymbol = null; openTrend = null; settingsData = null; openCoin = side === "crypto" ? r.symbol : null;
  const chart = safeUrl(`https://www.tradingview.com/chart/?symbol=${encodeURIComponent(r.chart)}`);
  const link = chart ? `<a class="btn secondary" href="${esc(chart)}" target="_blank" rel="noopener noreferrer">Open the chart on TradingView</a>` : "";
  $("drawer-title").innerHTML = `<div class="sym">${esc(r.symbol)}</div><div class="company">${[r.name, r.exchange ?? r.place].filter(Boolean).map(esc).join(" · ")}</div>`;
  $("drawer-body").innerHTML = r.index ? foundIndex(r, link) : side === "crypto" ? foundCoin(r, link) : `<p><b>It is not on any of today's lists, so the tool has no opinion on it</b>, good or bad.</p>
    <p class="found-links">${link}</p>
    <p class="small muted">Trends follows only the companies of its eight themes. The other three tabs keep only the companies that fitted their rules at the last scan.</p>`;
  $("drawer").scrollTop = 0;
  $("drawer").classList.add("open"); $("scrim").classList.add("open"); $("drawer").setAttribute("aria-hidden", "false");
  $("drawer-close").focus();
}

const foundIndex = (r, link) => `<p><b>${esc(r.about)}</b></p>
    <p>An index is a measure, not a share, so it cannot be bought itself. The tool has no opinion on it, good or bad.</p>
    <p class="found-links">${link}</p>`;

function foundCoin(r, link) {
  const add = `<p>You can add it to your favourites. The tool then reads its prices and shows what each strategy says about it.</p>
    <p class="found-links"><button class="btn" type="button" data-found-add="${esc(r.symbol)}">Add to favourites</button>${link}</p><p class="small" id="found-say" role="status"></p>`;
  const cannot = r.onBinance === false
    ? "It does not trade against USDT on Binance, where the tool reads its prices, so it cannot be followed here."
    : "Binance does not answer right now, so it is not known whether this coin can be added. Search for it again in a minute.";
  return `<p><b>It is not on our coin list</b>, so no strategy has looked at it.</p>
    ${r.onBinance ? add : `<p>${cannot}</p><p class="found-links">${link}</p>`}
    <p class="small muted">The list holds the coins that were big enough and traded enough at the last scan, and your favourites.</p>`;
}

async function addFound(button) {
  const symbol = button.dataset.foundAdd, say = $("found-say");
  button.disabled = true;
  say.textContent = "Reading its prices…";
  const error = await chooseFavourite(symbol, true);
  // The reader may have closed the panel or opened something else meanwhile.
  if (openCoin !== symbol || !say.isConnected) return;
  if (!error) { openCoinDrawer(symbol); return; }
  button.disabled = false;
  say.textContent = `${error}.`;
}

// ---------------------------------------------------------------- listening

$("search-field").addEventListener("input", searchTyped);
for (const event of ["focus", "click"]) $("search-field").addEventListener(event, () => { if (finder.text !== null) showSearch(true); });
$("search-field").addEventListener("keydown", (e) => {
  if (e.isComposing) return;
  const rows = searchRows();
  if (e.key === "Enter") {
    e.preventDefault();
    if (!finder.open && finder.text !== null) showSearch(true);
    else searchEnter();
  } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && finder.text !== null) {
    e.preventDefault();
    if (!finder.open) showSearch(true);
    else if (rows.length) searchMark((finder.active + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length);
  }
});
$("search").addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || e.isComposing) return;
  // One press, one step: the list, then the letters, then the field. Nothing behind it closes.
  e.preventDefault(); e.stopPropagation();
  if (finder.open) showSearch(false);
  else if ($("search-field").value) clearSearch();
  else $("search-field").blur();
});
$("search").addEventListener("focusout", (e) => { if (!$("search").contains(e.relatedTarget)) showSearch(false); });
// On a phone, a tap beside the field does not always take the cursor out of it.
document.addEventListener("pointerdown", (e) => { if (!$("search").contains(e.target)) showSearch(false); });
// The field keeps the cursor while a result is pressed, so the list does not close under the finger.
$("search-results").addEventListener("mousedown", (e) => e.preventDefault());
$("search-list").addEventListener("mousemove", (e) => {
  const row = e.target.closest("[data-found]");
  // A list that opens under a resting mouse sends this event too; only a hand that moves chooses.
  if (row && (e.movementX || e.movementY) && Number(row.dataset.found) !== finder.active) searchMark(Number(row.dataset.found), false);
});
$("search-list").addEventListener("click", (e) => {
  const row = e.target.closest("[data-found]");
  if (row) chooseFound(searchRows()[Number(row.dataset.found)]);
});
$("search-clear").addEventListener("click", () => { clearSearch(); $("search-field").focus(); });
$("drawer-body").addEventListener("click", (e) => {
  const add = e.target.closest("[data-found-add]");
  if (add) addFound(add);
});
document.addEventListener("keydown", (e) => {
  if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
  if (e.target.closest?.("input, textarea, select, [contenteditable]") || document.querySelector("dialog[open], .drawer.open")) return;
  e.preventDefault();
  $("search-field").focus();
  $("search-field").select();
});
// The page says so itself whenever another tab is shown.
document.addEventListener("tabchange", syncSearch);

syncSearch();
