"""Read-only bridge from a running MetaTrader 5 terminal to the advisor.

It prints JSON for the Node server and only ever reads. It calls no trading
function (no order_send, no order_check), so it cannot open, change or close a
position. It attaches to the terminal the owner has running and logged in; it
never asks for, receives or stores a password.

Nothing here is specific to one broker or account: the currency, symbol names,
volume steps and financing rates all come from whatever account is logged in.

Usage:
  py scripts/mt5_bridge.py --once        one snapshot of the account, then exit
  py scripts/mt5_bridge.py --watch 5     a snapshot every 5 seconds, one JSON line each
  py scripts/mt5_bridge.py --symbols     the broker's shares with their ISINs
"""

import argparse
import json
import sys
import time

import MetaTrader5 as mt5

ACCOUNT_MODES = {0: "demo", 1: "contest", 2: "real"}
ORDER_TYPES = {0: "buy", 1: "sell", 2: "buy limit", 3: "sell limit", 4: "buy stop", 5: "sell stop", 6: "buy stop limit", 7: "sell stop limit"}
# SYMBOL_TRADE_MODE_LONGONLY and SYMBOL_TRADE_MODE_FULL: a long position can be opened.
LONG_TRADE_MODES = (1, 4)
# SYMBOL_SWAP_MODE_INTEREST_CURRENT and _OPEN: swap_long is a yearly interest rate in percent.
INTEREST_SWAP_MODES = (5, 6)
SHARE_PATH_WORDS = ("stock", "share", "equit")


def now_ms():
    return int(time.time() * 1000)


def emit(payload):
    try:
        print(json.dumps(payload, separators=(",", ":")), flush=True)
    except (BrokenPipeError, OSError):
        # The server went away; nobody is listening any more.
        sys.exit(0)


def failure(message):
    return {"ok": False, "time": now_ms(), "error": message}


def connect():
    """Attaches to the running terminal. Returns an error message, or None when connected."""
    if mt5.initialize():
        return None
    return f"cannot reach the MetaTrader 5 terminal: {mt5.last_error()}"


def live_tick(name):
    tick = mt5.symbol_info_tick(name)
    if tick is None or tick.bid <= 0 or tick.ask <= 0:
        # Quotes only stream for symbols in Market Watch; this adds it there.
        mt5.symbol_select(name, True)
        tick = mt5.symbol_info_tick(name)
    return tick if tick is not None and tick.bid > 0 and tick.ask > 0 else None


def usd_per_unit(currency):
    """US dollars per unit of the account currency, from the broker's own quote."""
    if currency == "USD":
        return 1.0, None
    for base, quote, invert in ((currency, "USD", False), ("USD", currency, True)):
        # Brokers add suffixes (EURUSD+, EURUSD.a); the shortest name is the plain one.
        for info in sorted(mt5.symbols_get(f"{base}{quote}*") or (), key=lambda s: len(s.name)):
            tick = live_tick(info.name)
            if tick is not None:
                mid = (tick.bid + tick.ask) / 2
                return (1 / mid if invert else mid), info.name
    return None, None


def position_view(p):
    info = mt5.symbol_info(p.symbol)
    buy = p.type == mt5.POSITION_TYPE_BUY
    side = mt5.ORDER_TYPE_BUY if buy else mt5.ORDER_TYPE_SELL
    risk_now = risk_at_entry = None
    if p.sl > 0:
        # Loss if the stop is hit, from today's price and from the entry price.
        from_now = mt5.order_calc_profit(side, p.symbol, p.volume, p.price_current, p.sl)
        from_entry = mt5.order_calc_profit(side, p.symbol, p.volume, p.price_open, p.sl)
        risk_now = None if from_now is None else max(0.0, -from_now)
        risk_at_entry = None if from_entry is None else max(0.0, -from_entry)
    # The profit from the price doubling equals the position's value, in account currency.
    value = mt5.order_calc_profit(mt5.ORDER_TYPE_BUY, p.symbol, p.volume, p.price_current, 2 * p.price_current)
    return {
        "ticket": p.ticket,
        "symbol": p.symbol,
        "isin": (info.isin.strip() or None) if info else None,
        "description": info.description.replace("\xa0", " ") if info else None,
        "path": info.path if info else None,
        "side": "buy" if buy else "sell",
        "volume": p.volume,
        "priceOpen": p.price_open,
        "priceCurrent": p.price_current,
        "sl": p.sl or None,
        "tp": p.tp or None,
        "swap": p.swap,
        "profit": p.profit,
        "openTime": p.time_msc,
        "magic": p.magic,
        "comment": p.comment,
        "riskToStop": risk_now,
        "riskAtEntry": risk_at_entry,
        "value": abs(value) if value is not None else None,
    }


