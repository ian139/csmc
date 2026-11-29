// RowdyCraft Browser-Native WebGL Client Entrypoint.
// Connects Lobby -> WebSocket (Sandbox or Live Fabric 1.21.1 Bridge) -> 120/85/64 Hz CS Movement + WebGL Renderer.

import { SoundEngine } from './audio.js';
import {
  CollisionWorld,
  createPlayerState,
  PRESETS,
  stepCsMovement,
  UNITS_PER_BLOCK,
} from './cs-movement.js';
import { RowdyHud } from './hud.js';
import { ViewmodelOverlay } from './viewmodel.js';
import { VoxelRenderer } from './voxel-renderer.js';

const WEAPON_NAMES = {
  ak47: 'AK-47',
  awp: 'AWP',
  glock: 'Glock-18',
  knife_karambit: 'Karambit',
  hegrenade: 'HE Grenade',
};
const SLOT_ORDER = ['ak47', 'awp', 'glock', 'knife_karambit', 'hegrenade'];

// ---- Lobby DOM ------------------------------------------------------------------------------

const lobbyEl = document.getElementById('lobby');
const loadingEl = document.getElementById('loading-overlay');
const loadingTitleEl = document.getElementById('loading-title');
const loadingDetailEl = document.getElementById('loading-detail');
const viewportEl = document.getElementById('viewport');
const canvasEl = document.getElementById('game-canvas');
const badgesEl = document.getElementById('server-badges');
const splashTipEl = document.getElementById('splash-tip');
const joinForm = document.getElementById('join-form');
const usernameInput = document.getElementById('username-input');
const joinErrorEl = document.getElementById('join-error');
const fabricAddrWrap = document.getElementById('fabric-addr-wrap');
const fabricAddrInput = document.getElementById('fabric-addr-input');
const modeButtons = document.querySelectorAll('#lobby .mode-strip .mode-btn');

usernameInput.value = localStorage.getItem('csmc_username') || `Rowdy_${Math.floor(100 + Math.random() * 900)}`;

let selectedMode = 'sandbox';
let selectedMap = 'surf_rowdy';

modeButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    modeButtons.forEach((b) => b.classList.toggle('active', b === btn));
    selectedMode = btn.dataset.mode;
    selectedMap = btn.dataset.map;
    fabricAddrWrap.classList.toggle('visible', selectedMode === 'fabric');
  });
});

// ---- Core Subsystems ------------------------------------------------------------------------

const sound = new SoundEngine();
const world = new CollisionWorld();
let renderer = null;
let viewmodel = null;

function ensureRenderer() {
  if (!renderer) {
    renderer = new VoxelRenderer(canvasEl);
    viewmodel = new ViewmodelOverlay();
    viewmodel.setSkin(hud.selectedSkin);
    viewmodel.setAvailableGltfModels(cachedAssets.models);
  }
}

// ---- Session & Simulation State -------------------------------------------------------------

let ws = null;
let playing = false;
let sessionMode = 'sandbox';
let currentMapId = 'surf_rowdy';
let selfEntityId = null;
let lastRttMs = 0;
let pingTimer = null;
let netSendTimer = null;
let rafId = null;

let playerState = createPlayerState(0, 40, 8.5);
let yawDeg = 0;
let pitchDeg = 0;
let activeSlot = 0;
let heldMaxSpeed = 215;
let movementParams = { ...PRESETS.surf };
let movementMode = 'surf';
let scopeLevel = 0;
let scopeTargetFov = 90;
let baseFov = 90;
let sensitivity = 1.0;
let crosshairSpread = 0;
let firingHeld = false;
let fireHoldInterval = null;
let surfCp = 0;
let surfRunning = false;
let surfRunStartClientMs = 0;
let surfBestMs = null;
let lastPlayersSnapshot = [];
let cachedAssets = { available: false, models: [], sounds: [] };

const keys = {
  w: false,
  a: false,
  s: false,
  d: false,
  jump: false,
  duck: false,
  walk: false,
};

