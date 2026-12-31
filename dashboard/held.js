/**
 * "What we have": one plain list of everything held now, whichever part of the app bought it.
 * Loaded before the page's own script, whose helpers ($, esc, usd, signedPct …) it uses once it runs.
 */
"use strict";

let held = null;

async function loadHeld() {
  const res = await fetch("/api/held", { cache: "no-store" });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? `Failed (${res.status})`);
  held = data;
}

const heldName = (l) => `<td class="coin"><b>${esc(l.symbol)}</b>${l.name ? `<span class="small muted block">${esc(l.name)}</span>` : ""}</td>`;

/** Coins are bought in far smaller parts than shares. */
const heldAmount = (l) => `${Number(l.shares.toFixed(l.kind === "coin" ? 6 : 2))} ${l.kind === "coin" ? esc(l.symbol) : l.shares === 1 ? "share" : "shares"}`;

function heldTable(lines) {
  const row = (l) => `<tr>${heldName(l)}${cell("Bought by", esc(l.account), "")}${cell("Bought on", cryptoDay(l.bought))}${cell("Paid", l.shares === null ? "–" : `${usd(l.shares * l.priceThen)}<span class="small muted block">${heldAmount(l)}</span>`)}${cell("Price then", usd(l.priceThen))}${cell("Price now", l.priceNow === null ? "–" : `${usd(l.priceNow)}<span class="small muted block">${cryptoDay(l.pricedOn)}</span>`)}${cell("Change", l.changePct === null ? "–" : signedPct(l.changePct))}</tr>`;
  return `<div class="table-wrap"><table class="stack"><thead><tr><th>What</th><th>Bought by</th><th class="num">Bought on</th><th class="num">Paid</th><th class="num">Price then</th><th class="num">Price now</th><th class="num">Change</th></tr></thead><tbody>${lines.map(row).join("")}</tbody></table></div>`;
}

function heldWaiting(lines) {
  const row = (l) => `<tr>${heldName(l)}${cell("Picked by", esc(l.account), "")}${cell("Picked on", cryptoDay(l.picked))}${cell("Buy at most at", l.upTo === null ? "any price" : usd(l.upTo))}</tr>`;
  return `<h2>Picked, not bought yet</h2><p class="small muted" style="margin-top:-6px">Bought at the next opening, unless the price is too high by then. <b>Update prices</b> at the top checks the Momentum and Corrections ones; the others are checked at their next scan.</p>
    <div class="table-wrap"><table class="stack"><thead><tr><th>What</th><th>Picked by</th><th class="num">Picked on</th><th class="num">Buy at most at</th></tr></thead><tbody>${lines.map(row).join("")}</tbody></table></div>`;
}

function renderHeld() {
  const el = $("held-view"), pill = $("market");
  if (!held) { el.innerHTML = `<p class="muted">Loading…</p>`; return; }
  pill.className = "pill neutral";
  pill.textContent = `${held.mine.length} real, ${held.paper.length} pretend`;
  $("asof").textContent = "";
  const mt5 = held.mt5 ? `<p class="small muted">What is in your MetaTrader 5 account is on the Momentum tab.</p>` : "";
  el.innerHTML = `<h2>Real money</h2>${held.mine.length ? heldTable(held.mine) : `<div class="panel small muted">Nothing recorded. When you buy something at your broker, press <b>I bought it</b> on its card.</div>`}${mt5}
    <h2>Pretend money</h2><p class="small muted" style="margin-top:-6px">Bought by the app to test itself, not something you own. The change is of the price alone, before fees.</p>
    ${held.paper.length ? heldTable(held.paper) : `<div class="panel small muted">Nothing held now.</div>`}
    ${held.waiting.length ? heldWaiting(held.waiting) : ""}`;
}
