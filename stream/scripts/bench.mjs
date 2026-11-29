#!/usr/bin/env node
/**
 * Comprehensive Input-to-Photon & Byte-Accounting Benchmark for CSMC Native Cloud Stream.
 *
 * Tracks:
 * - True end-to-end Input-to-Frame Latency (p50 / p95 / p99 ms) via in-band echoed input probes
 * - Exact server stage breakdown: inputWait (ms), glReadPixels capture (ms), VideoToolbox encode (ms), network RTT (ms)
 * - Exact bandwidth split: Video KB/s, Audio KB/s, Input KB/s, Total KB/s
 * - Smoothness/jitter: FPS, Video inter-frame p50/p95/p99 (ms), Audio p95 (ms)
 *
 * Usage: node stream/scripts/bench.mjs [wsUrl=wss://ians-mac-studio.tail0047af.ts.net:3443/ws] [players=1] [durationSec=12] [codec=hevc] [transport=webrtc|ws]
 */
import nodeDataChannel from 'node-datachannel';

const { PeerConnection, setSctpSettings } = nodeDataChannel;
setSctpSettings({
  delayedSackTime: 1,
  minRetransmitTimeout: 45,
  initialRetransmitTimeout: 100,
  initialCongestionWindow: 32,
  maxBurst: 32,
  congestionControlModule: 3,
});

const RAW_TARGET = process.argv[2] || 'wss://ians-mac-studio.tail0047af.ts.net:3443/ws';
const WS_URL = RAW_TARGET.startsWith('ws://') || RAW_TARGET.startsWith('wss://') ? RAW_TARGET : `ws://${RAW_TARGET}/ws`;
const PLAYERS = Math.max(1, Number(process.argv[3] || 1));
const DURATION_S = Math.max(5, Number(process.argv[4] || 12));
const CODEC = process.argv[5] || 'hevc10';
const TRANSPORT = (process.argv[6] || 'webrtc').toLowerCase();

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
  return sorted[idx];
}

