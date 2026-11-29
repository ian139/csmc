import express from 'express';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 3000);
const HTTPS_PORT = Number(process.env.HTTPS_PORT ?? 3443);
const TLS_CERT = process.env.TLS_CERT || path.join(os.homedir(), 'csmc-server', 'certs', 'studio.crt');
const TLS_KEY = process.env.TLS_KEY || path.join(os.homedir(), 'csmc-server', 'certs', 'studio.key');
const HTTPS_HOST = process.env.HTTPS_HOST || 'ians-mac-studio.tail0047af.ts.net';
const HOST = process.env.HOST ?? '0.0.0.0';
const MAX_SESSIONS = Math.max(1, Number(process.env.MAX_SESSIONS ?? 5));
const WARM_POOL_TARGET = Math.max(0, Math.min(MAX_SESSIONS, Number(process.env.WARM_POOL_SIZE ?? 5)));
const MAX_WORKER_REUSES = 15;
const MC_SERVER_ADDR = process.env.MC_SERVER_ADDR ?? '127.0.0.1:25565';
const RUNTIME_DIR = process.env.CLIENT_RUNTIME_DIR || path.join(os.homedir(), 'csmc-server', 'client-runtime');
const JAVA_BIN =
  process.env.JAVA_BIN ||
  (fs.existsSync(path.join(os.homedir(), 'csmc-server', 'jdk', 'Contents', 'Home', 'bin', 'java'))
    ? path.join(os.homedir(), 'csmc-server', 'jdk', 'Contents', 'Home', 'bin', 'java')
    : 'java');
const CSMC_CACHE = process.env.CSMC_CACHE || path.join(os.homedir(), '.csmc', 'cache');
const ENCODER_BIN = process.env.ENCODER_BIN || path.join(__dirname, 'vt-h264-enc');
const STREAM_WIDTH = Number(process.env.STREAM_WIDTH ?? 1280);
const STREAM_HEIGHT = Number(process.env.STREAM_HEIGHT ?? 720);
const STREAM_FPS = Number(process.env.STREAM_FPS ?? 60);
const STREAM_BITRATE = Number(process.env.STREAM_BITRATE ?? 4_800_000);

const manifestPath = path.join(RUNTIME_DIR, 'runtime-manifest.json');
if (!fs.existsSync(manifestPath)) {
  console.error(`[csmc-stream] Missing ${manifestPath}. Run "npm run bootstrap" first.`);
  process.exit(1);
}
const runtimeManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

// Wire protocol constants (matches RemoteStreamBridge.java)
const PKT_VIDEO_H264 = 0x01;
const PKT_AUDIO_PCM = 0x02;
const PKT_CURSOR = 0x03;
const PKT_READY = 0x04;

const PKT_MOUSE_DELTA = 0x10;
const PKT_MOUSE_ABS = 0x11;
const PKT_MOUSE_BTN = 0x12;
const PKT_MOUSE_SCROLL = 0x13;
const PKT_KEY = 0x14;
const PKT_CHAR = 0x15;
const PKT_KEYFRAME = 0x16;
const PKT_RELEASE_ALL = 0x17;
const PKT_GRAB_MOUSE = 0x18;
const PKT_CONNECT = 0x19;
const PKT_DISCONNECT = 0x1a;
const PKT_SET_ACTIVE = 0x1b;

/** @type {Map<string, any>} */
const workers = new Map();
const usedPorts = new Set();
let shuttingDown = false;

function allocPort() {
  for (let p = 19100; p < 19250; p++) {
    if (!usedPorts.has(p)) {
      usedPorts.add(p);
      return p;
    }
  }
  return null;
}