def order_view(o):
    return {
        "ticket": o.ticket,
        "symbol": o.symbol,
        "type": ORDER_TYPES.get(o.type, str(o.type)),
        "volume": o.volume_current,
        "priceOpen": o.price_open,
        "sl": o.sl or None,
        "tp": o.tp or None,
        "setupTime": o.time_setup_msc,
    }


def snapshot():
    terminal = mt5.terminal_info()
    account = mt5.account_info()
    if terminal is None or account is None:
        return failure(f"no account is logged in to MetaTrader 5 ({mt5.last_error()})")
    rate, fx_symbol = usd_per_unit(account.currency)
    return {
        "ok": True,
        "time": now_ms(),
        "terminal": {"connected": terminal.connected, "algoTrading": terminal.trade_allowed},
        "account": {
            "login": account.login,
            "server": account.server,
            "company": account.company,
            "mode": ACCOUNT_MODES.get(account.trade_mode, "unknown"),
            "currency": account.currency,
            "balance": account.balance,
            "equity": account.equity,
            "margin": account.margin,
            "freeMargin": account.margin_free,
            "marginLevel": account.margin_level or None,
            "leverage": account.leverage,
            "tradeAllowed": account.trade_allowed,
        },
        "usdPerUnit": rate,
        "fxSymbol": fx_symbol,
        "positions": [position_view(p) for p in mt5.positions_get() or ()],
        "orders": [order_view(o) for o in mt5.orders_get() or ()],
    }


def margin_pct(s):
    """Margin the broker requires on a long position, in percent of its value; None when MT5 cannot say."""
    price = s.ask or s.bid or s.last or 100.0
    margin = mt5.order_calc_margin(mt5.ORDER_TYPE_BUY, s.name, s.volume_min, price)
    # The profit from the price doubling equals the position's value, in account currency.
    value = mt5.order_calc_profit(mt5.ORDER_TYPE_BUY, s.name, s.volume_min, price, 2 * price)
    return margin / value * 100 if margin and value else None


def symbols():
    account = mt5.account_info()
    if account is None:
        return failure(f"no account is logged in to MetaTrader 5 ({mt5.last_error()})")
    shares = []
    for s in mt5.symbols_get() or ():
        isin = (s.isin or "").strip()
        if s.trade_mode not in LONG_TRADE_MODES:
            continue
        if not isin and not any(word in s.path.lower() for word in SHARE_PATH_WORDS):
            continue
        shares.append({
            "name": s.name,
            "isin": isin or None,
            "description": s.description.replace("\xa0", " "),
            "path": s.path,
            "currency": s.currency_profit,
            "contractSize": s.trade_contract_size,
            "volumeMin": s.volume_min,
            "volumeStep": s.volume_step,
            # A negative swap is a charge, so the cost is its opposite.
            "financingPctPerYear": -s.swap_long if s.swap_mode in INTEREST_SWAP_MODES else None,
            "marginPct": margin_pct(s),
        })
    return {"ok": True, "time": now_ms(), "server": account.server, "company": account.company, "symbols": shares}


def watch(interval):
    connected = False
    while True:
        if not connected:
            error = connect()
            connected = error is None
        payload = snapshot() if connected else failure(error)
        emit(payload)
        if connected and not payload["ok"]:
            mt5.shutdown()
            connected = False
        time.sleep(interval)


def main():
    parser = argparse.ArgumentParser(description="Read-only MetaTrader 5 bridge for the AI Stock Advisor.")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--once", action="store_true", help="print one snapshot and exit")
    mode.add_argument("--watch", type=float, metavar="SECONDS", help="print a snapshot every SECONDS")
    mode.add_argument("--symbols", action="store_true", help="print the broker's shares and exit")
    args = parser.parse_args()

    if args.watch is not None:
        watch(max(1.0, args.watch))
        return
    error = connect()
    if error is not None:
        emit(failure(error))
        return
    try:
        emit(symbols() if args.symbols else snapshot())
    finally:
        mt5.shutdown()


if __name__ == "__main__":
    main()
