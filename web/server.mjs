// RowdyCraft Browser-Native WebGL Client & Fabric 1.21.1 Protocol Bridge Server.
// Serves the browser client, Three.js ESM modules, optional local ~/.csmc/cache assets (never bundled in git),
// a built-in low-overhead multiplayer sandbox (surf + desert outpost PvP), and a live Fabric 1.21.1 bridge.

import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { FabricBridgeSession } from './bridge/mc-bridge.mjs';
import { buildOutpostPvpMap, buildSurfCourseMap, SandboxRoom } from './bridge/sandbox-world.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CSMC_CACHE = path.join(os.homedir(), '.csmc', 'cache');

function sanitizeName(raw) {
  const clean = String(raw || '').replace(/[^a-zA-Z0-9_]/g, '').slice(0, 16);
  return clean.length >= 2 ? clean : `Rowdy_${Math.floor(100 + Math.random() * 900)}`;
}

function scanLocalCache(cacheDir) {
  const result = { available: false, models: [], sounds: [], skins: [] };
  if (!cacheDir || !fs.existsSync(cacheDir)) return result;
  try {
    const modelsDir = path.join(cacheDir, 'models');
    if (fs.existsSync(modelsDir)) {
      for (const name of fs.readdirSync(modelsDir)) {
        const gltf = path.join(modelsDir, name, `${name}.gltf`);
        if (fs.existsSync(gltf)) result.models.push(name);
      }
    }
    const soundsDir = path.join(cacheDir, 'sounds');
    if (fs.existsSync(soundsDir)) {
      for (const name of fs.readdirSync(soundsDir)) {
        const fire = path.join(soundsDir, name, 'fire.ogg');
        if (fs.existsSync(fire)) result.sounds.push(name);
      }
    }
    const skinsDir = path.join(cacheDir, 'skins');
    if (fs.existsSync(skinsDir)) {
      for (const name of fs.readdirSync(skinsDir)) {
        if (fs.statSync(path.join(skinsDir, name)).isDirectory()) result.skins.push(name);
      }
    }
    result.available = result.models.length > 0 || result.sounds.length > 0;
  } catch {
    // Ignore unreadable cache dirs
  }
  return result;
}

function probeTcp(host, port, timeoutMs = 400) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host, port });
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(timeoutMs, () => finish(false));
    sock.on('connect', () => finish(true));
    sock.on('error', () => finish(false));
  });
}

