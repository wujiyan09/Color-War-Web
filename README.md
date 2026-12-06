# Color War (Web)

The browser version of **Color War**, a chain-reaction board strategy game. Companion to the iOS app [Color-War-AI](https://github.com/wujiyan09/Color-War-AI), sharing its online protocol and game server [colorwar-server](https://github.com/wujiyan09/colorwar-server).

## Features

- Local duel and party modes, plus online rooms via the shared WebSocket server
- Several bot opponents (Bot 1/2, a beginner duel bot, a ported Drive duel engine, a paranoid search bot)
- Position analyzer running in a Web Worker
- Accounts and a leaderboard

## Tech

Plain HTML + JavaScript, no build step. Logic is covered by Node test files (`*.test.js`), for example bot parity with iOS, online sync, analyzer rules and leaderboard periods.

```bash
node --test
```

## Running

Open `index.html`, or serve the folder with `python3 -m http.server 8000`.
