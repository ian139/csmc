import { Fmp4Muxer, splitAnnexBNals } from './fmp4.js';

// Binary wire protocol matching server.mjs & RemoteStreamBridge.java
const PKT_VIDEO_H264 = 0x01;
const PKT_AUDIO_PCM = 0x02;
const PKT_VIDEO_CHUNK = 0x05;

const PKT_MOUSE_DELTA = 0x10;
const PKT_MOUSE_ABS = 0x11;
const PKT_MOUSE_BTN = 0x12;
const PKT_MOUSE_SCROLL = 0x13;
const PKT_KEY = 0x14;
const PKT_CHAR = 0x15;
const PKT_UDP_PING = 0x1f;

// Complete KeyboardEvent.code -> GLFW keycode table
const CODE_TO_GLFW = {
  Space: 32, Apostrophe: 39, Comma: 44, Minus: 45, Period: 46, Slash: 47,
  Digit0: 48, Digit1: 49, Digit2: 50, Digit3: 51, Digit4: 52,
  Digit5: 53, Digit6: 54, Digit7: 55, Digit8: 56, Digit9: 57,
  Semicolon: 59, Equal: 61,
  KeyA: 65, KeyB: 66, KeyC: 67, KeyD: 68, KeyE: 69, KeyF: 70, KeyG: 71,
  KeyH: 72, KeyI: 73, KeyJ: 74, KeyK: 75, KeyL: 76, KeyM: 77, KeyN: 78,
  KeyO: 79, KeyP: 80, KeyQ: 81, KeyR: 82, KeyS: 83, KeyT: 84, KeyU: 85,
  KeyV: 86, KeyW: 87, KeyX: 88, KeyY: 89, KeyZ: 90,
  BracketLeft: 91, Backslash: 92, BracketRight: 93, Backquote: 96,
  Escape: 256, Enter: 257, Tab: 258, Backspace: 259, Insert: 260, Delete: 261,
  ArrowRight: 262, ArrowLeft: 263, ArrowDown: 264, ArrowUp: 265,
  PageUp: 266, PageDown: 267, Home: 268, End: 269,
  CapsLock: 280, ScrollLock: 281, NumLock: 282, PrintScreen: 283, Pause: 284,
  F1: 290, F2: 291, F3: 292, F4: 293, F5: 294, F6: 295,
  F7: 296, F8: 297, F9: 298, F10: 299, F11: 300, F12: 301,
  Numpad0: 320, Numpad1: 321, Numpad2: 322, Numpad3: 323, Numpad4: 324,
  Numpad5: 325, Numpad6: 326, Numpad7: 327, Numpad8: 328, Numpad9: 329,
  NumpadDecimal: 330, NumpadDivide: 331, NumpadMultiply: 332,
  NumpadSubtract: 333, NumpadAdd: 334, NumpadEnter: 335,
  ShiftLeft: 340, ControlLeft: 341, AltLeft: 342, MetaLeft: 343,
  ShiftRight: 344, ControlRight: 345, AltRight: 346, MetaRight: 347,
};

const lobbyEl = document.getElementById('lobby');
const badgesEl = document.getElementById('server-badges');
const usernameInput = document.getElementById('username-input');
const loadingEl = document.getElementById('loading-overlay');
const loadingTitleEl = document.getElementById('loading-title');
const loadingDetailEl = document.getElementById('loading-detail');
const viewportEl = document.getElementById('viewport');
const canvasEl = document.getElementById('video-canvas');
const videoEl = document.getElementById('video-el');
const clickHintEl = document.getElementById('click-to-lock');
const joinErrorEl = document.getElementById('join-error');
const splashTipEl = document.getElementById('splash-tip');
const statUserEl = document.getElementById('stat-user');
const statMetricsEl = document.getElementById('stat-metrics');
const btnAudio = document.getElementById('btn-audio');
const btnFullscreen = document.getElementById('btn-fullscreen');
const btnLeave = document.getElementById('btn-leave');

usernameInput.value = localStorage.getItem('csmc_username') || `Player_${Math.floor(100 + Math.random() * 900)}`;

// ---- Server Info Polling --------------------------------------------------------------------