function runClient(idx) {
  return new Promise((resolve) => {
    const name = `BenchP${idx + 1}`;
    const t0 = performance.now();
    const ws = new WebSocket(WS_URL);
    ws.binaryType = 'arraybuffer';

    let ttffMs = null;
    let ttiwMs = null;
    let steadyStart = null;
    let lastVideoAt = null;
    let lastAudioAt = null;

    const videoDeltas = [];
    const audioDeltas = [];
    const e2eLatencies = [];
    const captureMsList = [];
    const encodeMsList = [];
    const inputWaitMsList = [];
    const rttList = [];

    const probeSentAt = new Map();
    let probeSeq = 1;

    let videoFrames = 0;
    let steadyFrames = 0;
    let steadyVideoBytes = 0;
    let steadyAudioBytes = 0;
    let steadyInputBytes = 0;
    let keyframes = 0;
    let keyBytes = 0;
    let audioPackets = 0;
    let error = null;

    let inputTimer = null;
    let pingTimer = null;
    let stopTimer = null;
    let pc = null;
    let dcVideo = null;
    let dcAudio = null;
    let dcInput = null;
    let udpActive = false;
    let chunkParts = [];
    let chunkLen = 0;

    const handleVideoFrame = (b, now) => {
      if (b.length <= 12) return;
      const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
      videoFrames++;
      const isKey = (b[1] & 1) !== 0;
      const echoSeq = dv.getUint32(2, false);
      const capUs = dv.getUint16(6, false);
      const encUs = dv.getUint16(8, false);
      const waitUs = dv.getUint16(10, false);

      if (isKey) {
        keyframes++;
        keyBytes += b.length - 12;
      }
      if (ttffMs === null) ttffMs = now - t0;

      if (steadyStart !== null) {
        steadyFrames++;
        steadyVideoBytes += b.length;
        if (lastVideoAt !== null) videoDeltas.push(now - lastVideoAt);
        lastVideoAt = now;
        captureMsList.push(capUs / 1000);
        encodeMsList.push(encUs / 1000);
        if (echoSeq !== 0) {
          const sentAt = probeSentAt.get(echoSeq);
          if (sentAt !== undefined) {
            e2eLatencies.push(now - sentAt);
            probeSentAt.delete(echoSeq);
            inputWaitMsList.push(waitUs / 1000);
          }
        }
      }
    };

    const handleVideoPayload = (b, now) => {
      if (b.length < 2) return;
      if (b[0] === 0x01) {
        handleVideoFrame(b, now);
      } else if (b[0] === 0x05) {
        const flags = b[1];
        const part = b.subarray(2);
        if (flags & 1) {
          chunkParts = [part];
          chunkLen = part.length;
        } else if (chunkParts.length > 0) {
          chunkParts.push(part);
          chunkLen += part.length;
        }
        if ((flags & 2) && chunkParts.length > 0) {
          const full = new Uint8Array(chunkLen);
          let off = 0;
          for (const p of chunkParts) { full.set(p, off); off += p.length; }
          chunkParts = [];
          chunkLen = 0;
          if (full.length > 12 && full[0] === 0x01) handleVideoFrame(full, now);
        }
      }
    };

    const handleAudioPayload = (b, now) => {
      if (b.length < 2 || b[0] !== 0x02) return;
      audioPackets++;
      if (steadyStart !== null) {
        steadyAudioBytes += b.length;
        if (lastAudioAt !== null) audioDeltas.push(now - lastAudioAt);
        lastAudioAt = now;
      }
    };

    const finish = () => {
      if (inputTimer) clearInterval(inputTimer);
      if (pingTimer) clearInterval(pingTimer);
      if (stopTimer) clearTimeout(stopTimer);
      try { pc?.close(); } catch {}
      try { ws.close(); } catch {}
      const steadySec = steadyStart ? Math.max(0.1, (performance.now() - steadyStart) / 1000) : 0;
      for (const a of [videoDeltas, audioDeltas, e2eLatencies, captureMsList, encodeMsList, inputWaitMsList, rttList]) {
        a.sort((x, y) => x - y);
      }
      const videoKBps = steadySec > 0 ? steadyVideoBytes / steadySec / 1024 : 0;
      const audioKBps = steadySec > 0 ? steadyAudioBytes / steadySec / 1024 : 0;
      const inputKBps = steadySec > 0 ? steadyInputBytes / steadySec / 1024 : 0;
      resolve({
        name,
        udp: udpActive,
        error,
        ttffMs: ttffMs !== null ? Math.round(ttffMs) : null,
        ttiwMs: ttiwMs !== null ? Math.round(ttiwMs) : null,
        fps: steadySec > 0 ? Number((steadyFrames / steadySec).toFixed(1)) : 0,
        e2eP50: Number(percentile(e2eLatencies, 0.5).toFixed(1)),
        e2eP95: Number(percentile(e2eLatencies, 0.95).toFixed(1)),
        e2eP99: Number(percentile(e2eLatencies, 0.99).toFixed(1)),
        rttP50: Number(percentile(rttList, 0.5).toFixed(1)),
        inWaitP50: Number(percentile(inputWaitMsList, 0.5).toFixed(1)),
        capP50: Number(percentile(captureMsList, 0.5).toFixed(2)),
        encP50: Number(percentile(encodeMsList, 0.5).toFixed(2)),
        vidP95: Number(percentile(videoDeltas, 0.95).toFixed(1)),
        vidP99: Number(percentile(videoDeltas, 0.99).toFixed(1)),
        audP95: Number(percentile(audioDeltas, 0.95).toFixed(1)),
        vidKBps: Number(videoKBps.toFixed(1)),
        audKBps: Number(audioKBps.toFixed(1)),
        inKBps: Number(inputKBps.toFixed(2)),
        totKBps: Number((videoKBps + audioKBps + inputKBps).toFixed(1)),
        avgKeyKB: keyframes > 0 ? Number((keyBytes / keyframes / 1024).toFixed(1)) : 0,
      });
    };

    const hardTimeout = setTimeout(() => {
      if (!error && videoFrames === 0) error = 'timeout_no_frames';
      finish();
    }, (DURATION_S + 25) * 1000);

    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({ type: 'start', username: name, codec: CODEC }));
      if (TRANSPORT === 'webrtc') {
        try {
          pc = new PeerConnection(`bench-${idx}`, { iceServers: [] });
          pc.onLocalDescription((sdp, type) => {
            if (type === 'offer' && ws.readyState === 1) {
              ws.send(JSON.stringify({ type: 'rtc_offer', sdp }));
            }
          });
          pc.onLocalCandidate((cand, mid) => {
            if (cand && ws.readyState === 1) {
              let clean = cand.startsWith('a=') ? cand.slice(2) : cand;
              const parts = clean.split(' ');
              const isOverlay = parts.length >= 5 && (parts[4].startsWith('fd7a:115c:a1e0:') || /^100\.(6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])\./.test(parts[4]));
              if (isOverlay) {
                parts[3] = '100000000';
                clean = parts.join(' ');
                setTimeout(() => {
                  if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'rtc_ice', candidate: { candidate: clean, sdpMid: mid || '0', sdpMLineIndex: 0 } }));
                }, 60);
              } else {
                ws.send(JSON.stringify({ type: 'rtc_ice', candidate: { candidate: clean, sdpMid: mid || '0', sdpMLineIndex: 0 } }));
              }
            }
          });
          dcVideo = pc.createDataChannel('video', { unordered: false });
          dcVideo.onOpen(() => { udpActive = true; });
          dcVideo.onMessage((raw) => {
            const b = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
            handleVideoPayload(b, performance.now());
          });
          dcAudio = pc.createDataChannel('audio', { unordered: true, maxRetransmits: 0 });
          dcAudio.onMessage((raw) => {
            const b = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
            handleAudioPayload(b, performance.now());
          });
          dcInput = pc.createDataChannel('input', { unordered: true, maxRetransmits: 0 });
          dcInput.onMessage((raw) => {
            const now = performance.now();
            const b = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
            if (b.length >= 9 && b[0] === 0x1f) {
              const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
              rttList.push(now - dv.getFloat64(1, false));
            }
          });
        } catch (e) {
          console.error(`[bench] rtc init failed:`, e);
        }
      }
    });

    ws.addEventListener('message', (ev) => {
      const now = performance.now();
      if (ev.data instanceof ArrayBuffer) {
        const b = new Uint8Array(ev.data);
        if (b[0] === 0x01 || b[0] === 0x05) {
          handleVideoPayload(b, now);
        } else if (b[0] === 0x02) {
          handleAudioPayload(b, now);
        }
      } else {
        const msg = JSON.parse(String(ev.data));
        if (msg.type === 'pong' && typeof msg.t === 'number') {
          rttList.push(now - msg.t);
        } else if (msg.type === 'rtc_answer' && pc && typeof msg.sdp === 'string') {
          try { pc.setRemoteDescription(msg.sdp, 'answer'); } catch {}
        } else if (msg.type === 'rtc_ice' && pc && msg.candidate) {
          const candStr = typeof msg.candidate === 'string' ? msg.candidate : msg.candidate.candidate;
          const midStr = (typeof msg.candidate === 'object' && msg.candidate.sdpMid) ? String(msg.candidate.sdpMid) : '0';
          if (candStr) { try { pc.addRemoteCandidate(candStr, midStr); } catch {} }
        } else if (msg.type === 'cursor' && msg.locked && ttiwMs === null) {
          ttiwMs = now - t0;
          steadyStart = now;

          // Measure RTT every 250ms (over UDP DataChannel if active, else WS)
          pingTimer = setInterval(() => {
            if (dcInput && dcInput.isOpen()) {
              const ab = Buffer.allocUnsafe(9);
              ab[0] = 0x1f;
              ab.writeDoubleBE(performance.now(), 1);
              try { dcInput.sendMessageBinary(ab); return; } catch {}
            }
            if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'ping', t: performance.now() }));
          }, 250);

          const sendInputBuf = (buf) => {
            if (dcInput && dcInput.isOpen()) {
              try { dcInput.sendMessageBinary(buf); return; } catch {}
            }
            if (ws.readyState === 1) ws.send(buf);
          };

          // Simulate active FPS aiming (125Hz compact 5-byte mouse deltas + 30Hz input probes)
          let tick = 0;
          inputTimer = setInterval(() => {
            if (ws.readyState !== 1) return;
            const ab = Buffer.allocUnsafe(5);
            ab[0] = 0x10;
            ab.writeInt16BE(Math.round(Math.sin(tick * 0.08) * 7.0 * 16), 1);
            ab.writeInt16BE(Math.round(Math.cos(tick * 0.06) * 1.5 * 16), 3);
            sendInputBuf(ab);
            steadyInputBytes += ab.length;

            if (tick % 4 === 0) {
              const seq = probeSeq++;
              probeSentAt.set(seq, performance.now());
              if (probeSentAt.size > 200) {
                const firstKey = probeSentAt.keys().next().value;
                probeSentAt.delete(firstKey);
              }
              const pb = Buffer.allocUnsafe(5);
              pb[0] = 0x1c;
              pb.writeUInt32BE(seq, 1);
              sendInputBuf(pb);
            }
            tick++;
          }, 8);

          stopTimer = setTimeout(() => {
            clearTimeout(hardTimeout);
            finish();
          }, DURATION_S * 1000);
        } else if (msg.type === 'error') {
          error = msg.message;
          clearTimeout(hardTimeout);
          finish();
        }
      }
    });

    ws.addEventListener('error', (e) => {
      error = String(e.message || 'ws_error');
      clearTimeout(hardTimeout);
      finish();
    });
  });
}