const hud = new RowdyHud({
  onDisconnect: () => stopSession(),
  onRequestLock: () => requestPointerLock(),
  onToggleMute: () => sound.toggleMute(),
  onResetRun: () => sendWs({ type: 'surf_reset' }),
  onCheckpointTp: () => sendWs({ type: 'surf_checkpoint' }),
  onSwitchMap: () => {
    if (sessionMode !== 'sandbox') return;
    const nextMap = currentMapId === 'surf_rowdy' ? 'outpost_pvp' : 'surf_rowdy';
    sendWs({ type: 'switch_map', mapId: nextMap });
  },
  onPresetChange: (preset) => {
    if (PRESETS[preset]) {
      movementMode = preset;
      movementParams = { ...PRESETS[preset] };
      hud.setMovementMode(preset);
      sendWs({ type: 'set_movement', mode: preset });
    }
  },
  onSkinChange: (skinId) => {
    viewmodel?.setSkin(skinId);
    sendWs({ type: 'set_skin', skin: skinId });
  },
  onToggleGltf: (enabled) => {
    viewmodel?.setUseGltf(enabled);
  },
  onSensitivity: (v) => { sensitivity = v; },
  onBaseFov: (v) => { baseFov = v; },
  onVolume: (v) => sound.setVolume(v),
});

// ---- Server Info & Asset Discovery ----------------------------------------------------------

async function refreshServerInfo() {
  const webgpuTag = navigator.gpu ? 'WebGPU + WebGL2 ready' : 'WebGL2 native GPU';
  try {
    const [infoRes, assetsRes] = await Promise.all([fetch('/api/info'), fetch('/api/assets')]);
    const info = await infoRes.json();
    cachedAssets = await assetsRes.json();
    sound.setAvailableWeapons(cachedAssets.sounds);
    hud.setGltfAvailable(cachedAssets.models.length > 0, cachedAssets.models.length);

    if (info.fabricServer && !fabricAddrInput.dataset.touched) {
      fabricAddrInput.value = info.fabricServer;
    }

    const slotsText = `${info.activeSessions}/${info.maxSessions} players online`;
    const fabricBadge = info.fabricReachable
      ? `<span class="badge green">Fabric 1.21.1 bridge online (${info.fabricServer})</span>`
      : `<span class="badge">Sandbox ready · Fabric offline</span>`;
    const cacheBadge = cachedAssets.available
      ? `<span class="badge green">${cachedAssets.models.length} CS2 GLTF models cached</span>`
      : `<span class="badge">RowdyCraft procedural voxel assets</span>`;

    splashTipEl.textContent = `rowdy crew\n${slotsText}\nClient-side GPU rendering`;
    badgesEl.innerHTML = `
      <span class="badge green">RowdyCraft WebGL / MC ${info.mcVersion}</span>
      <span class="badge ${info.activeSessions >= info.maxSessions ? 'warn' : 'green'}">${slotsText}</span>
      <span class="badge">${webgpuTag}</span>
      ${fabricBadge}
      ${cacheBadge}
    `;
  } catch {
    splashTipEl.textContent = 'rowdy crew';
    badgesEl.innerHTML = `<span class="badge warn">Connecting to server...</span>`;
  }
}

fabricAddrInput.addEventListener('input', () => {
  fabricAddrInput.dataset.touched = '1';
});

refreshServerInfo();
setInterval(() => {
  if (!playing) refreshServerInfo();
}, 4000);

// ---- WebSocket Session ----------------------------------------------------------------------

function sendWs(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(obj));
  }
}

function stopSession(errorMsg = '') {
  playing = false;
  firingHeld = false;
  clearInterval(fireHoldInterval);
  clearInterval(pingTimer);
  clearInterval(netSendTimer);
  if (rafId) cancelAnimationFrame(rafId);
  rafId = null;

  if (ws) {
    try { ws.close(); } catch {}
    ws = null;
  }
  if (document.pointerLockElement) document.exitPointerLock();
  hud.closePause(false);
  hud.setScoreboardVisible(false);
  hud.setScope(false);

  loadingEl.style.display = 'none';
  viewportEl.style.display = 'none';
  lobbyEl.style.display = 'flex';
  joinErrorEl.textContent = errorMsg || '';
  refreshServerInfo();
}

