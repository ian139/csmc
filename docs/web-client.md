# Browser-Native WebGL / WebGPU Client (Issue #4)

This document captures the technical exploration and **Milestone 0** implementation (`web/`) of a browser-native WebGL/WebGPU client for CSMC, styled in the **RowdyCraft** pixel-art design language introduced in PR #1.

## Why Browser-Native Rendering?

Cloud streaming native Fabric 1.21.1 clients (`stream/`) delivers 100% mod parity immediately, but binds every concurrent player to server-side GPU rendering, video encoding, and 4–6 Mbps downstream video bandwidth (~$0.03–$0.05/player-hour). Moving rendering to the player's own GPU changes the scaling curve by two orders of magnitude:

| Dimension | Cloud GPU Streaming (`stream/`) | Browser-Native WebGL/WebGPU (`web/`) |
|---|---|---|
| Per-player server CPU/RAM | ~1.5 GB JVM + OpenGL + H.264 encode | ~2–5 MB Node/protocol state |
| Per-player bandwidth | ~4.8 Mbps H.264 + 1.5 Mbps PCM | ~15–40 KB/s (20 Hz state + sparse chunks) |
| Single-host capacity | 5–15 players / workstation | 500–2,000+ players / Node + Fabric shard |
| Input latency | Network RTT + encode + decode (~35–90 ms) | Local 60–144 Hz prediction + client pointer lock |

CSMC is particularly well-suited for this architecture because gameplay (`ballistics`, `movement`, `surf`, `equipment`) is already server-authoritative in `mod/src/main/java/dev/csmc/`, maps are bounded arenas/surf courses, and exported CS2 weapons are standard GLTF 2.0 assets.

---

## Architecture & Exploration Findings

### 1. Protocol Bridge (`web/bridge/mc-bridge.mjs` & `web/bridge/csmc-protocol.mjs`)
- **Transport:** WebSocket (`/ws`) today for universal browser compatibility over HTTP/HTTPS; upgrade path to **WebTransport** (HTTP/3 unreliable datagrams) for 20–64 Hz position snapshots with zero head-of-line blocking once browser deployment runs behind QUIC/TLS.
- **Fabric 1.21.1 Gateway:** Uses `minecraft-protocol` (protocol 767) + `prismarine-chunk` to join a live CSMC Fabric 1.21.1 server as an authentic player alongside native desktop Fabric clients.
  - Sends `minecraft:register` listing all CSMC channels so Fabric's `ServerPlayNetworking` negotiates and sends `csmc:*` payloads.
  - Implements byte-accurate `RegistryFriendlyByteBuf` codecs in `web/bridge/csmc-protocol.mjs` for `csmc:gun_action`, `csmc:knife_action`, `csmc:ammo_hud`, `csmc:gun_sound`, `csmc:gun_recoil`, `csmc:gun_inspect`, `csmc:scope_state`, `csmc:knife_event`, and `csmc:movement_state`.
  - Extracts `csmc:surf_ramp` block-entity NBT (`planes: [{nx, ny, nz, d}]`) and surface-culled chunk blocks to stream only visible geometry to the browser.
- **Built-in Authoritative Multiplayer Sandbox (`web/bridge/sandbox-world.mjs`):** Allows immediate multi-browser play with zero Java setup, hosting:
  1. `surf_rowdy`: 5-stage surf course faithful to `tools/csmc_surf.py` (`WARM-UP`, `LEAN-TO`, `THE RIDGE`, `THE VALLEY`, `SKY WALL`) with checkpoints, catch planes, 20 Hz timer, and personal bests.
  2. `outpost_pvp`: RowdyCraft Desert Outpost PvP/Aim arena combining PR #1's desert outpost aesthetic with `am_grass2`-style tactical cover, two surf flank ramps, and hitscan shooting + range bots.

