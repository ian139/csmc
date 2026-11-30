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
import nodeDataChannel from 'node-datachannel';

const {
  PeerConnection,
  Video,
  H264RtpPacketizer,
  RtpPacketizationConfig,
  RtcpSrReporter,
  RtcpNackResponder,
  setSctpSettings,
} = nodeDataChannel;
// Tune native C++ usrsctp for ultra-low-latency input/control/audio DataChannels
setSctpSettings({
  delayedSackTime: 1,
  minRetransmitTimeout: 45,
  initialRetransmitTimeout: 100,
  initialCongestionWindow: 32,
  maxBurst: 32,
  congestionControlModule: 3,
});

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
const IOSURFACE_LIB = process.env.IOSURFACE_LIB || path.join(__dirname, 'libcsmc-iosurface.dylib');
const AUDIO_ENCODER_BIN = process.env.AUDIO_ENCODER_BIN || path.join(__dirname, 'at-opus-enc');
const STREAM_WIDTH = Number(process.env.STREAM_WIDTH ?? 1600);
const STREAM_HEIGHT = Number(process.env.STREAM_HEIGHT ?? 900);
const STREAM_FPS = Number(process.env.STREAM_FPS ?? 60);
const STREAM_BITRATE = Number(process.env.STREAM_BITRATE ?? 2_800_000);
const ABR_MIN_BPS = 1_500_000;
const ABR_MAX_SOLO_BPS = Number(process.env.ABR_MAX_SOLO_BPS ?? 4_200_000);
const ABR_MAX_MULTI_BPS = Number(process.env.ABR_MAX_MULTI_BPS ?? 2_400_000);

// Strictly prefer private RFC1918 LAN IPv4 (10.x / 192.168.x / 172.16-31.x) over BOTH
// Tailscale overlay (fd7a:115c:a1e0:: / 100.64.0.0/10) AND public ISP IPv6 (e.g. 2601:...)
// so LAN players always get zero-hop direct LAN UDP while remote players seamlessly connect!
function isPrivateLanIpv4(ip) {
  return /^10\./.test(ip) || /^192\.168\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip);
}

function classifyIceCandidate(cand) {
  const clean = cand.startsWith('a=') ? cand.slice(2) : cand;
  const parts = clean.split(' ');
  if (parts.length >= 5) {
    const ip = parts[4];
    if (isPrivateLanIpv4(ip)) {
      parts[3] = '2130706431';
      return { clean: parts.join(' '), isOverlay: false };
    }
    parts[3] = '100000000';
    return { clean: parts.join(' '), isOverlay: true };
  }
  return { clean, isOverlay: false };
}

function parseVideoOfferParams(sdp) {
  const lines = sdp.split(/\r?\n/);
  let inVideo = false;
  let mid = '0';
  let playoutDelayId = 0;
  const h264Pts = [];
  const fmtps = new Map();

  for (const line of lines) {
    if (line.startsWith('m=')) {
      inVideo = line.startsWith('m=video ');
      continue;
    }
    if (!inVideo) continue;
    if (line.startsWith('a=mid:')) {
      mid = line.slice(6).trim();
    } else if (line.startsWith('a=extmap:') && line.includes('rtp-hdrext/playout-delay')) {
      const m = line.match(/^a=extmap:(\d+)/);
      if (m) playoutDelayId = Number(m[1]);
    } else if (line.startsWith('a=rtpmap:')) {
      const m = line.match(/^a=rtpmap:(\d+)\s+H264\/90000/i);
      if (m) h264Pts.push(Number(m[1]));
    } else if (line.startsWith('a=fmtp:')) {
      const m = line.match(/^a=fmtp:(\d+)\s+(.+)$/);
      if (m) fmtps.set(Number(m[1]), m[2].trim());
    }
  }

  if (h264Pts.length === 0) return { hasVideo: false };
  // Prefer H.264 Constrained Baseline (42e0) matching kVTProfileLevel_H264_Baseline_AutoLevel
  let chosen = h264Pts.find((pt) => {
    const f = fmtps.get(pt) || '';
    return f.includes('packetization-mode=1') && /profile-level-id=42e0/i.test(f);
  });
  if (chosen === undefined) {
    chosen = h264Pts.find((pt) => (fmtps.get(pt) || '').includes('packetization-mode=1')) ?? h264Pts[0];
  }
  const fmtp = fmtps.get(chosen) || 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f';
  return { hasVideo: true, mid, payloadType: chosen, fmtp, playoutDelayId };
}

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
const PKT_VIDEO_CHUNK = 0x05;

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
const PKT_SET_CODEC = 0x1d;
const PKT_SET_BITRATE = 0x1e;
const PKT_UDP_PING = 0x1f;
const DC_MAX_CHUNK = 58000;