function startSession(username) {
  sound.ensure();
  ensureRenderer();
  joinErrorEl.textContent = '';
  lobbyEl.style.display = 'none';
  loadingEl.style.display = 'flex';
  loadingTitleEl.textContent = selectedMode === 'fabric' ? 'Bridging to Fabric 1.21.1...' : 'Starting RowdyCraft...';
  loadingDetailEl.textContent = selectedMode === 'fabric' ? `Connecting to ${fabricAddrInput.value}` : 'Building voxel arena & surf geometry';
  playing = true;
  scopeLevel = 0;
  hud.setScope(false);

  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${proto}//${location.host}/ws`);

  ws.addEventListener('open', () => {
    sendWs({
      type: 'join',
      username,
      mode: selectedMode,
      mapId: selectedMap,
      serverAddr: fabricAddrInput.value.trim(),
      skin: hud.selectedSkin,
    });
    pingTimer = setInterval(() => sendWs({ type: 'ping', t: performance.now(), rtt: lastRttMs }), 1500);
  });

  ws.addEventListener('message', (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    handleServerMessage(msg);
  });

  ws.addEventListener('close', () => {
    if (playing) stopSession('Connection to server closed.');
  });

  ws.addEventListener('error', () => {
    if (playing) stopSession('WebSocket connection failed.');
  });
}

function handleServerMessage(msg) {
  if (msg.type === 'pong' && typeof msg.t === 'number') {
    lastRttMs = performance.now() - msg.t;
  } else if (msg.type === 'status') {
    loadingDetailEl.textContent = msg.detail || '';
  } else if (msg.type === 'error') {
    stopSession(msg.message || 'Failed to join.');
  } else if (msg.type === 'welcome') {
    sessionMode = msg.mode;
    currentMapId = msg.mapId;
    selfEntityId = msg.entityId;
    movementMode = msg.movementMode || 'surf';
    movementParams = msg.movementParams ? { ...msg.movementParams } : { ...(PRESETS[movementMode] || PRESETS.surf) };
    heldMaxSpeed = msg.heldMaxSpeed || 215;

    if (msg.map) {
      world.loadMap(msg.map.boxes, msg.map.ramps);
      renderer.loadSandboxMap(msg.map);
      renderer.syncTargets(msg.targets || []);
    } else {
      world.clear();
      renderer.clearWorld();
    }

    if (msg.spawn) {
      teleportLocal(msg.spawn.x, msg.spawn.y, msg.spawn.z, msg.spawn.yaw, msg.spawn.pitch);
    }

    surfCp = 0;
    surfRunning = false;
    surfBestMs = null;
    hud.setHeader(msg.username, msg.mapName, movementMode);
    hud.setVitals(100, 100, false);
    hud.setSurfTimer(currentMapId === 'surf_rowdy', 0, 0, null);
    hud.setActiveSlot(0);
    activeSlot = 0;
    viewmodel.setWeapon(SLOT_ORDER[0]);

    loadingEl.style.display = 'none';
    viewportEl.style.display = 'block';
    renderer.resize();
    viewmodel.resize();
    startGameLoops();
  } else if (msg.type === 'chunk') {
    world.setChunk(msg.cx, msg.cz, msg.blocks, msg.ramps);
    renderer.setFabricChunk(msg.cx, msg.cz, msg.blocks, msg.ramps);
  } else if (msg.type === 'chunk_unload') {
    world.unloadChunk(msg.cx, msg.cz);
    renderer.unloadFabricChunk(msg.cx, msg.cz);
  } else if (msg.type === 'teleport') {
    teleportLocal(msg.x, msg.y, msg.z, msg.yaw, msg.pitch);
  } else if (msg.type === 'movement_state') {
    if (msg.params) {
      movementParams = { ...msg.params };
    }
    if (Number.isFinite(msg.heldMaxSpeed) && msg.heldMaxSpeed > 0) {
      heldMaxSpeed = msg.heldMaxSpeed;
    }
  } else if (msg.type === 'ammo_hud') {
    const cleanId = String(msg.weaponId || '').replace('csmc:', '');
    if (msg.slot >= 0 && msg.slot < SLOT_ORDER.length) {
      activeSlot = msg.slot;
      hud.setActiveSlot(activeSlot);
      viewmodel.setWeapon(cleanId || SLOT_ORDER[activeSlot]);
    }
    hud.setAmmo(WEAPON_NAMES[cleanId] || cleanId.toUpperCase(), msg.magazine, msg.reserve, msg.reloading, msg.notice);
  } else if (msg.type === 'scope_state') {
    scopeLevel = msg.level || 0;
    scopeTargetFov = scopeLevel > 0 ? (msg.fov || 40) : baseFov;
    hud.setScope(scopeLevel > 0);
    viewmodel.visible = scopeLevel === 0;
  } else if (msg.type === 'gun_recoil') {
    pitchDeg = Math.max(-89, Math.min(89, pitchDeg + (msg.pitch || 0)));
    yawDeg += msg.yaw || 0;
    crosshairSpread = Math.min(22, crosshairSpread + 6);
  } else if (msg.type === 'gun_sound') {
    if (msg.event === 'fire') {
      sound.playShot(msg.weapon);
      if (msg.shooter === selfEntityId) viewmodel.triggerFire();
      if (msg.endX !== undefined) {
        renderer.spawnTracer(msg.x, msg.y - 0.1, msg.z, msg.endX, msg.endY, msg.endZ, Boolean(msg.headshot));
      }
    } else if (msg.event === 'reload_start') {
      sound.playReload();
      if (msg.shooter === selfEntityId) viewmodel.triggerReload((msg.durationTicks || 40) / 20);
    } else if (msg.event === 'zoom_in' || msg.event === 'zoom_out') {
      sound.playScope();
    }
  } else if (msg.type === 'gun_inspect') {
    if (msg.entityId === selfEntityId && msg.active) viewmodel.triggerInspect();
  } else if (msg.type === 'knife_event') {
    sound.playKnife();
    if (msg.entityId === selfEntityId) viewmodel.triggerSlash();
  } else if (msg.type === 'hitmarker') {
    sound.playHitmarker(Boolean(msg.headshot));
    hud.flashHitmarker(Boolean(msg.headshot));
  } else if (msg.type === 'health') {
    hud.setVitals(msg.health, msg.armor ?? 100, Boolean(msg.hurt));
  } else if (msg.type === 'surf_state') {
    surfCp = msg.cp ?? 0;
    surfRunning = Boolean(msg.running);
    if (surfRunning) surfRunStartClientMs = performance.now() - (msg.elapsedMs || 0);
    if (msg.bestMs !== undefined) surfBestMs = msg.bestMs;
    if (msg.checkpointChime) sound.playCheckpoint();
    hud.setSurfTimer(true, surfCp, msg.elapsedMs || 0, surfBestMs);
  } else if (msg.type === 'feed') {
    hud.addFeed(msg.text, msg.tone || 'default');
  } else if (msg.type === 'actionbar') {
    hud.showActionbar(msg.text);
  } else if (msg.type === 'snapshot') {
    lastPlayersSnapshot = msg.players || [];
    renderer.syncRemotePlayers(lastPlayersSnapshot, selfEntityId);
    renderer.syncTargets(msg.targets || []);
    hud.updateScoreboard(lastPlayersSnapshot, selfEntityId);
  } else if (msg.type === 'player_join' && msg.player) {
    lastPlayersSnapshot = [...lastPlayersSnapshot.filter((p) => p.id !== msg.player.id), msg.player];
    renderer.syncRemotePlayers(lastPlayersSnapshot, selfEntityId);
  } else if (msg.type === 'player_move') {
    const p = lastPlayersSnapshot.find((x) => x.id === msg.id);
    if (p) {
      p.x = msg.x; p.y = msg.y; p.z = msg.z; p.yaw = msg.yaw; p.pitch = msg.pitch;
      renderer.syncRemotePlayers(lastPlayersSnapshot, selfEntityId);
    }
  } else if (msg.type === 'player_leave') {
    lastPlayersSnapshot = lastPlayersSnapshot.filter((p) => p.id !== msg.id);
    renderer.syncRemotePlayers(lastPlayersSnapshot, selfEntityId);
  }
}

