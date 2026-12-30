# AI Stock Advisor

A dashboard that runs on your own computer. It looks for US stocks worth buying and follows
ten crypto strategies.

It only shows ideas and signals. **It never places orders, and it is not investment advice.**

На български: [README-BG.md](README-BG.md)

## What you get

- **Stocks**, in four tabs: long-term themes (Trends), small companies that could grow a lot
  (Gold mines), stocks in a clean uptrend (Momentum) and good stocks after a fall (Corrections).
- **Crypto**: five strategies for Bitcoin and five for altcoins, a daily coin scanner, live
  prices and news.
- **News checks**: press a button, and Claude, Codex or both read a stock's news and answer
  with sources.
- **Paper records**: ideas are followed with pretend money, so you can see whether they work.

## Quick setup

It takes about 5 minutes on Windows or a Mac.

1. **Install Node.js 24 or newer** from [nodejs.org](https://nodejs.org). Nothing else has to
   be installed.
2. **Get the project.** On GitHub press **Code → Download ZIP** and unzip it to a normal folder.
3. **Start it.**
   - Windows: double-click `start-dashboard.bat`.
   - Mac: double-click `start-dashboard.command`.
4. **Your browser opens the dashboard.** If it does not, go to <http://127.0.0.1:8787>.
5. **Press Settings** and enter your account size and how much of it you are willing to lose on
   one trade. Then press **Save settings**.
6. **Press Run scan** on the tab you want to use.

To stop it, double-click `stop-dashboard.bat` (Windows) or `stop-dashboard.command` (Mac).

If your computer refuses to open a file, see [INSTALL.md](INSTALL.md), section 4.

## Optional extras

| What | Why | How |
|---|---|---|
| [Claude Code](https://claude.com/claude-code) or [Codex](https://developers.openai.com/codex) | News checks on stocks, on your own Claude or ChatGPT plan | Install one or both, then press **Log in to Claude** or **Log in to Codex** at the top |
| Jev key from [typesafe.ai](https://typesafe.ai) | Reads the headlines during a stock scan, for under a cent a day. Without it, the Corrections tab never says Buy | **Settings → Advanced → API keys** |
| MetaTrader 5 (Windows only) | Shows your real account, read-only | [INSTALL.md](INSTALL.md), section 6 |

## Every day

- **Stocks:** run a scan after the US market closes (23:15 in Bulgaria).
- **Crypto:** the scan runs by itself after 00:00 UTC while the dashboard is running.
- **You decide and place every order yourself.** For a stock, press **I bought it** afterwards,
  so the dashboard follows it for you.

## Your data stays on your computer

Your keys (`.env`), your positions and records (`data/`) and your settings (`config.json`) are
never part of this repository. Do not share your `.env`, and make your own copy of `data/`.

## More

- [INSTALL.md](INSTALL.md): the full guide, with help when something does not work
- [PROJECT.md](PROJECT.md): how everything works, with all rules and formulas
- [CHANGELOG.md](CHANGELOG.md): what changed and why