async function refreshServerInfo() {
  try {
    const info = await (await fetch('/api/info')).json();
    const slotsText = `${info.activeSessions}/${info.maxSessions} players online`;
    const warmBadge =
      info.warmStandbyReady > 0
        ? `<span class="badge green">${info.warmStandbyReady} instant-join ready</span>`
        : '';
    const decoderBadge = useWebCodecs
      ? `<span class="badge green">Low-latency video</span>`
      : info.httpsUrl
        ? `<a class="badge warn" href="${info.httpsUrl}" style="text-decoration:none">Switch to HTTPS for lower latency</a>`
        : `<span class="badge warn">Fallback video (~250ms delay)</span>`;
    splashTipEl.textContent = `rowdy crew\n${slotsText}`;
    badgesEl.innerHTML = `
      <span class="badge green">RowdyCraft / Fabric ${info.mcVersion}</span>
      <span class="badge ${info.activeSessions >= info.maxSessions ? 'warn' : 'green'}">${slotsText}</span>
      ${warmBadge}
      ${decoderBadge}
    `;
  } catch {
    splashTipEl.textContent = 'rowdy crew';
    badgesEl.innerHTML = `<span class="badge warn">Connecting to server...</span>`;
  }
}
refreshServerInfo();
setInterval(refreshServerInfo, 5000);

// ---- Stream Session State -------------------------------------------------------------------

let ws = null;
let rtcPc = null;
let dcVideo = null;
let dcAudio = null;
let dcInput = null;
let videoChunkParts = [];
let videoChunkLen = 0;
let playing = false;
let streamWidth = 1280;
let streamHeight = 720;
let streamFps = 90;
let mcCursorLocked = false;
let audioMuted = false;

// Video decoder state (auto-selects hardware HEVC WebCodecs -> H.264 WebCodecs -> MSE fMP4)
const useWebCodecs = Boolean(window.isSecureContext && typeof window.VideoDecoder === 'function');
let supportsHevcWebCodecs = false;
if (useWebCodecs && typeof VideoDecoder.isConfigSupported === 'function') {
  VideoDecoder.isConfigSupported({ codec: 'hvc1.1.6.L93.B0', hardwareAcceleration: 'prefer-hardware' })
    .then((r) => {
      supportsHevcWebCodecs = Boolean(r?.supported);
      if (supportsHevcWebCodecs) decoderMode = 'WebCodecs HEVC';
    })
    .catch(() => {});
}
let decoderMode = useWebCodecs ? 'WebCodecs H.264' : 'MSE H.264';
let videoDecoder = null;
let wcConfigured = false;
let wcConfiguredHevc = false;
let wcTimestamp = 0;
let ctx2d = canvasEl.getContext('2d', { alpha: false, desynchronized: true });

// MSE fMP4 fallback state
let mediaSource = null;
let sourceBuffer = null;
let mseQueue = [];
let fmp4Muxer = null;
let mseStarted = false;
let mseCodec = '';

// Low-latency Web Audio PCM / WebCodecs Opus player
let audioCtx = null;
let audioWorkletNode = null;
let audioWorkletLoading = false;
let audioDecoder = null;
let opusTimestampUs = 0;
let audioNextTime = 0;

// Lossless mouse delta coalescer (flushes once per animation frame so 1000Hz mice never flood WS)
let pendingDx = 0;
let pendingDy = 0;
let mouseFlushScheduled = false;
function flushMouseDeltas() {
  mouseFlushScheduled = false;
  if (pendingDx !== 0 || pendingDy !== 0) {
    const dx = pendingDx;
    const dy = pendingDy;
    pendingDx = 0;
    pendingDy = 0;
    sendMouseDelta(dx, dy);
  }
}

// FPS, bitrate & live RTT stats
let framesThisSec = 0;
let bytesThisSec = 0;
let lastRttMs = null;
let firstFrameShown = false;

setInterval(() => {
  if (!playing) return;
  const mbps = ((bytesThisSec * 8) / 1_000_000).toFixed(1);
  const rttTxt = lastRttMs !== null ? ` • ${Math.round(lastRttMs)}ms RTT` : '';
  const udpTxt = dcVideo?.readyState === 'open' ? ' • UDP' : ' • WS';
  statMetricsEl.textContent = `${framesThisSec} fps • ${mbps} Mbps${rttTxt} • ${decoderMode}${udpTxt}`;
  framesThisSec = 0;
  bytesThisSec = 0;
  if (dcInput && dcInput.readyState === 'open') {
    const ab = new ArrayBuffer(9);
    const dv = new DataView(ab);
    dv.setUint8(0, PKT_UDP_PING);
    dv.setFloat64(1, performance.now(), false);
    try { dcInput.send(ab); return; } catch {}
  }
  sendJson({ type: 'ping', t: performance.now() });
}, 1000);