function offlineUuid(username) {
  const hash = crypto.createHash('md5').update(`OfflinePlayer:${username}`).digest();
  hash[6] = (hash[6] & 0x0f) | 0x30;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const h = hash.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function sanitizeName(raw) {
  const clean = String(raw || '').replace(/[^a-zA-Z0-9_]/g, '').slice(0, 16);
  return clean.length >= 3 ? clean : `Player_${Math.floor(100 + Math.random() * 900)}`;
}

function uniqueUsername(raw) {
  const activeNames = new Set(
    Array.from(workers.values())
      .filter((w) => w.ws && w.username)
      .map((w) => w.username.toLowerCase()),
  );
  let name = sanitizeName(raw);
  if (activeNames.has(name.toLowerCase())) {
    name = `${name.slice(0, 12)}_${Math.floor(10 + Math.random() * 89)}`;
  }
  return name;
}

function activePlayerCount() {
  let n = 0;
  for (const w of workers.values()) {
    if (w.ws && !w.destroyed) n++;
  }
  return n;
}

function prepareRunDir(workerId) {
  const dir = path.join(os.tmpdir(), 'csmc-stream-workers', workerId);
  fs.mkdirSync(dir, { recursive: true });

  const modsLink = path.join(dir, 'mods');
  if (!fs.existsSync(modsLink)) {
    fs.symlinkSync(runtimeManifest.modsDir, modsLink);
  }

  // Native Minecraft 1.21.1 + Sodium tuned options (60fps crisp Fancy visuals, zero onboarding popups)
  const options = [
    'version:3955',
    'pauseOnLostFocus:false',
    'enableVsync:false',
    `maxFps:${STREAM_FPS}`,
    'renderDistance:10',
    'simulationDistance:8',
    'entityDistanceScaling:1.0',
    'guiScale:2',
    'graphicsMode:1',
    'ao:true',
    'mipmapLevels:4',
    'biomeBlendRadius:2',
    'renderClouds:"fast"',
    'particles:1',
    'fullscreen:false',
    `overrideWidth:${STREAM_WIDTH}`,
    `overrideHeight:${STREAM_HEIGHT}`,
    'soundCategory_master:0.85',
    'soundCategory_music:0.0',
    'tutorialStep:none',
    'skipMultiplayerWarning:true',
    'joinedFirstServer:true',
    'onboardAccessibility:false',
    'narrator:0',
    'rawMouseInput:false',
    'mouseSensitivity:0.5',
    'fov:0.0',
    'autoJump:false',
    'darkMojangStudiosBackground:true',
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'options.txt'), options + '\n');

  // Tuned Sodium 0.6.13 config for multi-client efficiency (2 builder threads per client = zero 80-thread contention)
  const cfgDir = path.join(dir, 'config');
  fs.mkdirSync(cfgDir, { recursive: true });
  const sodiumCfg = {
    quality: {
      weather_quality: 'FAST',
      leaves_quality: 'FANCY',
      enable_vignette: false,
    },
    advanced: {
      enable_memory_tracing: false,
      use_advanced_staging_buffers: true,
      cpu_render_ahead_limit: 0,
    },
    performance: {
      chunk_builder_threads: 2,
      always_defer_chunk_updates_v2: true,
      animate_only_visible_textures: true,
      use_entity_culling: true,
      use_fog_occlusion: true,
      use_block_face_culling: true,
      use_no_error_gl_context: true,
    },
    notifications: {
      has_cleared_donation_button: true,
      has_seen_donation_prompt: true,
    },
  };
  fs.writeFileSync(path.join(cfgDir, 'sodium-options.json'), JSON.stringify(sodiumCfg, null, 2));
  return dir;
}

function sendTcpPacket(sock, type, payloadBuf) {
  if (!sock || sock.destroyed || !sock.writable) return;
  const hdr = Buffer.allocUnsafe(5);
  hdr.writeUInt8(type, 0);
  hdr.writeUInt32BE(payloadBuf.length, 1);
  sock.write(hdr);
  if (payloadBuf.length > 0) sock.write(payloadBuf);
}

/**
 * Reusable zero-concat binary frame accumulator for the worker TCP stream.
 */
class FrameReader {
  constructor() {
    this.buf = Buffer.allocUnsafe(512 * 1024);
    this.readOff = 0;
    this.writeOff = 0;
  }