function teleportLocal(x, y, z, yaw, pitch) {
  playerState = createPlayerState(x, y, z);
  yawDeg = Number.isFinite(yaw) ? yaw : 0;
  pitchDeg = Number.isFinite(pitch) ? pitch : 0;
}

// ---- Pointer Lock & FPS Input ---------------------------------------------------------------

function requestPointerLock() {
  if (!playing || hud.isPauseOpen()) return;
  try {
    canvasEl.requestPointerLock();
  } catch {}
}

canvasEl.addEventListener('click', () => {
  if (playing && !document.pointerLockElement && !hud.isPauseOpen()) {
    requestPointerLock();
  }
});

document.addEventListener('pointerlockchange', () => {
  const locked = document.pointerLockElement === canvasEl;
  hud.setPointerLocked(locked);
  if (!locked) {
    stopFiring();
    Object.keys(keys).forEach((k) => { keys[k] = false; });
  }
});

document.addEventListener('mousemove', (e) => {
  if (!playing || document.pointerLockElement !== canvasEl) return;
  const scopeScale = scopeLevel === 2 ? 0.25 : scopeLevel === 1 ? 0.5 : 1.0;
  const scale = 0.14 * sensitivity * scopeScale;
  yawDeg = (yawDeg + e.movementX * scale) % 360;
  pitchDeg = Math.max(-89, Math.min(89, pitchDeg + e.movementY * scale));
});