// ---- Audio Playback (48kHz Stereo OpenAL Loopback PCM) --------------------------------------

function ensureAudio() {
  if (!audioCtx && (window.AudioContext || window.webkitAudioContext)) {
    const AC = window.AudioContext || window.webkitAudioContext;
    audioCtx = new AC({ sampleRate: 48000, latencyHint: 'interactive' });
  }
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  if (audioCtx && !audioWorkletNode && !audioWorkletLoading && audioCtx.audioWorklet) {
    audioWorkletLoading = true;
    audioCtx.audioWorklet
      .addModule('/audio-worklet.js')
      .then(() => {
        if (!audioCtx) return;
        audioWorkletNode = new AudioWorkletNode(audioCtx, 'pcm-ring-processor', {
          outputChannelCount: [2],
        });
        audioWorkletNode.connect(audioCtx.destination);
      })
      .catch(() => {
        audioWorkletNode = null;
      });
  }
}

function pushStereoFloat(l, r, sampleRate) {
  if (!audioCtx || audioCtx.state !== 'running') return;
  if (audioWorkletNode) {
    audioWorkletNode.port.postMessage({ l, r }, [l.buffer, r.buffer]);
    return;
  }
  const buf = audioCtx.createBuffer(2, l.length, sampleRate);
  buf.copyToChannel(l, 0);
  buf.copyToChannel(r, 1);
  const now = audioCtx.currentTime;
  if (audioNextTime < now || audioNextTime - now > 0.11) {
    audioNextTime = now + 0.025;
  }
  const src = audioCtx.createBufferSource();
  src.buffer = buf;
  src.connect(audioCtx.destination);
  src.start(audioNextTime);
  audioNextTime += buf.duration;
}

function ensureOpusDecoder() {
  if (audioDecoder || typeof window.AudioDecoder !== 'function') return;
  audioDecoder = new AudioDecoder({
    output: (audioData) => {
      try {
        const frames = audioData.numberOfFrames;
        const l = new Float32Array(frames);
        const r = new Float32Array(frames);
        if (audioData.format && audioData.format.endsWith('-planar')) {
          audioData.copyTo(l, { planeIndex: 0, format: 'f32-planar' });
          audioData.copyTo(r, { planeIndex: audioData.numberOfChannels > 1 ? 1 : 0, format: 'f32-planar' });
        } else {
          const interleaved = new Float32Array(frames * audioData.numberOfChannels);
          audioData.copyTo(interleaved, { planeIndex: 0, format: 'f32' });
          const ch = audioData.numberOfChannels;
          for (let i = 0; i < frames; i++) {
            l[i] = interleaved[i * ch];
            r[i] = ch > 1 ? interleaved[i * ch + 1] : l[i];
          }
        }
        pushStereoFloat(l, r, audioData.sampleRate || 48000);
      } finally {
        audioData.close();
      }
    },
    error: (err) => {
      console.warn('[stream] AudioDecoder error:', err);
      audioDecoder = null;
    },
  });
  audioDecoder.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 2 });
}

function handleAudioPacket(view) {
  if (audioMuted || view.byteLength <= 2) return;
  ensureAudio();
  if (!audioCtx || audioCtx.state !== 'running') return;

  const codec = view.getUint8(1);
  if (codec === 0x01) {
    // Compressed Opus 48kHz stereo frame
    ensureOpusDecoder();
    if (!audioDecoder || audioDecoder.state !== 'configured') return;
    const opusBytes = new Uint8Array(view.buffer, view.byteOffset + 2, view.byteLength - 2);
    audioDecoder.decode(
      new EncodedAudioChunk({
        type: 'key',
        timestamp: opusTimestampUs,
        data: opusBytes,
      }),
    );
    opusTimestampUs += 10000;
    return;
  }

  // Raw PCM fallback (codec === 0x00)
  if (view.byteLength <= 8) return;
  const sampleRate = view.getInt32(2, false);
  const channels = view.getInt16(6, false);
  const pcmBytes = view.byteLength - 8;
  const frameCount = Math.floor(pcmBytes / (2 * channels));
  if (frameCount <= 0) return;

  const l = new Float32Array(frameCount);
  const r = new Float32Array(frameCount);
  let off = 8;
  for (let i = 0; i < frameCount; i++) {
    l[i] = view.getInt16(off, true) / 32768;
    off += 2;
    r[i] = channels > 1 ? view.getInt16(off, true) / 32768 : l[i];
    if (channels > 1) off += 2;
  }
  pushStereoFloat(l, r, sampleRate);
}

