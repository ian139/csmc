# RowdyCraft Browser-Native WebGL Client (`web/`)

Browser-native WebGL client and Fabric 1.21.1 protocol bridge for CSMC, built with the **RowdyCraft** pixel-art design language across the lobby, loading screen, in-game HUD, loadout/skins menu, and scoreboard.

See [docs/web-client.md](../docs/web-client.md) for architecture details and scaling analysis.

## Run

```bash
npm install
npm start
```

Then open `http://localhost:3080`.

### Environment Variables
- `PORT` (default `3080`) — HTTP & WebSocket listen port
- `MC_SERVER_HOST` / `MC_SERVER_PORT` (default `127.0.0.1:25565`) — default Fabric 1.21.1 CSMC server for bridge mode
- `CSMC_CACHE` (default `~/.csmc/cache`) — optional local CS2 exported asset cache (served read-only at runtime; never committed)
- `MAX_PLAYERS` (default `500`) — maximum concurrent browser sessions

## Test

```bash
npm test
```
