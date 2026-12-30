# How to install the AI Stock Advisor

The AI Stock Advisor is a dashboard that runs on your own computer. Every day it
screens US stocks and shows which ones pass its rules (Buy), which are worth
watching, and why. It does not place trades and it is not investment advice.

This guide sets it up on a new Windows PC or Mac. It takes about 15 minutes.

---

## 1. What you need

- A **Windows 10/11 PC** or a **Mac**.
- **Node.js 24 or newer** (free; section 3).
- **This folder**, `StocksTrading`, with everything in it.
- Optional: a **Jev key** from typesafe.ai (reads each stock's news; well under
  a cent a day) and **Claude Code** from claude.com/claude-code, **Codex**
  from developers.openai.com/codex, or both (news checks and the weekly summary; they
  count towards your own Claude or ChatGPT plan's limits and no API key is used). You log in from the dashboard, section 5.
- Optional, **Windows only**: **MetaTrader 5** and **Python 3.12**, to show your
  MT5 account live (section 6).

---

## 2. Get the folder

First stop the dashboard on the old computer (section 7): a copy made while it
runs says it is still running there, and the new computer would wait 10 minutes.
Then copy the whole `StocksTrading` folder to the new one, or open it there from
Google Drive, OneDrive or Dropbox.

Copy the folder itself, not just the files you can see. Two things inside it
carry your setup over:

- `.env`: your API keys.
- `data`: your paper record, scans and positions.

On a Mac, names that start with a dot (like `.env`) are hidden in Finder. Press
**Cmd + Shift + .** to show them.

Starting fresh, without an `.env` file, is fine too: you add the keys later in
the dashboard.

---

## 3. Install Node.js

1. Go to **nodejs.org** and download the **LTS** installer (version 24 or newer).
   Windows: the `.msi` file. Mac: the `.pkg` file.
2. Run it and keep the default choices.
3. Check it worked: open **PowerShell** (Windows) or **Terminal** (Mac), type
   `node -v` and press Enter. It should show `v24` or a higher number.

Nothing else needs installing: the app brings its own libraries.

---

## 4. Start the dashboard

**Windows**

1. Double-click **`start-dashboard.bat`**.
2. If Windows warns about the file ("Windows protected your PC", or "the
   publisher could not be verified"), click **More info**, then **Run anyway**
   (or **Run**). It only asks about files it thinks came from the internet.
3. After a few seconds your browser opens the dashboard. The small window
   closes by itself; the dashboard keeps running in the background.

**Mac**

1. The first time only: open **Terminal** (Applications → Utilities). Type `cd `
   with a space after it, drag the `StocksTrading` folder into the Terminal
   window, and press Enter. Then type this and press Enter:

   ```
   chmod +x *.command
   ```

   This lets the start and stop files run; copying or syncing the folder
   removes that permission.
2. Double-click **`start-dashboard.command`**. If macOS asks whether Terminal
   may access the folder, click **Allow**.
3. If macOS refuses to open it ("Apple could not verify…" or "unidentified
   developer"): close the message, open **System Settings → Privacy &
   Security**, scroll down, click **Open Anyway** and confirm. Do the same for
   `stop-dashboard.command` the first time you use it.

If the browser does not open by itself, go to **http://127.0.0.1:8787**.

---

## 5. First-time setup (in the dashboard)

Click **Settings** at the top of the page.

1. **Your money for …**: for each Stocks tab you use, enter the account size and how much
   of it you are willing to lose on one trade. Press **Save settings** at the bottom.
   Everything else has standard values, under **Advanced, for your trader**.
2. **Advanced → API keys** (at its end): paste your Jev key, press **Save key**, then
   **Test**. The key is stored only in the `.env` file on this computer and is
   never shown in full again.
3. Close Settings. Press **Log in to Claude** or **Log in to Codex** at the top and sign in on the page that
   opens in your browser. The dot turns green by itself. If it is green already, there
   is nothing to do. One is enough. With both, both check a stock and you see the two
   answers side by side. The same buttons say how carefully each one checks.
4. Press **Run scan**.

Scans use completed trading days. Run them after **16:15 New York time** (23:15
in Bulgaria), when the US market has closed.

---

## 6. Optional: connect MetaTrader 5 (Windows only)

The dashboard can show your MT5 account live: positions, profit, alerts, and
account size. It only **reads** the account; it cannot place, change or close
trades.

1. Install MetaTrader 5 from your broker and log in. The investor (read-only)
   password is enough, if you prefer to use it.
2. Install **Python 3.12**: on **python.org/downloads/release/python-31210**,
   download **Windows installer (64-bit)**. In the installer, tick **"Add
   python.exe to PATH"**, then click **Install Now**. Use 3.12 even if a newer
   Python is offered: MetaQuotes' package does not always support the newest.
3. Open **PowerShell** and run:

   ```
   py -m pip install MetaTrader5
   ```

   It should say "Successfully installed MetaTrader5".
4. In the dashboard: **Settings → Advanced → MetaTrader 5 → Use my MT5 account**, then
   **Save settings**.
5. Press **Run scan**.

While MT5 is on:

- **My positions** comes live from MT5.
- Suggested sizes use the MT5 account's money and free margin, with no more
  leverage than your broker allows for that share or than you set in Settings.
- Only shares your broker offers can be Buy.

Keep MetaTrader 5 open while the dashboard runs. To go back to your own
settings, switch the option off and run a scan. The page tells you when the
list was sized from the other source.

MetaTrader 5 cannot be connected on a Mac: MetaQuotes' package exists only for
Windows. On a Mac everything else works, and MT5 simply counts as off.

---

## 7. Everyday use

The dashboard has two tabs, each with its own lists, paper record and backtest:

- **Momentum**: growth stocks in a clean uptrend, bought on a breakout or a
  shallow pullback.
- **Corrections**: the same kind of stocks, bought earlier: while they correct
  8–30% below their recent high, on a deeply oversold day, and only when Jev
  finds no bad news behind the fall.

Each tab is its own account: its own size, **My positions**, risk and targets
(Settings → "Your money for" that tab). A purchase recorded on one tab never counts on the other.
MetaTrader 5, when on, is the Momentum account. Press **Run scan** on each tab
you use.

1. **Start**: `start-dashboard.bat` (Windows) or `start-dashboard.command` (Mac).
2. **Evening**: press **Run scan** and look at **Buy today** and **Watch**. Open
   a stock to see its plan and reasons. To check its news, press **Check the
   news** on a stock, or use **Check the news of** for several at once.
   Checks use some of your plan, so they only run when you ask.
3. **Trade** yourself, at your broker. With MT5 off (always, on a Mac), press
   **I bought it** on the stock's card so the dashboard counts it. With MT5 on,
   the position appears under **My positions** by itself.
4. **During the day**: **Update prices** refreshes the positions you recorded
   and brings the paper record up to date.
5. **Stop**: `stop-dashboard.bat` or `stop-dashboard.command`. If a scan or a
   news check is still running, it asks first.

---

## 8. Using it on more than one computer

The dashboard runs on **one computer at a time**. Your settings and data are
shared through the folder, and two dashboards at once would overwrite each
other's records.

- While it runs, it notes which computer is using it. Any other computer
  refuses to start and says where it is running.
- To switch: stop it on the first computer, wait a minute for the cloud sync,
  then start it on the other.
- If a computer crashed or lost power, the other one can start after 10 minutes.

---

## 9. If something goes wrong

| What you see | What to do |
|---|---|
| "Node.js was not found" | Install Node.js (section 3), then start again. |
| "The dashboard needs Node.js 24 or newer" | Install the newer version from nodejs.org. |
| "The dashboard is running on …" | Stop it on that computer, wait a minute, and start again. If that computer crashed, wait 10 minutes. |
| "Port 8787 cannot be used" | Another program has the dashboard's address. Add the line the message suggests, such as `PORT=8788`, to `.env` (see below) and start again. |
| "The dashboard did not start" with another reason | The lines under it say why. Full logs: `%LOCALAPPDATA%\stocks-advisor\` (Windows), `~/Library/Logs/stocks-advisor/` (Mac). |
| Mac: "permission denied", or nothing happens | Do the `chmod +x *.command` step in section 4. |
| "MetaTrader 5 is not connected": "cannot reach the MetaTrader 5 terminal" or "no account is logged in" | Start MetaTrader 5 and log in; the page reconnects by itself. Or switch MT5 off in Settings. |
| "MetaTrader 5 is not connected": "No module named 'MetaTrader5'" | Run `py -m pip install MetaTrader5` in PowerShell. The page reconnects within a minute. |
| "MetaTrader 5 is not connected": "cannot start Python" | Install Python 3.12 (section 6), then stop and start the dashboard. |
| pip says "No matching distribution found for MetaTrader5" | Your newest Python is too new for the package; see "Several Python versions" below. |
| The "Check the news" buttons are greyed out | Press **Log in to Claude** or **Log in to Codex** at the top of the page. If its program is missing, the button offers a link to get it; restart the dashboard after installing. |
| The page says "Jev is off" | Add a Jev key in Settings → Advanced → API keys. |
| The browser did not open | Go to the address the start window showed, normally http://127.0.0.1:8787. |

**Adding a line to `.env`.** Keys you save in the dashboard keep any lines you
add there.

- Windows: open **Notepad**, choose **File → Open**, go to the project folder,
  set the file type (bottom right) to **All files**, and open `.env`. Add the
  line at the end and save. No `.env` yet? Open `.env.example` the same way, add
  the line, and use **File → Save as** with file type **All files** and the name
  `.env`.
- Mac: in Terminal, go to the project folder (section 4), type
  `touch .env; open -e .env` and press Enter. Add the line and save.

**Several Python versions.** The dashboard and `py` both use the newest
Python. If the package will not install there, install Python 3.12 (section 6),
then run `py -3.12 -m pip install MetaTrader5`. Next, run
`py -3.12 -c "import sys; print(sys.executable)"` and add the line
`ADVISOR_PYTHON=` followed by the location it prints to `.env`. Then stop and
start the dashboard.

---

## 10. Keep it safe

- Your API keys are in `.env` inside this folder. If the folder is in a cloud
  drive, the keys are stored there too. Do not share the folder with anyone. If
  you ever do, replace the key at typesafe.ai.
- The dashboard only opens on the computer it runs on. Other devices on your
  network cannot reach it.
- It never places trades.
- Do not delete the `data` folder: `data/journal.json` is the paper record, the
  system's track record over time.

---

## 11. Uninstall

1. Stop the dashboard.
2. Delete the `StocksTrading` folder.
3. Delete the log folder: `%LOCALAPPDATA%\stocks-advisor` (Windows) or
   `~/Library/Logs/stocks-advisor` (Mac).
4. If you like, uninstall Node.js and Python like any other program.

---

For the technical details (how the scan works, the settings file, the API,
tests), see **PROJECT.md**.