  push(chunk, onPacket) {
    const unread = this.writeOff - this.readOff;
    if (unread + chunk.length > this.buf.length) {
      if (this.readOff > 0 && unread + chunk.length <= this.buf.length) {
        this.buf.copy(this.buf, 0, this.readOff, this.writeOff);
        this.writeOff = unread;
        this.readOff = 0;
      } else {
        let newSize = this.buf.length * 2;
        while (newSize < unread + chunk.length) newSize *= 2;
        const next = Buffer.allocUnsafe(newSize);
        if (unread > 0) this.buf.copy(next, 0, this.readOff, this.writeOff);
        this.buf = next;
        this.writeOff = unread;
        this.readOff = 0;
      }
    } else if (this.writeOff + chunk.length > this.buf.length) {
      if (unread > 0) this.buf.copy(this.buf, 0, this.readOff, this.writeOff);
      this.writeOff = unread;
      this.readOff = 0;
    }

    chunk.copy(this.buf, this.writeOff);
    this.writeOff += chunk.length;

    while (this.writeOff - this.readOff >= 5) {
      const type = this.buf.readUInt8(this.readOff);
      const len = this.buf.readUInt32BE(this.readOff + 1);
      if (this.writeOff - this.readOff < 5 + len) break;
      const payload = this.buf.subarray(this.readOff + 5, this.readOff + 5 + len);
      this.readOff += 5 + len;
      onPacket(type, payload);
    }

    if (this.readOff === this.writeOff) {
      this.readOff = 0;
      this.writeOff = 0;
    }
  }
}

function sendConnectCommand(worker) {
  if (!worker.tcp || !worker.username) return;
  const payload = Buffer.from(`${worker.username}\n${offlineUuid(worker.username)}\n${MC_SERVER_ADDR}`, 'utf8');
  sendTcpPacket(worker.tcp, PKT_CONNECT, payload);
  sendTcpPacket(worker.tcp, PKT_KEYFRAME, Buffer.alloc(0));
  worker.pendingConnect = false;
  if (worker.ws?.readyState === 1) {
    worker.ws.send(
      JSON.stringify({
        type: 'status',
        stage: 'connecting',
        detail: `Joining CSMC server (${MC_SERVER_ADDR}) as ${worker.username}...`,
        username: worker.username,
        width: worker.width,
        height: worker.height,
      }),
    );
  }
}

/**
 * Spawns a native Fabric 1.21.1 + Sodium + CSMC client worker.
 * Starts on TitleScreen at 5 FPS (~1% CPU) until assigned to a browser player via attachPlayer().
 */
