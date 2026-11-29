import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createWebServer } from '../server.mjs';

function waitForMessage(ws, predicate, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMsg);
      reject(new Error('Timed out waiting for WS message'));
    }, timeoutMs);
    const onMsg = (raw) => {
      const msg = JSON.parse(String(raw));
      if (predicate(msg)) {
        clearTimeout(timer);
        ws.off('message', onMsg);
        resolve(msg);
      }
    };
    ws.on('message', onMsg);
  });
}

test('RowdyCraft WebGL server serves UI, Three.js, API, and multi-player WebSocket sessions', async () => {
  const srv = createWebServer({ port: 0, host: '127.0.0.1' });
  await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
  const addr = srv.server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const wsUrl = `ws://127.0.0.1:${addr.port}/ws`;

  try {
    // 1. Verify RowdyCraft static assets & Jersey 10 font & Three.js ESM
    const [indexRes, cssRes, fontRes, threeRes, infoRes, healthRes] = await Promise.all([
      fetch(`${baseUrl}/`),
      fetch(`${baseUrl}/style.css`),
      fetch(`${baseUrl}/fonts/jersey-10.woff2`),
      fetch(`${baseUrl}/vendor/three/build/three.module.js`),
      fetch(`${baseUrl}/api/info`),
      fetch(`${baseUrl}/api/health`),
    ]);
    assert.equal(indexRes.status, 200);
    const html = await indexRes.text();
    assert.ok(html.includes('RowdyCraft') && html.includes('rowdy crew'));
    assert.equal(cssRes.status, 200);
    assert.equal(fontRes.status, 200);
    assert.equal(threeRes.status, 200);

    const info = await infoRes.json();
    assert.equal(info.mode, 'browser-native-webgl');
    assert.equal(info.maps.length, 2);

    const health = await healthRes.json();
    assert.equal(health.ok, true);

    // 2. Connect two concurrent browser players to the Surf Course
    const ws1 = new WebSocket(wsUrl);
    const ws2 = new WebSocket(wsUrl);
    await Promise.all([
      new Promise((r) => ws1.once('open', r)),
      new Promise((r) => ws2.once('open', r)),
    ]);

    const w1Promise = waitForMessage(ws1, (m) => m.type === 'welcome');
    ws1.send(JSON.stringify({ type: 'join', username: 'SurferOne', mode: 'sandbox', mapId: 'surf_rowdy' }));
    const w1 = await w1Promise;
    assert.equal(w1.mapId, 'surf_rowdy');
    assert.equal(w1.map.pads.length, 6);
    assert.ok(w1.map.ramps.length >= 6);

    const joinSeenByP1 = waitForMessage(ws1, (m) => m.type === 'player_join' && m.player.name === 'SurferTwo');
    const w2Promise = waitForMessage(ws2, (m) => m.type === 'welcome');
    ws2.send(JSON.stringify({ type: 'join', username: 'SurferTwo', mode: 'sandbox', mapId: 'surf_rowdy' }));
    const [w2] = await Promise.all([w2Promise, joinSeenByP1]);
    assert.equal(w2.players.length, 1);
    assert.equal(w2.players[0].name, 'SurferOne');

    // 3. Test surf checkpoint advancement & weapon firing + AWP zoom
    const cp1Pad = w1.map.pads[1];
    const cpPromise = waitForMessage(ws1, (m) => m.type === 'surf_state' && m.cp === 1);
    // Leave start pad, then land on checkpoint 1
    ws1.send(JSON.stringify({ type: 'move', x: 0, y: 40, z: 25, yaw: 0, pitch: 0, vx: 0, vy: 0, vz: 300 }));
    ws1.send(JSON.stringify({ type: 'move', x: (cp1Pad.x0 + cp1Pad.x1) * 0.5, y: cp1Pad.y + 0.1, z: 110, yaw: 180, pitch: 0 }));
    const cpState = await cpPromise;
    assert.equal(cpState.cp, 1);
    assert.equal(cpState.checkpointChime, true);

    // Switch to AWP (slot 1) and scope in
    const scopePromise = waitForMessage(ws1, (m) => m.type === 'scope_state' && m.level === 1);
    ws1.send(JSON.stringify({ type: 'slot', slot: 1 }));
    ws1.send(JSON.stringify({ type: 'gun_action', action: 4 }));
    const sc = await scopePromise;
    assert.equal(sc.fov, 40);

    // Fire AWP -> ammo drops from 5 to 4 and gun_sound broadcasts to player 2
    const soundSeenByP2 = waitForMessage(ws2, (m) => m.type === 'gun_sound' && m.weapon === 'awp' && m.event === 'fire');
    const ammoAfterFire = waitForMessage(ws1, (m) => m.type === 'ammo_hud' && m.weaponId === 'csmc:awp' && m.magazine === 4);
    ws1.send(JSON.stringify({ type: 'gun_action', action: 1 }));
    await Promise.all([soundSeenByP2, ammoAfterFire]);

    // Check /api/info reports 2 active sessions
    const info2 = await (await fetch(`${baseUrl}/api/info`)).json();
    assert.equal(info2.activeSessions, 2);

    ws1.close();
    ws2.close();
  } finally {
    await srv.close();
  }
});