console.log(`[bench] Target=${WS_URL} players=${PLAYERS} duration=${DURATION_S}s codec=${CODEC} transport=${TRANSPORT}`);
const promises = [];
for (let i = 0; i < PLAYERS; i++) {
  promises.push(new Promise((r) => setTimeout(() => r(runClient(i)), i * 120)));
}
const results = await Promise.all(promises);
console.table(results);

const ok = results.filter((r) => !r.error && r.fps > 0);
const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
console.log(
  JSON.stringify(
    {
      summary: {
        ok: `${ok.length}/${PLAYERS}`,
        udpPlayers: ok.filter((r) => r.udp).length,
        avgFps: Number(avg(ok.map((r) => r.fps)).toFixed(1)),
        e2eP50Ms: Number(avg(ok.map((r) => r.e2eP50)).toFixed(1)),
        e2eP95Ms: Number(Math.max(...ok.map((r) => r.e2eP95), 0).toFixed(1)),
        e2eP99Ms: Number(Math.max(...ok.map((r) => r.e2eP99), 0).toFixed(1)),
        rttP50Ms: Number(avg(ok.map((r) => r.rttP50)).toFixed(1)),
        inWaitP50Ms: Number(avg(ok.map((r) => r.inWaitP50)).toFixed(1)),
        capP50Ms: Number(avg(ok.map((r) => r.capP50)).toFixed(2)),
        encP50Ms: Number(avg(ok.map((r) => r.encP50)).toFixed(2)),
        vidP95Ms: Number(Math.max(...ok.map((r) => r.vidP95), 0).toFixed(1)),
        vidP99Ms: Number(Math.max(...ok.map((r) => r.vidP99), 0).toFixed(1)),
        audP95Ms: Number(Math.max(...ok.map((r) => r.audP95), 0).toFixed(1)),
        vidKBpsPerPlayer: Number(avg(ok.map((r) => r.vidKBps)).toFixed(1)),
        audKBpsPerPlayer: Number(avg(ok.map((r) => r.audKBps)).toFixed(1)),
        inKBpsPerPlayer: Number(avg(ok.map((r) => r.inKBps)).toFixed(2)),
        totKBpsPerPlayer: Number(avg(ok.map((r) => r.totKBps)).toFixed(1)),
        avgKeyKB: Number(avg(ok.map((r) => r.avgKeyKB)).toFixed(1)),
      },
    },
    null,
    2,
  ),
);
process.exit(0);