function spawnWorker() {
  if (shuttingDown || workers.size >= MAX_SESSIONS) return null;
  const streamPort = allocPort();
  if (!streamPort) return null;

  const id = crypto.randomBytes(5).toString('hex');
  const runDir = prepareRunDir(id);

  const worker = {
    id,
    streamPort,
    runDir,
    state: 'warming', // 'warming' | 'standby' | 'active'
    ready: false,
    reuses: 0,
    width: STREAM_WIDTH,
    height: STREAM_HEIGHT,
    username: null,
    ws: null,
    pendingConnect: false,
    proc: null,
    tcp: null,
    connectTimer: null,
    idleCleanupTimer: null,
    destroyed: false,
    startedAt: Date.now(),
  };
  workers.set(id, worker);

  // Java 21 Generational ZGC -> sub-millisecond GC pauses + automatic idle heap uncommit!
  const jvmArgs = [
    '-XstartOnFirstThread',
    '-Xms512M',
    '-Xmx1536M',
    '-XX:+UseZGC',
    '-XX:+ZGenerational',
    '-XX:ZUncommitDelay=30',
    '-XX:+UseStringDeduplication',
    `-Dcsmc.cache=${CSMC_CACHE}`,
    `-Dcsmc.streamPort=${streamPort}`,
    `-Dcsmc.encoderBin=${ENCODER_BIN}`,
    `-Dcsmc.streamFps=${STREAM_FPS}`,
    `-Dcsmc.streamBitrate=${STREAM_BITRATE}`,
    '-Djava.awt.headless=false',
    '-cp',
    runtimeManifest.classpath.join(path.delimiter),
    runtimeManifest.mainClass,
    '--username',
    `Standby_${id.slice(0, 4)}`,
    '--version',
    runtimeManifest.mcVersion,
    '--gameDir',
    runDir,
    '--assetsDir',
    runtimeManifest.assetsDir,
    '--assetIndex',
    runtimeManifest.assetIndex,
    '--uuid',
    offlineUuid(`Standby_${id}`),
    '--accessToken',
    '0',
    '--userType',
    'legacy',
    '--width',
    String(STREAM_WIDTH),
    '--height',
    String(STREAM_HEIGHT),
  ];

  console.log(`[csmc-stream] Spawning Fabric 1.21.1 worker ${id} on bridge :${streamPort} (ZGC + Sodium)`);
  const logStream = fs.createWriteStream(path.join(runDir, 'client.log'));
  const proc = spawn(JAVA_BIN, jvmArgs, {
    cwd: runDir,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  worker.proc = proc;

  proc.stdout.on('data', (chunk) => {
    logStream.write(chunk);
  });
  proc.stderr.on('data', (chunk) => {
    logStream.write(chunk);
  });

  proc.on('exit', (code, signal) => {
    console.log(`[csmc-stream] Worker ${id} (${worker.username || 'standby'}) exited (code=${code}, signal=${signal})`);
    logStream.end();
    if (code && code !== 0 && !worker.destroyed) {
      try {
        const tail = fs.readFileSync(path.join(runDir, 'client.log'), 'utf8').slice(-1800);
        console.error(`[csmc-stream] Worker ${id} crash tail:\n${tail}`);
      } catch {}
    }
    if (!worker.destroyed) {
      if (worker.ws?.readyState === 1) {
        worker.ws.send(JSON.stringify({ type: 'error', message: `Minecraft client exited (code ${code ?? signal}).` }));
        worker.ws.close();
      }
      destroyWorker(worker);
      ensureWarmPool();
    }
  });

  // Reusable packet buffer for outgoing WS binary frames (zero per-frame alloc for typical frames)
  let wsScratch = Buffer.allocUnsafe(256 * 1024);
  const reader = new FrameReader();
  let connecting = false;

  const scheduleConnect = (ms) => {
    if (worker.destroyed || worker.tcp || connecting) return;
    if (worker.connectTimer) clearTimeout(worker.connectTimer);
    worker.connectTimer = setTimeout(tryConnectTcp, ms);
  };

  const tryConnectTcp = () => {
    if (worker.destroyed || worker.tcp || connecting) return;
    connecting = true;
    const sock = net.createConnection({ host: '127.0.0.1', port: streamPort });
    sock.setNoDelay(true);

    sock.on('connect', () => {
      connecting = false;
      if (worker.connectTimer) {
        clearTimeout(worker.connectTimer);
        worker.connectTimer = null;
      }
      if (worker.destroyed) {
        sock.destroy();
        return;
      }
      worker.tcp = sock;
      console.log(`[csmc-stream] Bridge TCP ready for worker ${id} on :${streamPort} (${Date.now() - worker.startedAt}ms)`);
      if (worker.ws && worker.pendingConnect && worker.ready) {
        sendConnectCommand(worker);
      } else if (!worker.ws) {
        sendTcpPacket(sock, PKT_SET_ACTIVE, Buffer.from([0]));
      }
    });

    sock.on('data', (chunk) => {
      reader.push(chunk, (type, payload) => {
        if (type === PKT_READY && payload.length >= 8) {
          worker.width = payload.readInt32BE(0);
          worker.height = payload.readInt32BE(4);
          worker.ready = true;
          if (!worker.ws) {
            worker.state = 'standby';
            console.log(`[csmc-stream] Worker ${id} is WARM & READY in standby (${Date.now() - worker.startedAt}ms boot)`);
          } else {
            if (worker.pendingConnect) sendConnectCommand(worker);
            if (worker.ws.readyState === 1) {
              worker.ws.send(JSON.stringify({ type: 'ready', width: worker.width, height: worker.height, username: worker.username }));
            }
          }
          return;
        }

        const ws = worker.ws;
        if (!ws || ws.readyState !== 1) return;

        if (type === PKT_VIDEO_H264) {
          const isKey = payload.length > 0 && (payload[0] & 1) !== 0;
          if (!isKey && ws.bufferedAmount > 384 * 1024) return;
          const totalLen = 1 + payload.length;
          if (wsScratch.length < totalLen) wsScratch = Buffer.allocUnsafe(totalLen + 65536);
          wsScratch[0] = PKT_VIDEO_H264;
          payload.copy(wsScratch, 1);
          // Copy exact view so ws async send owns stable memory
          ws.send(Buffer.from(wsScratch.subarray(0, totalLen)), { binary: true });
        } else if (type === PKT_AUDIO_PCM) {
          if (ws.bufferedAmount > 192 * 1024) return;
          const out = Buffer.allocUnsafe(1 + payload.length);
          out[0] = PKT_AUDIO_PCM;
          payload.copy(out, 1);
          ws.send(out, { binary: true });
        } else if (type === PKT_CURSOR) {
          const locked = payload.length > 0 && payload[0] === 1;
          ws.send(JSON.stringify({ type: 'cursor', locked }));
        }
      });
    });

    sock.on('error', () => {
      connecting = false;
      sock.destroy();
    });

    sock.on('close', () => {
      connecting = false;
      if (worker.tcp === sock) worker.tcp = null;
      if (!worker.destroyed && worker.proc && worker.proc.exitCode === null) {
        scheduleConnect(300);
      }
    });
  };

  scheduleConnect(900);
  return worker;
}

function destroyWorker(worker) {
  if (!worker || worker.destroyed) return;
  worker.destroyed = true;
  if (worker.connectTimer) clearTimeout(worker.connectTimer);
  if (worker.idleCleanupTimer) clearTimeout(worker.idleCleanupTimer);
  if (worker.tcp) {
    try { worker.tcp.destroy(); } catch {}
    worker.tcp = null;
  }
  if (worker.proc && worker.proc.exitCode === null) {
    try { worker.proc.kill('SIGTERM'); } catch {}
    setTimeout(() => {
      if (worker.proc && worker.proc.exitCode === null) {
        try { worker.proc.kill('SIGKILL'); } catch {}
      }
    }, 2500);
  }
  workers.delete(worker.id);
  usedPorts.delete(worker.streamPort);
  setTimeout(() => {
    try { fs.rmSync(worker.runDir, { recursive: true, force: true }); } catch {}
  }, 3000);
}

function ensureWarmPool() {
  if (shuttingDown) return;
  const active = activePlayerCount();
  const desiredIdle = Math.min(WARM_POOL_TARGET, Math.max(0, MAX_SESSIONS - active));
  let idleCount = 0;
  for (const w of workers.values()) {
    if (!w.ws && !w.destroyed) idleCount++;
  }
  while (idleCount < desiredIdle && workers.size < MAX_SESSIONS) {
    if (!spawnWorker()) break;
    idleCount++;
  }
}

function acquireWorkerForPlayer(ws, rawUsername) {
  if (activePlayerCount() >= MAX_SESSIONS) return null;

  // 1. Prefer an already-WARM standby worker (instant sub-second join!)
  let chosen = null;
  for (const w of workers.values()) {
    if (!w.ws && !w.destroyed && w.state === 'standby' && w.ready && w.tcp) {
      chosen = w;
      break;
    }
  }
  // 2. Otherwise grab a warming worker that's already partially booted
  if (!chosen) {
    for (const w of workers.values()) {
      if (!w.ws && !w.destroyed) {
        chosen = w;
        break;
      }
    }
  }
  // 3. Otherwise spawn a brand-new worker
  if (!chosen) {
    chosen = spawnWorker();
  }
  if (!chosen) return null;

  if (chosen.idleCleanupTimer) {
    clearTimeout(chosen.idleCleanupTimer);
    chosen.idleCleanupTimer = null;
  }

  chosen.username = uniqueUsername(rawUsername);
  chosen.ws = ws;
  chosen.state = 'active';
  chosen.reuses++;
  chosen.pendingConnect = true;

  if (chosen.ready && chosen.tcp) {
    console.log(`[csmc-stream] Instant WARM attach: ${chosen.username} -> worker ${chosen.id} (reuse #${chosen.reuses})`);
    if (ws.readyState === 1) {
      ws.send(JSON.stringify({ type: 'ready', width: chosen.width, height: chosen.height, username: chosen.username }));
    }
    sendConnectCommand(chosen);
  } else {
    console.log(`[csmc-stream] Attaching ${chosen.username} -> warming worker ${chosen.id}`);
    if (ws.readyState === 1) {
      ws.send(
        JSON.stringify({
          type: 'status',
          stage: 'launching',
          detail: `Starting native Fabric 1.21.1 + Sodium for ${chosen.username}...`,
          username: chosen.username,
          width: chosen.width,
          height: chosen.height,
        }),
      );
    }
  }

  // Replenish warm standby pool in background for the next joining player
  setTimeout(ensureWarmPool, 250);
  return chosen;
}

function releaseWorkerFromPlayer(worker) {
  if (!worker || worker.destroyed) return;
  const oldUser = worker.username;
  worker.ws = null;
  worker.username = null;
  worker.pendingConnect = false;

  // Recycle healthy worker back into warm standby pool (so next player gets <1s join!)
  const idleNow = Array.from(workers.values()).filter((w) => !w.ws && !w.destroyed).length;
  if (worker.ready && worker.tcp && worker.reuses < MAX_WORKER_REUSES) {
    worker.state = 'standby';
    sendTcpPacket(worker.tcp, PKT_DISCONNECT, Buffer.alloc(0));
    console.log(`[csmc-stream] Recycled worker ${worker.id} (after ${oldUser}) -> warm standby (idle=${idleNow})`);

    // Trim excess idle workers above WARM_POOL_TARGET after a 45s grace window
    if (idleNow > WARM_POOL_TARGET) {
      worker.idleCleanupTimer = setTimeout(() => {
        if (!worker.ws && !worker.destroyed) {
          const curIdle = Array.from(workers.values()).filter((w) => !w.ws && !w.destroyed).length;
          if (curIdle > WARM_POOL_TARGET) {
            console.log(`[csmc-stream] Trimming excess standby worker ${worker.id}`);
            destroyWorker(worker);
          }
        }
      }, 45_000);
    }
  } else {
    destroyWorker(worker);
    ensureWarmPool();
  }
}

// ---- Express HTTP + WebSocket Server ----------------------------------------------------------

const app = express();
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/health', (_req, res) => {
  const warmReady = Array.from(workers.values()).filter((w) => !w.ws && w.ready && !w.destroyed).length;
  res.json({
    ok: true,
    mode: 'native-fabric-stream',
    activeSessions: activePlayerCount(),
    warmStandbyReady: warmReady,
    totalWorkers: workers.size,
    maxSessions: MAX_SESSIONS,
    mcServer: MC_SERVER_ADDR,
    encoderReady: fs.existsSync(ENCODER_BIN),
    cacheAvailable: fs.existsSync(path.join(CSMC_CACHE, 'manifest.json')),
  });
});

