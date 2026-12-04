# Camel Up (2nd Edition) — Self-Hosted Multiplayer Web Server (v3)

Host a live multiplayer **Camel Up (2nd Edition)** room from your computer and share a single `https://....trycloudflare.com/?room=CODE` link that anyone can click in Chrome to join and play.

**Zero `npm install` required** — runs on built-in Node.js (v18+) with real-time WebSocket sync (plus automatic HTTP fallback polling).

## What's New in v3
- **3D Stacked Wooden Camel Meeples:** Custom SVG figurines with notched straddling legs, directional facing (clockwise vs. crazy `↺`), ground & inter-camel shadows, floating `▲ TOP` badge, `Stack ×N` pill, and hover stack-spread.
- **Physical Miniature Courtyard Dice:** The 5 rolled-dice tents display glossy 3D colored dice with authentic 1–3 dot pips (including Grey with Black/White pips).
- **Single-Color Dice Roll + Sequential Slow Camel Movement:** Board stays frozen while the single-color big die rolls and lands; after the die fades out, the moving camel stack lifts off, hops space-by-space (~580ms/hop) with `STEP 1/2` badges, bounces on Cheering/Booing spectator tiles, and settles cleanly.
- **Smooth Turn Transitions & Gold Coin Icons:** 0.5-second paced turn transitions with a big non-blocking `[PLAYER]'S TURN` banner, plus custom embossed gold coin (`+1 EP`) icons for Pyramid Tickets.
- **Verified 2nd Edition Rules & Smart AI Bots:** Startup stacking invariant self-test, 6-die pyramid, counterclockwise crazy camels with exact grey-die rules, movable spectator tiles, 6+ player partnerships, and Easy / Medium / Hard (300-run Monte Carlo EV) bots.

---

## Quick Start (2 Steps)

### 1. Install prerequisites (one-time)
- **Node.js 18+**: https://nodejs.org/
- **Cloudflare Tunnel (`cloudflared`)**:
  - **macOS (Homebrew):** `brew install cloudflared`
  - **Windows (Winget):** `winget install Cloudflare.cloudflared`
  - **Debian / Ubuntu:**
    ```bash
    curl -L https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64.deb -o cloudflared.deb
    sudo dpkg -i cloudflared.deb
    ```

### 2. Run the server + tunnel

**Option A — One-command launcher:**
- **macOS / Linux:** `./start-mac-linux.sh`
- **Windows:** Double-click `start-windows.bat`

**Option B — Manual (two terminal tabs):**
- Terminal 1:
  ```bash
  node server.js
  ```
- Terminal 2:
  ```bash
  cloudflared tunnel --url http://localhost:3000
  ```

### 3. Share your link in Chrome
1. Open the `https://....trycloudflare.com` URL printed by `cloudflared` in Chrome.
2. Enter your name and click **Create New Room**.
3. Click **Copy Invite Link** and send the `https://....trycloudflare.com/?room=XXXXXX` link to your friends!

> Keep both the server and `cloudflared` running while you play. Closing them shuts down the tunnel.