### 2. Voxel & Analytic Surf Renderer (`web/public/js/voxel-renderer.js`)
- **Engine:** Three.js ESM (`0.187.x`) over WebGL2 with runtime `navigator.gpu` WebGPU capability detection. Zero build step via native browser `<script type="importmap">`.
- **Rendering strategy:**
  - Procedural 16×16 pixel-art `NearestFilter` textures generated in code (zero external image assets), harmonized with RowdyCraft's desert-outpost-at-dusk palette (`#3b2f5c` → `#fdd07a` sky, sandstone battlements, diagonal-braced timber crates, glowing amber lanterns).
  - Exact polygonal extruded wedges & double-sided ridges for surf ramps (matching `SurfRampModel`), plus per-material `InstancedMesh` chunk rendering for streamed Fabric 1.21.1 chunks.
  - Blocky third-person player avatars with interpolated movement, weapon silhouettes, pixel nameplates, bullet tracers, and impact sparks.

### 3. CSMC Assets & Legal Model (`web/server.mjs`, `web/public/js/viewmodel.js`, `web/public/js/audio.js`)
- Strictly preserves CSMC's legal model: **no Valve-exported models, textures, or sounds are committed or bundled**.
- At runtime, `web/server.mjs` detects the player's local `~/.csmc/cache` (override via `CSMC_CACHE`) and serves it read-only at `/cache/*`.
- Players with a local CS2 cache can toggle **CS2 GLTF** viewmodels (`GLTFLoader`) and hear real `.ogg` weapon audio; when absent, the client falls back seamlessly to procedural blocky **RowdyCraft Voxel** viewmodels (with switchable skins: Rowdy Timber, Outpost Sand, Redline, Asiimov, Dragon Lore, Fade, Case Hardened) and synthesized WebAudio effects.

### 4. Client-Side CS Movement Physics & RowdyCraft Design Language
- **`web/public/js/cs-movement.js`:** Direct ES module port of `CsGameMovement.java` and `CsMovementParams.java` (`SURF` 85t, `BHOP` 128t, `COMPETITIVE` 64t) with Minkowski-expanded convex brush hull tracing (`traceHull`) over both AABBs and exact sloped surf ramp planes.
- **RowdyCraft Design System (`web/public/style.css`, `lobby.js`, `js/hud.js`):**
  - Carries PR #1's visual identity consistently across every screen: self-hosted `Jersey 10` pixel font (SIL OFL), `border-radius: 0`, block-letter `ROWDYCRAFT` logo, tilted `"rowdy crew"` splash with tooltip, scrolling desert-outpost dusk background, crate-plank tiled loading/modal backdrops, and chunky bevelled timber (`#7b4b2a`), grass (`#4f8f2d`), and crimson (`#98382b`) controls.
  - Extends the exact same visual language to the in-game topbar, health/kevlar bars, surf speedometer & timer, 5-slot bevelled weapon hotbar, ammo readout, killfeed, dynamic crosshair, AWP scope overlay, ESC Loadout/Skins/Settings modal, and TAB scoreboard.

---

## Quick Start (Milestone 0)

```bash
cd web
npm install
npm start
```

Open `http://localhost:3080` in a modern browser.

- **Instant Multiplayer Surf / PvP:** Choose **Surf Course** or **Outpost PvP** and click **Play**. Open multiple browser tabs to test live multiplayer together.
- **Connect to a Live CSMC Fabric 1.21.1 Server:** Start your Fabric 1.21.1 CSMC server (`online-mode=false`, `allow-flight=true` for surf), select **Fabric 1.21.1** in the RowdyCraft lobby, enter `host:port` (default `127.0.0.1:25565`), and click **Play**.

### Running Automated Tests

```bash
cd web
npm test
```

---

## Next Milestones (Post-Spike Roadmap)
1. **Greedy Chunk Mesher + Web Worker:** Move chunk surface extraction and greedy quad meshing into a dedicated Web Worker with baked Minecraft block/sky light levels.
2. **WebTransport Unreliable Datagrams:** Add an HTTP/3 WebTransport server option alongside WebSocket for high-player-count arena shards.
3. **Full Skin UV Compositing & Gloves:** Map `~/.csmc/cache/skins/*` wear/paint-kit textures and CS2 gloved arms onto loaded GLTF viewmodels in Three.js.
4. **WebGPU Backend Switch:** Swap `THREE.WebGLRenderer` to `THREE.WebGPURenderer` when `navigator.gpu` is available for lower draw-call overhead on large Fabric worlds.