// ---- Video Decoding (WebCodecs + MSE fMP4) --------------------------------------------------

function showFirstFrame() {
  if (firstFrameShown) return;
  firstFrameShown = true;
  loadingEl.style.display = 'none';
  viewportEl.style.display = 'flex';
  updateClickHint();
}

function initWebCodecs(codec, isHevc) {
  if (videoDecoder) {
    try { videoDecoder.close(); } catch {}
    videoDecoder = null;
  }
  canvasEl.width = streamWidth;
  canvasEl.height = streamHeight;
  canvasEl.style.display = 'block';
  videoEl.style.display = 'none';
  decoderMode = isHevc ? 'WebCodecs HEVC' : 'WebCodecs H.264';

  videoDecoder = new VideoDecoder({
    output: (frame) => {
      if (canvasEl.width !== frame.displayWidth || canvasEl.height !== frame.displayHeight) {
        canvasEl.width = frame.displayWidth;
        canvasEl.height = frame.displayHeight;
      }
      ctx2d.drawImage(frame, 0, 0);
      frame.close();
      framesThisSec++;
      showFirstFrame();
    },
    error: (err) => {
      console.warn('[stream] WebCodecs error, requesting keyframe:', err);
      wcConfigured = false;
      sendJson({ type: 'keyframe' });
    },
  });
  videoDecoder.configure({ codec, optimizeForLatency: true, hardwareAcceleration: 'prefer-hardware' });
  wcConfigured = true;
  wcConfiguredHevc = isHevc;
}

function feedWebCodecs(annexB, isKeyframe, isHevc) {
  if (!wcConfigured || wcConfiguredHevc !== isHevc) {
    if (!isKeyframe) return;
    if (isHevc) {
      initWebCodecs('hvc1.1.6.L93.B0', true);
    } else {
      const nals = splitAnnexBNals(annexB);
      const sps = nals.find((n) => (n[0] & 0x1f) === 7);
      if (!sps) return;
      const hex = (b) => b.toString(16).padStart(2, '0').toUpperCase();
      const codec = sps.length >= 4 ? `avc1.${hex(sps[1])}${hex(sps[2])}${hex(sps[3])}` : 'avc1.42E01F';
      initWebCodecs(codec, false);
    }
  }
  if (!videoDecoder || videoDecoder.state !== 'configured') return;
  if (videoDecoder.decodeQueueSize > 3 && !isKeyframe) return;

  const chunk = new EncodedVideoChunk({
    type: isKeyframe ? 'key' : 'delta',
    timestamp: wcTimestamp,
    data: annexB,
  });
  wcTimestamp += Math.round(1_000_000 / Math.max(30, streamFps));
  videoDecoder.decode(chunk);
}

function flushMseQueue() {
  if (!sourceBuffer || sourceBuffer.updating || mseQueue.length === 0) return;
  try {
    const seg = mseQueue.shift();
    sourceBuffer.appendBuffer(seg);
  } catch (e) {
    console.warn('[stream] MSE append failed, resetting:', e);
    resetMse();
    sendJson({ type: 'keyframe' });
  }
}