function sendBitrate(worker, bps) {
  const clamped = Math.max(ABR_MIN_BPS, Math.min(20_000_000, Math.round(bps)));
  worker.bitrateBps = clamped;
  if (!worker.tcp) return;
  const b = Buffer.allocUnsafe(4);
  b.writeInt32BE(clamped, 0);
  sendTcpPacket(worker.tcp, PKT_SET_BITRATE, b);
}

function sendDcVideoFrame(worker, frame, isKey) {
  const dcVid = worker.dcVideo;
  if (!dcVid || !dcVid.isOpen()) return false;
  if (worker.dcVideoNeedsKey) {
    if (!isKey) return true; // Cleanly wait for fresh IDR — zero EncodingError!
    worker.dcVideoNeedsKey = false;
  }
  if (!isKey && dcVid.bufferedAmount() > 192 * 1024) {
    // Drop under severe congestion AND gate all subsequent P-frames until clean IDR arrives
    worker.dcVideoNeedsKey = true;
    const now = Date.now();
    if (worker.tcp && now - (worker.lastDropKeyAt || 0) > 400) {
      worker.lastDropKeyAt = now;
      sendTcpPacket(worker.tcp, PKT_KEYFRAME, Buffer.alloc(0));
    }
    return true;
  }
  try {
    if (frame.length <= DC_MAX_CHUNK) {
      dcVid.sendMessageBinary(Buffer.from(frame));
    } else {
      for (let off = 0; off < frame.length; off += DC_MAX_CHUNK) {
        const end = Math.min(frame.length, off + DC_MAX_CHUNK);
        const flags = (off === 0 ? 1 : 0) | (end === frame.length ? 2 : 0);
        const pkt = Buffer.allocUnsafe(2 + (end - off));
        pkt[0] = PKT_VIDEO_CHUNK;
        pkt[1] = flags;
        frame.copy(pkt, 2, off, end);
        dcVid.sendMessageBinary(pkt);
      }
    }
    return true;
  } catch {
    return false;
  }
}

function sendRtpVideoFrame(worker, frame, isKey, isHevc) {
  const track = worker.rtpTrack;
  if (!worker.rtpReady || !track || !track.isOpen()) return false;
  if (isHevc) {
    // RTP track uses H.264 — ensure encoder switched to H.264
    if (worker.tcp && worker.codecMode !== 0) {
      worker.codecMode = 0;
      sendTcpPacket(worker.tcp, PKT_SET_CODEC, Buffer.from([0]));
    }
    return true;
  }
  if (worker.rtpNeedsKey) {
    if (!isKey) return true;
    worker.rtpNeedsKey = false;
  }
  if (frame.length <= 12) return true;
  try {
    worker.rtpCfg.timestamp = Math.round((performance.now() - worker.rtpStartMs) * 90) >>> 0;
    track.sendMessageBinary(Buffer.from(frame.subarray(12)));
    return true;
  } catch {
    return false;
  }
}