export function createWebServer(options = {}) {
  const port = Number(options.port ?? process.env.PORT ?? 3080);
  const host = options.host ?? process.env.HOST ?? '0.0.0.0';
  const mcHost = options.mcHost ?? process.env.MC_SERVER_HOST ?? '127.0.0.1';
  const mcPort = Number(options.mcPort ?? process.env.MC_SERVER_PORT ?? 25565);
  const maxPlayers = Math.max(1, Number(options.maxPlayers ?? process.env.MAX_PLAYERS ?? 500));
  const cacheDir = options.cacheDir ?? process.env.CSMC_CACHE ?? DEFAULT_CSMC_CACHE;

  const cacheInfo = scanLocalCache(cacheDir);
  const rooms = new Map([
    ['surf_rowdy', new SandboxRoom(buildSurfCourseMap())],
    ['outpost_pvp', new SandboxRoom(buildOutpostPvpMap())],
  ]);
  for (const r of rooms.values()) r.start();

  const fabricSessions = new Set();

  function activePlayersCount() {
    let n = fabricSessions.size;
    for (const r of rooms.values()) n += r.players.size;
    return n;
  }

  function listPlayers() {
    const names = [];
    for (const r of rooms.values()) {
      for (const p of r.players.values()) names.push(p.username);
    }
    for (const s of fabricSessions) names.push(s.username);
    return names;
  }

  const app = express();
  app.use(express.static(path.join(__dirname, 'public')));
  // Serve Three.js ESM & addons directly from node_modules (zero build step)
  app.use('/vendor/three', express.static(path.join(__dirname, 'node_modules', 'three')));

  // Serve locally exported ~/.csmc/cache read-only at runtime (never committed/bundled in repo)
  if (fs.existsSync(cacheDir)) {
    app.use(
      '/cache',
      express.static(cacheDir, {
        dotfiles: 'deny',
        index: false,
        maxAge: '1h',
      }),
    );
  }

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      mode: 'browser-native-webgl',
      activePlayers: activePlayersCount(),
      maxPlayers,
      cacheAvailable: cacheInfo.available,
    });
  });

  app.get('/api/assets', (_req, res) => {
    res.json({
      cacheAvailable: cacheInfo.available,
      models: cacheInfo.models,
      sounds: cacheInfo.sounds,
      skins: cacheInfo.skins,
    });
  });

  app.get('/api/info', async (_req, res) => {
    const fabricReachable = await probeTcp(mcHost, mcPort, 300);
    res.json({
      name: 'RowdyCraft WebGL',
      mode: 'browser-native-webgl',
      mcVersion: '1.21.1',
      activeSessions: activePlayersCount(),
      maxSessions: maxPlayers,
      players: listPlayers(),
      fabricServer: `${mcHost}:${mcPort}`,
      fabricReachable,
      cacheAvailable: cacheInfo.available,
      cachedModelCount: cacheInfo.models.length,
      maps: [
        { id: 'surf_rowdy', name: '5-Stage Surf Course', mode: 'surf', players: rooms.get('surf_rowdy').players.size },
        { id: 'outpost_pvp', name: 'Desert Outpost PvP', mode: 'competitive', players: rooms.get('outpost_pvp').players.size },
      ],
    });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws', perMessageDeflate: false });

  wss.on('connection', (ws) => {
    let activeRoom = null;
    let sandboxPlayer = null;
    let fabricSession = null;

    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }

      if (msg.type === 'ping') {
        if (sandboxPlayer && typeof msg.rtt === 'number') sandboxPlayer.pingMs = msg.rtt;
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'pong', t: msg.t }));
        return;
      }

      if (msg.type === 'join' && !sandboxPlayer && !fabricSession) {
        if (activePlayersCount() >= maxPlayers) {
          ws.send(JSON.stringify({ type: 'error', message: `Server full (${activePlayersCount()}/${maxPlayers} players).` }));
          ws.close();
          return;
        }
        const username = sanitizeName(msg.username);

        if (msg.mode === 'fabric') {
          let targetHost = mcHost;
          let targetPort = mcPort;
          if (typeof msg.serverAddr === 'string' && msg.serverAddr.trim()) {
            const parts = msg.serverAddr.trim().split(':');
            targetHost = parts[0] || mcHost;
            targetPort = parts[1] ? Number(parts[1]) || mcPort : mcPort;
          }
          fabricSession = new FabricBridgeSession({
            ws,
            username,
            host: targetHost,
            port: targetPort,
            onClose: () => {
              if (fabricSession) {
                fabricSessions.delete(fabricSession);
                fabricSession = null;
              }
            },
          });
          fabricSessions.add(fabricSession);
          fabricSession.start();
          return;
        }

        // Built-in multiplayer sandbox (surf_rowdy or outpost_pvp)
        const mapId = rooms.has(msg.mapId) ? msg.mapId : 'surf_rowdy';
        activeRoom = rooms.get(mapId);
        sandboxPlayer = activeRoom.addPlayer(ws, username, msg.skin || 'default');
        return;
      }

      if (sandboxPlayer && activeRoom) {
        if (msg.type === 'switch_map' && rooms.has(msg.mapId) && rooms.get(msg.mapId) !== activeRoom) {
          const uname = sandboxPlayer.username;
          const skin = sandboxPlayer.skin;
          activeRoom.removePlayer(sandboxPlayer.id);
          activeRoom = rooms.get(msg.mapId);
          sandboxPlayer = activeRoom.addPlayer(ws, uname, skin);
          return;
        }
        activeRoom.handleMessage(sandboxPlayer, msg);
      } else if (fabricSession) {
        fabricSession.handleClientMessage(msg);
      }
    });

    ws.on('close', () => {
      if (sandboxPlayer && activeRoom) {
        activeRoom.removePlayer(sandboxPlayer.id);
        sandboxPlayer = null;
        activeRoom = null;
      }
      if (fabricSession) {
        fabricSession.close();
        fabricSessions.delete(fabricSession);
        fabricSession = null;
      }
    });
  });

  function close() {
    for (const r of rooms.values()) r.stop();
    for (const s of Array.from(fabricSessions)) s.close();
    wss.close();
    return new Promise((resolve) => server.close(resolve));
  }

  return { app, server, wss, rooms, close, port, host };
}

// Direct CLI entrypoint
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const srv = createWebServer();
  srv.server.listen(srv.port, srv.host, () => {
    console.log(`[rowdycraft-web] Browser-native WebGL client on http://${srv.host}:${srv.port}`);
  });
  const onStop = () => srv.close().then(() => process.exit(0));
  process.on('SIGINT', onStop);
  process.on('SIGTERM', onStop);
}
