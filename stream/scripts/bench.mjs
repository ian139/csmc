#!/usr/bin/env node
/**
 * Reproducible N-player benchmark harness for CSMC Native Cloud Stream.
 * Measures:
 * - Time-to-first-frame (TTFF) & Time-to-in-world (cursor lock)
 * - Sustained FPS, p50/p95/p99 inter-frame interval (ms)
 * - Video bitrate (Mbps), avg keyframe/delta sizes
 * - Audio packet rate & jitter
 *
 * Usage: node stream/scripts/bench.mjs [host=100.78.133.69:3000] [players=5] [durationSec=15]
 */
const HOST = process.argv[2] || '100.78.133.69:3000';
const PLAYERS = Math.max(1, Number(process.argv[3] || 5));
const DURATION_S = Math.max(5, Number(process.argv[4] || 15));

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
  return sorted[idx];
}

function runClient(idx) {
  return new Promise((resolve) => {
    const name = `BenchP${idx + 1}`;
    const t0 = performance.now();
    const ws = new WebSocket(`ws://${HOST}/ws`);
    ws.binaryType = 'arraybuffer';

    let ttffMs = null;
    let ttiwMs = null;
    let steadyStart = null;
    let lastVideoAt = null;
    let lastAudioAt = null;
    const videoDeltas = [];
    const audioDeltas = [];
    let videoFrames = 0;
    let steadyFrames = 0;
    let steadyBytes = 0;
    let keyframes = 0;
    let keyBytes = 0;
    let audioPackets = 0;
    let error = null;

    let inputTimer = null;
    let stopTimer = null;

    const finish = () => {
      if (inputTimer) clearInterval(inputTimer);
      if (stopTimer) clearTimeout(stopTimer);
      try { ws.close(); } catch {}
      const steadySec = steadyStart ? Math.max(0.1, (performance.now() - steadyStart) / 1000) : 0;
      videoDeltas.sort((a, b) => a - b);
      audioDeltas.sort((a, b) => a - b);
      resolve({
        name,
        error,
        ttffMs: ttffMs !== null ? Math.round(ttffMs) : null,
        ttiwMs: ttiwMs !== null ? Math.round(ttiwMs) : null,
        fps: steadySec > 0 ? Number((steadyFrames / steadySec).toFixed(1)) : 0,
        mbps: steadySec > 0 ? Number(((steadyBytes * 8) / (steadySec * 1_000_000)).toFixed(2)) : 0,
        videoP50Ms: Number(percentile(videoDeltas, 0.5).toFixed(1)),
        videoP95Ms: Number(percentile(videoDeltas, 0.95).toFixed(1)),
        videoP99Ms: Number(percentile(videoDeltas, 0.99).toFixed(1)),
        audioP95Ms: Number(percentile(audioDeltas, 0.95).toFixed(1)),
        keyframes,
        avgKeyKB: keyframes > 0 ? Number((keyBytes / keyframes / 1024).toFixed(1)) : 0,
        videoFrames,
        audioPackets,
      });
    };

    const hardTimeout = setTimeout(() => {
      if (!error && videoFrames === 0) error = 'timeout_no_frames';
      finish();
    }, (DURATION_S + 30) * 1000);

    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({ type: 'start', username: name }));
    });

    ws.addEventListener('message', (ev) => {
      const now = performance.now();
      if (ev.data instanceof ArrayBuffer) {
        const b = new Uint8Array(ev.data);
        if (b[0] === 0x01) {
          videoFrames++;
          const isKey = (b[1] & 1) !== 0;
          if (isKey) {
            keyframes++;
            keyBytes += b.length - 2;
          }
          if (ttffMs === null) {
            ttffMs = now - t0;
          }
          if (steadyStart !== null) {
            steadyFrames++;
            steadyBytes += b.length - 2;
            if (lastVideoAt !== null) videoDeltas.push(now - lastVideoAt);
            lastVideoAt = now;
          }
        } else if (b[0] === 0x02) {
          audioPackets++;
          if (steadyStart !== null) {
            if (lastAudioAt !== null) audioDeltas.push(now - lastAudioAt);
            lastAudioAt = now;
          }
        }
      } else {
        const msg = JSON.parse(String(ev.data));
        if (msg.type === 'cursor' && msg.locked && ttiwMs === null) {
          ttiwMs = now - t0;
          steadyStart = now;
          // Simulate active player camera movement (smooth panning so encoder actually encodes motion!)
          let tick = 0;
          inputTimer = setInterval(() => {
            if (ws.readyState !== 1) return;
            const ab = new ArrayBuffer(17);
            const dv = new DataView(ab);
            dv.setUint8(0, 0x10);
            dv.setFloat64(1, Math.sin(tick * 0.15) * 14.0, false);
            dv.setFloat64(9, Math.cos(tick * 0.12) * 3.0, false);
            ws.send(ab);
            tick++;
          }, 16);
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

console.log(`[bench] Running ${PLAYERS}-player simultaneous active-camera benchmark against ${HOST} for ${DURATION_S}s...`);
// Stagger joins by 150ms to mirror realistic burst load
const promises = [];
for (let i = 0; i < PLAYERS; i++) {
  promises.push(new Promise((r) => setTimeout(() => r(runClient(i)), i * 150)));
}
const results = await Promise.all(promises);
console.table(results);

const ok = results.filter((r) => !r.error && r.fps > 0);
const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
console.log(
  JSON.stringify(
    {
      summary: {
        playersSucceeded: `${ok.length}/${PLAYERS}`,
        avgTtffMs: Math.round(avg(ok.map((r) => r.ttffMs || 0))),
        avgTtiwMs: Math.round(avg(ok.map((r) => r.ttiwMs || 0))),
        avgFps: Number(avg(ok.map((r) => r.fps)).toFixed(1)),
        minFps: ok.length ? Math.min(...ok.map((r) => r.fps)) : 0,
        worstP95Ms: ok.length ? Math.max(...ok.map((r) => r.videoP95Ms)) : 0,
        worstP99Ms: ok.length ? Math.max(...ok.map((r) => r.videoP99Ms)) : 0,
        totalMbps: Number(ok.reduce((a, r) => a + r.mbps, 0).toFixed(2)),
        worstAudioP95Ms: ok.length ? Math.max(...ok.map((r) => r.audioP95Ms)) : 0,
      },
    },
    null,
    2,
  ),
);