function closeWorkerRtc(worker) {
  if (!worker) return;
  worker.rtpReady = false;
  worker.rtpNeedsKey = true;
  worker.rtpTrack = null;
  worker.rtpCfg = null;
  worker.dcVideo = null;
  worker.dcVideoNeedsKey = true;
  worker.dcAudio = null;
  worker.dcInput = null;
  worker.dcCtrl = null;
  worker.pendingIce = [];
  worker.rtcRemoteReady = false;
  if (worker.pc) {
    try { worker.pc.close(); } catch {}
    worker.pc = null;
  }
}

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
    'renderDistance:14',
    'simulationDistance:10',
    'entityDistanceScaling:1.0',
    `guiScale:${STREAM_HEIGHT >= 1080 ? 3 : 2}`,
    'graphicsMode:1',
    'ao:true',
    'mipmapLevels:4',
    'biomeBlendRadius:3',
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
  const codecByte = worker.codecMode ?? 0; // 0=H.264, 1=HEVC8, 2=HEVC10
  sendTcpPacket(worker.tcp, PKT_SET_CODEC, Buffer.from([codecByte]));
  const active = activePlayerCount();
  const startBps = active <= 2 ? STREAM_BITRATE : Math.min(STREAM_BITRATE, 2_800_000);
  worker.cleanAbrTicks = 0;
  sendBitrate(worker, startBps);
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
  const videoSockPath = path.join(os.tmpdir(), `csmc-vid-${streamPort}.sock`);
  try { fs.unlinkSync(videoSockPath); } catch {}

  const worker = {
    id,
    streamPort,
    videoSockPath,
    videoServer: null,
    runDir,
    state: 'warming', // 'warming' | 'standby' | 'active'
    ready: false,
    reuses: 0,
    width: STREAM_WIDTH,
    height: STREAM_HEIGHT,
    username: null,
    codecMode: 0, // 0=H.264, 1=HEVC 8-bit, 2=HEVC 10-bit
    bitrateBps: STREAM_BITRATE,
    cleanAbrTicks: 0,
    ws: null,
    pc: null,
    rtpTrack: null,
    rtpCfg: null,
    rtpReady: false,
    rtpNeedsKey: true,
    rtpStartMs: 0,
    lastPliAt: 0,
    dcVideo: null,
    dcVideoNeedsKey: true,
    dcAudio: null,
    dcInput: null,
    dcCtrl: null,
    pendingIce: [],
    rtcRemoteReady: false,
    pendingConnect: false,
    proc: null,
    tcp: null,
    connectTimer: null,
    idleCleanupTimer: null,
    destroyed: false,
    startedAt: Date.now(),
  };
  workers.set(id, worker);

  // Direct Unix domain socket server for zero-hop Swift VideoToolbox -> Node video frames!
  // Framing from vt-h264-enc: [4B wsFrameLen][wsFrameBytes starting with 0x01] -> zero extra copy!
  const videoServer = net.createServer((vidSock) => {
    let vBuf = Buffer.allocUnsafe(256 * 1024);
    let rOff = 0;
    let wOff = 0;
    vidSock.on('data', (chunk) => {
      const unread = wOff - rOff;
      if (unread + chunk.length > vBuf.length) {
        let nextSize = vBuf.length * 2;
        while (nextSize < unread + chunk.length) nextSize *= 2;
        const next = Buffer.allocUnsafe(nextSize);
        if (unread > 0) vBuf.copy(next, 0, rOff, wOff);
        vBuf = next;
        wOff = unread;
        rOff = 0;
      } else if (wOff + chunk.length > vBuf.length) {
        if (unread > 0) vBuf.copy(vBuf, 0, rOff, wOff);
        wOff = unread;
        rOff = 0;
      }
      chunk.copy(vBuf, wOff);
      wOff += chunk.length;

      while (wOff - rOff >= 4) {
        const len = vBuf.readUInt32BE(rOff);
        if (wOff - rOff < 4 + len) break;
        const frame = vBuf.subarray(rOff + 4, rOff + 4 + len);
        rOff += 4 + len;

        const isKey = frame.length > 1 && (frame[1] & 1) !== 0;
        const isHevc = frame.length > 1 && (frame[1] & 2) !== 0;
        if (sendRtpVideoFrame(worker, frame, isKey, isHevc)) continue;
        if (sendDcVideoFrame(worker, frame, isKey)) continue;

        const ws = worker.ws;
        if (!ws || ws.readyState !== 1) continue;
        if (!isKey && ws.bufferedAmount > 256 * 1024) continue;
        ws.send(Buffer.from(frame), { binary: true });
      }
      if (rOff === wOff) {
        rOff = 0;
        wOff = 0;
      }
    });
    vidSock.on('error', () => {});
  });
  videoServer.listen(videoSockPath);
  worker.videoServer = videoServer;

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
    `-Dcsmc.ioSurfaceLib=${IOSURFACE_LIB}`,
    `-Dcsmc.videoSock=${videoSockPath}`,
    `-Dcsmc.audioEncoderBin=${AUDIO_ENCODER_BIN}`,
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
              worker.ws.send(JSON.stringify({ type: 'ready', width: worker.width, height: worker.height, fps: STREAM_FPS, username: worker.username }));
            }
          }
          return;
        }

        const ws = worker.ws;
        if (!ws || ws.readyState !== 1) return;

        if (type === PKT_VIDEO_H264) {
          const isKey = payload.length > 0 && (payload[0] & 1) !== 0;
          const totalLen = 1 + payload.length;
          if (wsScratch.length < totalLen) wsScratch = Buffer.allocUnsafe(totalLen + 65536);
          wsScratch[0] = PKT_VIDEO_H264;
          payload.copy(wsScratch, 1);
          const view = wsScratch.subarray(0, totalLen);
          if (sendDcVideoFrame(worker, view, isKey)) return;
          if (!isKey && ws.bufferedAmount > 384 * 1024) return;
          ws.send(Buffer.from(view), { binary: true });
        } else if (type === PKT_AUDIO_PCM) {
          const out = Buffer.allocUnsafe(1 + payload.length);
          out[0] = PKT_AUDIO_PCM;
          payload.copy(out, 1);
          const dcAud = worker.dcAudio;
          if (dcAud && dcAud.isOpen()) {
            if (dcAud.bufferedAmount() < 32 * 1024) {
              try {
                dcAud.sendMessageBinary(out);
                return;
              } catch {}
            } else {
              return;
            }
          }
          if (ws.bufferedAmount > 192 * 1024) return;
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
  closeWorkerRtc(worker);
  if (worker.connectTimer) clearTimeout(worker.connectTimer);
  if (worker.idleCleanupTimer) clearTimeout(worker.idleCleanupTimer);
  if (worker.tcp) {
    try { worker.tcp.destroy(); } catch {}
    worker.tcp = null;
  }
  if (worker.videoServer) {
    try { worker.videoServer.close(); } catch {}
    worker.videoServer = null;
  }
  if (worker.videoSockPath) {
    try { fs.unlinkSync(worker.videoSockPath); } catch {}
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

function acquireWorkerForPlayer(ws, rawUsername, codecName = 'h264') {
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
  chosen.codecMode = codecName === 'hevc10' ? 2 : (codecName === 'hevc' ? 1 : 0);
  chosen.ws = ws;
  chosen.state = 'active';
  chosen.reuses++;
  chosen.pendingConnect = true;

  if (chosen.ready && chosen.tcp) {
    console.log(`[csmc-stream] Instant WARM attach: ${chosen.username} -> worker ${chosen.id} (reuse #${chosen.reuses})`);
    if (ws.readyState === 1) {
      ws.send(JSON.stringify({ type: 'ready', width: chosen.width, height: chosen.height, fps: STREAM_FPS, username: chosen.username }));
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
  closeWorkerRtc(worker);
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
  wssInstance.on('connection', (ws, req) => {
    req?.socket?.setNoDelay?.(true);
    /** @type {any} */
    let worker = null;

    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        if (!worker || !worker.tcp) return;
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
        if (buf.length < 1) return;
        const type = buf[0];
        if ((type >= 0x10 && type <= 0x18) || type === 0x1c) {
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
        worker = acquireWorkerForPlayer(ws, msg.username, msg.codec || 'h264');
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
      } else if (msg.type === 'rtc_offer' && worker && typeof msg.sdp === 'string') {
        handleRtcOffer(worker, ws, msg.sdp);
      } else if (msg.type === 'rtc_ice' && worker && msg.candidate) {
        const candStr = typeof msg.candidate === 'string' ? msg.candidate : msg.candidate.candidate;
        const midStr = (typeof msg.candidate === 'object' && msg.candidate.sdpMid) ? String(msg.candidate.sdpMid) : '0';
        if (candStr) {
          if (worker.pc && worker.rtcRemoteReady) {
            try { worker.pc.addRemoteCandidate(candStr, midStr); } catch {}
          } else {
            worker.pendingIce.push({ candStr, midStr });
          }
        }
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

function handleRtcOffer(worker, ws, sdp) {
  closeWorkerRtc(worker);
  const pc = new PeerConnection(`w-${worker.id}`, { iceServers: [] });
  worker.pc = pc;
  worker.pendingIce = [];
  worker.rtcRemoteReady = false;

  // If browser offered a recvonly video track, attach a native C++ H.264 SRTP video track
  // with 0ms playout-delay + 1-RTT selective NACK + PLI keyframe recovery (zero SCTP HoL blocking!)
  const videoOffer = parseVideoOfferParams(sdp);
  if (videoOffer.hasVideo) {
    const ssrc = (0x10000000 + Math.floor(Math.random() * 0x6fffffff)) >>> 0;
    const video = new Video(videoOffer.mid, 'SendOnly');
    video.addH264Codec(videoOffer.payloadType, videoOffer.fmtp);
    video.addSSRC(ssrc, 'csmc-video', 'csmc-stream', 'csmc-video');
    if (videoOffer.playoutDelayId > 0) {
      video.parseSdpLine(`a=extmap:${videoOffer.playoutDelayId} http://www.webrtc.org/experiments/rtp-hdrext/playout-delay`);
    }
    const track = pc.addTrack(video);
    const rtpCfg = new RtpPacketizationConfig(ssrc, 'csmc-video', videoOffer.payloadType, 90000);
    if (videoOffer.playoutDelayId > 0) {
      rtpCfg.playoutDelayId = videoOffer.playoutDelayId;
      // 0ms min (immediate render when on-time), 50ms max (allows 1-2 RTT NACK recovery without dropping frames!)
      rtpCfg.playoutDelayMin = 0;
      rtpCfg.playoutDelayMax = 5;
    }
    const packetizer = new H264RtpPacketizer('LongStartSequence', rtpCfg, 1200);
    packetizer.addToChain(new RtcpSrReporter(rtpCfg));
    packetizer.addToChain(new RtcpNackResponder(1024));
    track.setMediaHandler(packetizer);

    worker.rtpTrack = track;
    worker.rtpCfg = rtpCfg;
    worker.rtpStartMs = performance.now();
    worker.rtpNeedsKey = true;

    const onTrackOpen = () => {
      if (worker.pc !== pc) return;
      worker.rtpReady = true;
      worker.rtpNeedsKey = true;
      const pair = pc.getSelectedCandidatePair?.();
      const route = pair ? `${pair.local?.address}:${pair.local?.port} <-> ${pair.remote?.address}:${pair.remote?.port}` : 'udp';
      console.log(`[csmc-stream] Native C++ WebRTC RTP H.264 active for ${worker.username || worker.id} (${route}, pt=${videoOffer.payloadType}, playoutDelayExt=${videoOffer.playoutDelayId})`);
      if (worker.tcp) {
        worker.codecMode = 0;
        sendTcpPacket(worker.tcp, PKT_SET_CODEC, Buffer.from([0]));
        sendTcpPacket(worker.tcp, PKT_KEYFRAME, Buffer.alloc(0));
      }
    };
    if (track.isOpen()) onTrackOpen();
    else track.onOpen(onTrackOpen);

    // Walk full Compound RTCP packets (RFC 3550: RR=201 often precedes PLI=206/FMT=1 or FIR=206/FMT=4!)
    track.onMessage((raw) => {
      if (worker.pc !== pc || !worker.tcp) return;
      const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      let off = 0;
      while (off + 4 <= buf.length) {
        const pt = buf[off + 1];
        const fmt = buf[off] & 0x1f;
        const lenBytes = (buf.readUInt16BE(off + 2) + 1) * 4;
        if (pt === 206 && (fmt === 1 || fmt === 4)) {
          const now = Date.now();
          if (now - worker.lastPliAt > 250) {
            worker.lastPliAt = now;
            sendTcpPacket(worker.tcp, PKT_KEYFRAME, Buffer.alloc(0));
          }
          break;
        }
        if (lenBytes <= 0) break;
        off += lenBytes;
      }
    });
  }

  pc.onLocalDescription((answerSdp, type) => {
    if (worker.pc !== pc || ws.readyState !== 1) return;
    if (type === 'answer') {
      ws.send(JSON.stringify({ type: 'rtc_answer', sdp: answerSdp }));
    }
  });

  pc.onLocalCandidate((cand, mid) => {
    if (!cand || worker.pc !== pc || ws.readyState !== 1) return;
    const { clean, isOverlay } = classifyIceCandidate(cand);
    const sendCand = () => {
      if (worker.pc !== pc || ws.readyState !== 1) return;
      ws.send(JSON.stringify({ type: 'rtc_ice', candidate: { candidate: clean, sdpMid: mid || '0', sdpMLineIndex: 0 } }));
    };
    if (isOverlay) setTimeout(sendCand, 60);
    else sendCand();
  });

  const handleInputMessage = (dc, raw) => {
    if (worker.pc !== pc) return;
    const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    if (buf.length < 1) return;
    const type = buf[0];
    if (type === PKT_UDP_PING) {
      if (buf.length >= 11) {
        const reportedRtt = buf.readUInt16BE(9);
        if (reportedRtt > 0 && reportedRtt < 5000) worker.clientRttMs = reportedRtt;
      }
      try { dc.sendMessageBinary(buf.subarray(0, 9)); } catch {}
      return;
    }
    if (worker.tcp && ((type >= 0x10 && type <= 0x18) || type === 0x1c)) {
      sendTcpPacket(worker.tcp, type, buf.subarray(1));
    }
  };

  pc.onDataChannel((dc) => {
    if (worker.pc !== pc) return;
    const label = dc.getLabel();
    if (label === 'video') {
      worker.dcVideo = dc;
      worker.dcVideoNeedsKey = true;
      const onOpen = () => {
        if (worker.pc !== pc) return;
        worker.dcVideoNeedsKey = true;
        const pair = pc.getSelectedCandidatePair?.();
        const route = pair ? `${pair.local?.address}:${pair.local?.port} <-> ${pair.remote?.address}:${pair.remote?.port}` : 'udp';
        console.log(`[csmc-stream] Native C++ UDP DataChannel video active for ${worker.username || worker.id} (${route})`);
        if (worker.tcp) sendTcpPacket(worker.tcp, PKT_KEYFRAME, Buffer.alloc(0));
      };
      if (dc.isOpen()) onOpen();
      else dc.onOpen(onOpen);
    } else if (label === 'audio') {
      worker.dcAudio = dc;
    } else if (label === 'input') {
      worker.dcInput = dc;
      dc.onMessage((raw) => handleInputMessage(dc, raw));
    } else if (label === 'ctrl') {
      worker.dcCtrl = dc;
      dc.onMessage((raw) => handleInputMessage(dc, raw));
    }
  });

  try {
    pc.setRemoteDescription(sdp, 'offer');
    worker.rtcRemoteReady = true;
    const queued = worker.pendingIce.splice(0);
    for (const { candStr, midStr } of queued) {
      try { pc.addRemoteCandidate(candStr, midStr); } catch {}
    }
  } catch (err) {
    console.warn(`[csmc-stream] Native WebRTC offer error for ${worker?.id}:`, err?.message || err);
    closeWorkerRtc(worker);
  }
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

// Live per-player Adaptive Bitrate (ABR) controller:
// Ramps up to 8.5 Mbps (1-2 players) / 4.8 Mbps (3-5 players) on clean links for razor-sharp 1080p,
// and immediately backs off by 25% if SCTP/WS send queue builds up so latency stays rock-bottom.
const abrTimer = setInterval(() => {
  const active = activePlayerCount();
  if (active === 0) return;
  const maxBps = active <= 2 ? ABR_MAX_SOLO_BPS : ABR_MAX_MULTI_BPS;
  const now = Date.now();
  for (const w of workers.values()) {
    if (!w.ws || !w.tcp || w.destroyed) continue;
    const isRtp = Boolean(w.rtpReady && w.rtpTrack?.isOpen());
    const buf = isRtp
      ? (w.rtpTrack.bufferedAmount?.() || 0)
      : (w.dcVideo && w.dcVideo.isOpen())
        ? w.dcVideo.bufferedAmount()
        : (w.ws.bufferedAmount || 0);
    const rttMs = Math.max(w.pc?.rtt?.() ?? 0, w.clientRttMs || 0);
    const recentPli = isRtp && (now - (w.lastPliAt || 0) < 2000);
    const congested = buf > 64 * 1024 || rttMs > 28 || recentPli || (now - (w.lastDropKeyAt || 0) < 1500);
    if (congested) {
      w.cleanAbrTicks = 0;
      const next = Math.max(ABR_MIN_BPS, Math.round(w.bitrateBps * 0.8));
      if (w.bitrateBps - next >= 200_000) sendBitrate(w, next);
    } else if (w.bitrateBps > maxBps) {
      w.cleanAbrTicks = 0;
      sendBitrate(w, maxBps);
    } else if (buf < 12 * 1024 && (rttMs === 0 || rttMs < 15)) {
      w.cleanAbrTicks = (w.cleanAbrTicks || 0) + 1;
      if (w.cleanAbrTicks >= 4 && w.bitrateBps < maxBps) {
        w.cleanAbrTicks = 0;
        const next = Math.min(maxBps, w.bitrateBps + 300_000);
        if (next - w.bitrateBps >= 200_000) sendBitrate(w, next);
      }
    }
  }
}, 500);
abrTimer.unref();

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