function initMse(codec, initSegment) {
  canvasEl.style.display = 'none';
  videoEl.style.display = 'block';
  mseCodec = codec;
  mseQueue = [initSegment];
  mediaSource = new MediaSource();
  videoEl.src = URL.createObjectURL(mediaSource);

  mediaSource.addEventListener('sourceopen', () => {
    const mime = `video/mp4; codecs="${mseCodec}"`;
    if (!MediaSource.isTypeSupported(mime)) {
      console.error('[stream] MSE codec unsupported:', mime);
      return;
    }
    sourceBuffer = mediaSource.addSourceBuffer(mime);
    sourceBuffer.mode = 'segments';
    sourceBuffer.addEventListener('updateend', () => {
      // Smooth live-edge tracking (gentle 1.05x catchup, hard snap only if >220ms behind)
      try {
        if (videoEl.buffered.length > 0) {
          const end = videoEl.buffered.end(videoEl.buffered.length - 1);
          const start = videoEl.buffered.start(0);
          if (videoEl.paused) videoEl.play().catch(() => {});
          const lag = end - videoEl.currentTime;
          if (lag > 0.22) {
            videoEl.currentTime = Math.max(start, end - 0.03);
            videoEl.playbackRate = 1.0;
          } else if (lag > 0.07) {
            videoEl.playbackRate = 1.05;
          } else {
            videoEl.playbackRate = 1.0;
          }
          // Prune old buffered video beyond 4 seconds to keep RAM tiny
          if (end - start > 6 && !sourceBuffer.updating) {
            sourceBuffer.remove(start, end - 2.0);
            return;
          }
        }
      } catch {}
      flushMseQueue();
    });
    flushMseQueue();
  });
  mseStarted = true;
}

function resetMse() {
  mseStarted = false;
  mseQueue = [];
  sourceBuffer = null;
  if (mediaSource && videoEl.src) {
    try { URL.revokeObjectURL(videoEl.src); } catch {}
  }
  mediaSource = null;
  fmp4Muxer = new Fmp4Muxer(streamWidth, streamHeight, 60);
}

function feedMse(annexB, isKeyframe) {
  if (!fmp4Muxer) fmp4Muxer = new Fmp4Muxer(streamWidth, streamHeight, 60);
  const res = fmp4Muxer.pushAnnexB(annexB, isKeyframe);
  if (!res) return;
  framesThisSec++;
  showFirstFrame();
  if (!mseStarted && res.initSegment) {
    initMse(res.codec, res.initSegment);
  }
  if (mseQueue.length > 15 && !isKeyframe) return;
  mseQueue.push(res.mediaSegment);
  flushMseQueue();
}

function handleVideoPacket(bytes) {
  if (bytes.length <= 12) return;
  const isKeyframe = (bytes[1] & 1) !== 0;
  const isHevc = (bytes[1] & 2) !== 0;
  // bytes[2..5]=echoSeq, [6..7]=captureUs, [8..9]=encodeUs, [10..11]=inputWaitUs
  const annexB = bytes.subarray(12);
  bytesThisSec += annexB.length;
  if (useWebCodecs) {
    feedWebCodecs(annexB, isKeyframe, isHevc);
  } else {
    feedMse(annexB, isKeyframe);
  }
}

function handleIncomingVideoBytes(bytes) {
  if (bytes.length < 2) return;
  if (bytes[0] === PKT_VIDEO_H264) {
    handleVideoPacket(bytes);
  } else if (bytes[0] === PKT_VIDEO_CHUNK) {
    const flags = bytes[1];
    const part = bytes.subarray(2);
    if (flags & 1) {
      videoChunkParts = [part];
      videoChunkLen = part.length;
    } else if (videoChunkParts.length > 0) {
      videoChunkParts.push(part);
      videoChunkLen += part.length;
    }
    if ((flags & 2) && videoChunkParts.length > 0) {
      const full = new Uint8Array(videoChunkLen);
      let off = 0;
      for (const p of videoChunkParts) {
        full.set(p, off);
        off += p.length;
      }
      videoChunkParts = [];
      videoChunkLen = 0;
      if (full.length > 12 && full[0] === PKT_VIDEO_H264) {
        handleVideoPacket(full);
      }
    }
  }
}

// ---- Outbound Binary Input Helpers ----------------------------------------------------------

function sendJson(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}

function sendBinary(buf) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(buf);
}

function sendFastInput(buf) {
  if (dcInput && dcInput.readyState === 'open') {
    try { dcInput.send(buf); return; } catch {}
  }
  sendBinary(buf);
}

// Compact binary input encoders (3.4x - 5x smaller than float64/int32 packets)
function clampI16(v) {
  return Math.max(-32768, Math.min(32767, Math.round(v)));
}