function triggerPrimaryAction() {
  const wId = SLOT_ORDER[activeSlot];
  if (wId === 'knife_karambit') {
    sendWs({ type: 'knife_action', action: 0 });
  } else {
    sendWs({ type: 'gun_action', action: 1 });
  }
}

function stopFiring() {
  if (!firingHeld) return;
  firingHeld = false;
  clearInterval(fireHoldInterval);
  fireHoldInterval = null;
  sendWs({ type: 'gun_action', action: 0 });
}

document.addEventListener('mousedown', (e) => {
  if (!playing || document.pointerLockElement !== canvasEl) return;
  if (e.button === 0) {
    firingHeld = true;
    triggerPrimaryAction();
    clearInterval(fireHoldInterval);
    if (SLOT_ORDER[activeSlot] === 'ak47') {
      fireHoldInterval = setInterval(() => {
        if (firingHeld) triggerPrimaryAction();
      }, 100);
    }
  } else if (e.button === 2) {
    const wId = SLOT_ORDER[activeSlot];
    if (wId === 'knife_karambit') {
      sendWs({ type: 'knife_action', action: 1 });
    } else {
      sendWs({ type: 'gun_action', action: 4 });
    }
  }
});

document.addEventListener('mouseup', (e) => {
  if (e.button === 0) stopFiring();
});

canvasEl.addEventListener('contextmenu', (e) => e.preventDefault());

function selectSlot(idx) {
  const s = ((idx % SLOT_ORDER.length) + SLOT_ORDER.length) % SLOT_ORDER.length;
  if (s === activeSlot) return;
  stopFiring();
  activeSlot = s;
  hud.setActiveSlot(s);
  viewmodel.setWeapon(SLOT_ORDER[s]);
  sendWs({ type: 'slot', slot: s });
}

window.addEventListener('wheel', (e) => {
  if (!playing || document.pointerLockElement !== canvasEl) return;
  selectSlot(activeSlot + (e.deltaY > 0 ? 1 : -1));
}, { passive: true });

window.addEventListener('keydown', (e) => {
  if (!playing) return;
  if (e.code === 'Escape') {
    if (hud.isPauseOpen()) hud.closePause(true);
    else hud.openPause();
    return;
  }
  if (e.code === 'Tab') {
    e.preventDefault();
    hud.setScoreboardVisible(true);
    return;
  }
  if (hud.isPauseOpen()) return;

  if (e.code === 'KeyW') keys.w = true;
  else if (e.code === 'KeyS') keys.s = true;
  else if (e.code === 'KeyA') keys.a = true;
  else if (e.code === 'KeyD') keys.d = true;
  else if (e.code === 'Space') { e.preventDefault(); keys.jump = true; }
  else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') keys.duck = true;
  else if (e.code === 'AltLeft') { e.preventDefault(); keys.walk = true; }
  else if (e.code === 'Digit1') selectSlot(0);
  else if (e.code === 'Digit2') selectSlot(1);
  else if (e.code === 'Digit3') selectSlot(2);
  else if (e.code === 'Digit4') selectSlot(3);
  else if (e.code === 'Digit5') selectSlot(4);
  else if (e.code === 'KeyR') {
    if (currentMapId === 'surf_rowdy' && SLOT_ORDER[activeSlot] === 'knife_karambit') {
      sendWs({ type: 'surf_reset' });
    } else {
      sendWs({ type: 'gun_action', action: 2 });
    }
  } else if (e.code === 'KeyF') {
    sendWs({ type: 'gun_action', action: 3 });
  } else if (e.code === 'KeyC') {
    sendWs({ type: 'surf_checkpoint' });
  } else if (e.code === 'KeyG') {
    sendWs({ type: 'surf_reset' });
  }
});

window.addEventListener('keyup', (e) => {
  if (e.code === 'Tab') hud.setScoreboardVisible(false);
  if (e.code === 'KeyW') keys.w = false;
  else if (e.code === 'KeyS') keys.s = false;
  else if (e.code === 'KeyA') keys.a = false;
  else if (e.code === 'KeyD') keys.d = false;
  else if (e.code === 'Space') keys.jump = false;
  else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') keys.duck = false;
  else if (e.code === 'AltLeft') keys.walk = false;
});