const hasTls = fs.existsSync(TLS_CERT) && fs.existsSync(TLS_KEY);

app.get('/api/info', (_req, res) => {
  const warmReady = Array.from(workers.values()).filter((w) => !w.ws && w.ready && !w.destroyed).length;
  res.json({
    name: process.env.CSMC_SERVER_NAME ?? 'CSMC Native Cloud Stream',
    mode: 'native-fabric-stream',
    mcVersion: runtimeManifest.mcVersion,
    fabricLoader: runtimeManifest.fabricLoader,
    activeSessions: activePlayerCount(),
    warmStandbyReady: warmReady,
    maxSessions: MAX_SESSIONS,
    players: Array.from(workers.values())
      .filter((w) => w.ws && w.username)
      .map((w) => w.username),
    resolution: `${STREAM_WIDTH}x${STREAM_HEIGHT}@${STREAM_FPS}fps`,
    mcServer: MC_SERVER_ADDR,
    httpsUrl: hasTls ? `https://${HTTPS_HOST}:${HTTPS_PORT}` : null,
  });
});

function attachWebSocketHandlers(wssInstance) {
  wssInstance.on('connection', (ws) => {
    /** @type {any} */
    let worker = null;

    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        if (!worker || !worker.tcp) return;
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
        if (buf.length < 1) return;
        const type = buf[0];
        if (type >= 0x10 && type <= 0x18) {
          sendTcpPacket(worker.tcp, type, buf.subarray(1));
        }
        return;
      }

      let msg;
      try {
        msg = JSON.parse(String(data));
      } catch {
        return;
      }

      if (msg.type === 'ping') {
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'pong', t: msg.t }));
      } else if (msg.type === 'start' && !worker) {
        worker = acquireWorkerForPlayer(ws, msg.username);
        if (!worker) {
          ws.send(JSON.stringify({ type: 'error', message: `Server full (${activePlayerCount()}/${MAX_SESSIONS} active streams).` }));
          ws.close();
        }
      } else if (msg.type === 'keyframe' && worker?.tcp) {
        sendTcpPacket(worker.tcp, PKT_KEYFRAME, Buffer.alloc(0));
      } else if (msg.type === 'release_all' && worker?.tcp) {
        sendTcpPacket(worker.tcp, PKT_RELEASE_ALL, Buffer.alloc(0));
      } else if (msg.type === 'grab_mouse' && worker?.tcp) {
        sendTcpPacket(worker.tcp, PKT_GRAB_MOUSE, Buffer.alloc(0));
      }
    });

    ws.on('close', () => {
      if (worker) {
        releaseWorkerFromPlayer(worker);
        worker = null;
      }
    });
  });
}