function sendMouseDelta(dx, dy) {
  const ab = new ArrayBuffer(5);
  const dv = new DataView(ab);
  dv.setUint8(0, PKT_MOUSE_DELTA);
  dv.setInt16(1, clampI16(dx * 16), false);
  dv.setInt16(3, clampI16(dy * 16), false);
  sendFastInput(ab);
}

function sendMouseAbs(nx, ny) {
  const ab = new ArrayBuffer(5);
  const dv = new DataView(ab);
  dv.setUint8(0, PKT_MOUSE_ABS);
  dv.setUint16(1, Math.round(Math.max(0, Math.min(1, nx)) * 65535), false);
  dv.setUint16(3, Math.round(Math.max(0, Math.min(1, ny)) * 65535), false);
  sendFastInput(ab);
}

function sendMouseBtn(button, action, mods) {
  const ab = new Uint8Array(2);
  ab[0] = PKT_MOUSE_BTN;
  ab[1] = (button & 7) | ((action & 1) << 3) | ((mods & 15) << 4);
  sendBinary(ab);
}

function sendScroll(dx, dy) {
  const ab = new ArrayBuffer(5);
  const dv = new DataView(ab);
  dv.setUint8(0, PKT_MOUSE_SCROLL);
  dv.setInt16(1, clampI16(dx * 16), false);
  dv.setInt16(3, clampI16(dy * 16), false);
  sendBinary(ab);
}

function sendKey(glfwKey, action, mods) {
  const ab = new ArrayBuffer(4);
  const dv = new DataView(ab);
  dv.setUint8(0, PKT_KEY);
  dv.setUint16(1, glfwKey & 0xffff, false);
  dv.setUint8(3, (action & 3) | ((mods & 15) << 2));
  sendBinary(ab);
}

function sendChar(codepoint) {
  const ab = new ArrayBuffer(5);
  const dv = new DataView(ab);
  dv.setUint8(0, PKT_CHAR);
  dv.setUint32(1, codepoint >>> 0, false);
  sendBinary(ab);
}

function getMods(e) {
  return (e.shiftKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.altKey ? 4 : 0) | (e.metaKey ? 8 : 0);
}

function mapMouseBtn(jsBtn) {
  // JS: 0=left, 1=middle, 2=right -> GLFW: 0=left, 1=right, 2=middle
  if (jsBtn === 0) return 0;
  if (jsBtn === 2) return 1;
  if (jsBtn === 1) return 2;
  return jsBtn;
}

function activeMediaEl() {
  return useWebCodecs ? canvasEl : videoEl;
}

function computeNormalizedVideoCoords(e) {
  const el = activeMediaEl();
  const rect = el.getBoundingClientRect();
  const aspect = streamWidth / streamHeight;
  let drawW = rect.width;
  let drawH = rect.height;
  let offX = rect.left;
  let offY = rect.top;
  if (rect.width / rect.height > aspect) {
    drawW = rect.height * aspect;
    offX = rect.left + (rect.width - drawW) / 2;
  } else {
    drawH = rect.width / aspect;
    offY = rect.top + (rect.height - drawH) / 2;
  }
  return {
    nx: (e.clientX - offX) / Math.max(1, drawW),
    ny: (e.clientY - offY) / Math.max(1, drawH),
  };
}

function isPointerLocked() {
  return document.pointerLockElement === viewportEl || document.pointerLockElement === canvasEl || document.pointerLockElement === videoEl;
}

function updateClickHint() {
  const locked = isPointerLocked();
  document.body.classList.toggle('pointer-locked', locked);
  clickHintEl.style.display = playing && firstFrameShown && mcCursorLocked && !locked ? 'block' : 'none';
}

// ---- Pointer & Keyboard Listeners -----------------------------------------------------------

document.addEventListener('pointerlockchange', () => {
  updateClickHint();
  if (!isPointerLocked() && playing && mcCursorLocked) {
    // User pressed Esc to exit browser pointer lock -> send Esc to Minecraft so Pause menu opens cleanly
    sendJson({ type: 'release_all' });
    sendKey(256, 1, 0);
    sendKey(256, 0, 0);
  }
});

viewportEl.addEventListener('contextmenu', (e) => e.preventDefault());