window.addEventListener('resize', () => {
  renderer?.resize();
  viewmodel?.resize();
});

// ---- Simulation & Render Loop ---------------------------------------------------------------

function startGameLoops() {
  clearInterval(netSendTimer);
  if (rafId) cancelAnimationFrame(rafId);

  // 20 Hz state upload to server / Fabric bridge
  netSendTimer = setInterval(() => {
    if (!playing) return;
    sendWs({
      type: 'move',
      x: playerState.origin.x / UNITS_PER_BLOCK,
      y: playerState.origin.y / UNITS_PER_BLOCK,
      z: playerState.origin.z / UNITS_PER_BLOCK,
      yaw: yawDeg,
      pitch: pitchDeg,
      vx: playerState.velocity.x,
      vy: playerState.velocity.y,
      vz: playerState.velocity.z,
      ducked: keys.duck,
      onGround: playerState.grounded,
    });
  }, 50);

  let lastFrame = performance.now();
  let accumulator = 0;
  let fpsCount = 0;
  let fpsTime = lastFrame;
  let shownFps = 60;

  const frame = (now) => {
    if (!playing) return;
    const dt = Math.min(0.05, Math.max(0.001, (now - lastFrame) / 1000));
    lastFrame = now;

    // Fixed-timestep CS movement substeps (exact preset tickRate: 85 Hz surf, 128 Hz bhop, 64 Hz comp)
    const stepDt = 1 / Math.max(20, Math.min(128, movementParams.tickRate || 85));
    accumulator += dt;
    let steps = 0;
    const moveInput = {
      forwardMove: (keys.w ? 450 : 0) - (keys.s ? 450 : 0),
      sideMove: (keys.d ? 450 : 0) - (keys.a ? 450 : 0),
      yawDegrees: yawDeg,
      jump: keys.jump,
      ducked: keys.duck,
      walk: keys.walk,
      maxSpeed: heldMaxSpeed,
      halfWidth: 0.3 * UNITS_PER_BLOCK,
      height: (keys.duck ? 1.5 : 1.8) * UNITS_PER_BLOCK,
      stepHeight: 0.6 * UNITS_PER_BLOCK,
      surfaceFriction: 1.0,
    };

    while (accumulator >= stepDt && steps < 8) {
      stepCsMovement(playerState, moveInput, movementParams, world, stepDt);
      accumulator -= stepDt;
      steps++;
    }

    const wx = playerState.origin.x / UNITS_PER_BLOCK;
    const wy = playerState.origin.y / UNITS_PER_BLOCK;
    const wz = playerState.origin.z / UNITS_PER_BLOCK;
    const eyeH = keys.duck ? 1.27 : 1.62;
    const horizSpeed = Math.hypot(playerState.velocity.x, playerState.velocity.z);

    // Smooth scope FOV transition
    const desiredFov = scopeLevel > 0 ? scopeTargetFov : baseFov;
    const curFov = renderer.camera.fov;
    renderer.setFov(curFov + (desiredFov - curFov) * Math.min(1, dt * 18));

    renderer.updateCamera(wx, wy + eyeH, wz, yawDeg, pitchDeg, dt);
    viewmodel.update(dt, horizSpeed, playerState.grounded);
    renderer.render(viewmodel);

    // Dynamic crosshair & HUD updates
    crosshairSpread = Math.max(0, crosshairSpread - dt * 28);
    hud.setCrosshairSpread(crosshairSpread + Math.min(10, horizSpeed / 45));
    hud.setSpeed(horizSpeed, playerState.surfing);

    if (currentMapId === 'surf_rowdy' && surfRunning) {
      hud.setSurfTimer(true, surfCp, now - surfRunStartClientMs, surfBestMs);
    }

    fpsCount++;
    if (now - fpsTime >= 500) {
      shownFps = Math.round((fpsCount * 1000) / (now - fpsTime));
      fpsCount = 0;
      fpsTime = now;
      hud.setMetrics(shownFps, lastRttMs, renderer.rendererInfo.backend);
    }

    rafId = requestAnimationFrame(frame);
  };

  rafId = requestAnimationFrame(frame);
}

// ---- Lobby Form Submit & Cancel -------------------------------------------------------------

joinForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const name = usernameInput.value.trim() || `Rowdy_${Math.floor(100 + Math.random() * 900)}`;
  localStorage.setItem('csmc_username', name);
  startSession(name);
});

document.getElementById('cancel-btn').addEventListener('click', () => stopSession());