const httpServer = http.createServer(app);
const wss = new WebSocketServer({ server: httpServer, path: '/ws', perMessageDeflate: false });
attachWebSocketHandlers(wss);

let httpsServer = null;
if (hasTls) {
  httpsServer = https.createServer(
    { cert: fs.readFileSync(TLS_CERT), key: fs.readFileSync(TLS_KEY) },
    app,
  );
  const wssTls = new WebSocketServer({ server: httpsServer, path: '/ws', perMessageDeflate: false });
  attachWebSocketHandlers(wssTls);
}

function shutdown() {
  shuttingDown = true;
  for (const w of Array.from(workers.values())) destroyWorker(w);
  httpServer.closeAllConnections?.();
  httpsServer?.closeAllConnections?.();
  httpServer.close(() => process.exit(0));
  httpsServer?.close();
  setTimeout(() => process.exit(0), 2000);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

httpServer.listen(PORT, HOST, () => {
  console.log(
    `[csmc-stream] HTTP server on http://${HOST}:${PORT} (max=${MAX_SESSIONS}, warmPool=${WARM_POOL_TARGET} -> ${MC_SERVER_ADDR})`,
  );
  setTimeout(ensureWarmPool, 500);
});

if (httpsServer) {
  httpsServer.listen(HTTPS_PORT, HOST, () => {
    console.log(`[csmc-stream] HTTPS WebCodecs server on https://${HTTPS_HOST}:${HTTPS_PORT} (low-latency mode!)`);
  });
}