viewportEl.addEventListener('mousedown', (e) => {
  if (!playing || e.target.closest('#topbar')) return;
  ensureAudio();
  if (mcCursorLocked && !isPointerLocked()) {
    viewportEl.requestPointerLock?.();
    sendJson({ type: 'grab_mouse' });
    return;
  }
  if (!mcCursorLocked) {
    const { nx, ny } = computeNormalizedVideoCoords(e);
    sendMouseAbs(nx, ny);
  }
  sendMouseBtn(mapMouseBtn(e.button), 1, getMods(e));
});

window.addEventListener('mouseup', (e) => {
  if (!playing) return;
  if (!mcCursorLocked && e.target.closest('#topbar')) return;
  sendMouseBtn(mapMouseBtn(e.button), 0, getMods(e));
});

window.addEventListener('mousemove', (e) => {
  if (!playing) return;
  if (isPointerLocked()) {
    if (e.movementX !== 0 || e.movementY !== 0) {
      // Zero-delay immediate mouse delta delivery (no rAF frame wait!)
      sendMouseDelta(e.movementX, e.movementY);
    }
  } else if (!mcCursorLocked) {
    const { nx, ny } = computeNormalizedVideoCoords(e);
    sendMouseAbs(nx, ny);
  }
});

viewportEl.addEventListener(
  'wheel',
  (e) => {
    if (!playing) return;
    e.preventDefault();
    const dy = e.deltaY > 0 ? -1 : e.deltaY < 0 ? 1 : 0;
    const dx = e.deltaX > 0 ? -1 : e.deltaX < 0 ? 1 : 0;
    sendScroll(dx, dy);
  },
  { passive: false },
);

window.addEventListener('keydown', (e) => {
  if (!playing) return;
  const glfw = CODE_TO_GLFW[e.code];
  if (!glfw) return;
  if (['Tab', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'F3', 'F5', 'Backspace', 'Slash'].includes(e.code)) {
    e.preventDefault();
  }
  sendKey(glfw, e.repeat ? 2 : 1, getMods(e));
  if (e.key && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
    sendChar(e.key.codePointAt(0), getMods(e));
  }
});

window.addEventListener('keyup', (e) => {
  if (!playing) return;
  const glfw = CODE_TO_GLFW[e.code];
  if (!glfw) return;
  sendKey(glfw, 0, getMods(e));
});

window.addEventListener('blur', () => {
  if (playing) sendJson({ type: 'release_all' });
});

// ---- Session Lifecycle & UI Controls --------------------------------------------------------

function closeRtc() {
  dcVideo = null;
  dcAudio = null;
  dcInput = null;
  videoChunkParts = [];
  videoChunkLen = 0;
  if (rtcPc) {
    try { rtcPc.close(); } catch {}
    rtcPc = null;
  }
}

async function startRtc() {
  if (typeof window.RTCPeerConnection !== 'function') return;
  closeRtc();
  try {
    const pc = new RTCPeerConnection({ iceServers: [] });
    rtcPc = pc;

    const vid = pc.createDataChannel('video', { ordered: true });
    vid.binaryType = 'arraybuffer';
    vid.onmessage = (ev) => {
      if (ev.data instanceof ArrayBuffer) handleIncomingVideoBytes(new Uint8Array(ev.data));
    };
    dcVideo = vid;

    const aud = pc.createDataChannel('audio', { ordered: false, maxRetransmits: 0 });
    aud.binaryType = 'arraybuffer';
    aud.onmessage = (ev) => {
      if (ev.data instanceof ArrayBuffer) handleAudioPacket(new DataView(ev.data));
    };
    dcAudio = aud;

    const inp = pc.createDataChannel('input', { ordered: false, maxRetransmits: 0 });
    inp.binaryType = 'arraybuffer';
    inp.onmessage = (ev) => {
      if (ev.data instanceof ArrayBuffer && ev.data.byteLength >= 9) {
        const dv = new DataView(ev.data);
        if (dv.getUint8(0) === PKT_UDP_PING) {
          lastRttMs = performance.now() - dv.getFloat64(1, false);
        }
      }
    };
    dcInput = inp;

    pc.onicecandidate = (ev) => {
      if (ev.candidate && rtcPc === pc) {
        sendJson({ type: 'rtc_ice', candidate: ev.candidate.toJSON() });
      }
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    if (rtcPc === pc) {
      sendJson({ type: 'rtc_offer', sdp: offer.sdp });
    }
  } catch (err) {
    console.warn('[stream] WebRTC UDP setup failed, staying on WebSocket:', err);
    closeRtc();
  }
}

function stopSession(errorMsg) {
  playing = false;
  firstFrameShown = false;
  mcCursorLocked = false;
  document.exitPointerLock?.();
  document.body.classList.remove('pointer-locked');
  closeRtc();
  if (ws) {
    try { ws.close(); } catch {}
    ws = null;
  }
  if (videoDecoder) {
    try { videoDecoder.close(); } catch {}
    videoDecoder = null;
    wcConfigured = false;
  }
  if (audioDecoder) {
    try { audioDecoder.close(); } catch {}
    audioDecoder = null;
  }
  resetMse();
  loadingEl.style.display = 'none';
  viewportEl.style.display = 'none';
  lobbyEl.style.display = 'flex';
  joinErrorEl.textContent = errorMsg || '';
  refreshServerInfo();
}

function startSession(username) {
  ensureAudio();
  joinErrorEl.textContent = '';
  lobbyEl.style.display = 'none';
  loadingEl.style.display = 'flex';
  loadingTitleEl.textContent = 'Starting RowdyCraft...';
  loadingDetailEl.textContent = 'Getting your client ready';
  firstFrameShown = false;
  playing = true;
  wcConfigured = false;
  resetMse();

  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${proto}//${location.host}/ws`);
  ws.binaryType = 'arraybuffer';

  ws.addEventListener('open', () => {
    ws.send(JSON.stringify({ type: 'start', username, codec: supportsHevcWebCodecs ? 'hevc' : 'h264' }));
    startRtc();
  });

  ws.addEventListener('message', (ev) => {
    if (ev.data instanceof ArrayBuffer) {
      const bytes = new Uint8Array(ev.data);
      if (bytes.length < 2) return;
      if (bytes[0] === PKT_VIDEO_H264 || bytes[0] === PKT_VIDEO_CHUNK) {
        handleIncomingVideoBytes(bytes);
      } else if (bytes[0] === PKT_AUDIO_PCM) {
        handleAudioPacket(new DataView(ev.data));
      }
      return;
    }

    let msg;
    try {
      msg = JSON.parse(String(ev.data));
    } catch {
      return;
    }

    if (msg.type === 'pong' && typeof msg.t === 'number') {
      lastRttMs = performance.now() - msg.t;
    } else if (msg.type === 'rtc_answer' && rtcPc && typeof msg.sdp === 'string') {
      rtcPc.setRemoteDescription({ type: 'answer', sdp: msg.sdp }).catch(() => {});
    } else if (msg.type === 'rtc_ice' && rtcPc && msg.candidate) {
      rtcPc.addIceCandidate(msg.candidate).catch(() => {});
    } else if (msg.type === 'status') {
      loadingTitleEl.textContent = msg.stage === 'streaming' ? 'Joining the server...' : 'Starting RowdyCraft...';
      loadingDetailEl.textContent = msg.detail || '';
      if (msg.username) statUserEl.textContent = msg.username;
    } else if (msg.type === 'ready') {
      streamWidth = msg.width || 1280;
      streamHeight = msg.height || 720;
      if (msg.fps) streamFps = msg.fps;
      if (msg.username) statUserEl.textContent = msg.username;
    } else if (msg.type === 'cursor') {
      mcCursorLocked = Boolean(msg.locked);
      if (!mcCursorLocked && isPointerLocked()) {
        document.exitPointerLock?.();
      }
      updateClickHint();
    } else if (msg.type === 'error') {
      stopSession(msg.message);
    }
  });

  ws.addEventListener('close', () => {
    if (playing) stopSession();
  });
}

document.getElementById('join-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = usernameInput.value.trim() || 'Player';
  localStorage.setItem('csmc_username', name);
  startSession(name);
});

document.getElementById('cancel-btn').addEventListener('click', () => stopSession());
btnLeave.addEventListener('click', () => stopSession());

btnAudio.addEventListener('click', () => {
  audioMuted = !audioMuted;
  btnAudio.textContent = audioMuted ? '🔇 Muted' : '🔊 Sound On';
  if (!audioMuted) ensureAudio();
});

btnFullscreen.addEventListener('click', () => {
  if (!document.fullscreenElement) {
    viewportEl.requestFullscreen?.().catch(() => {});
  } else {
    document.exitFullscreen?.().catch(() => {});
  }
});
