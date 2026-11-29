// Built-in authoritative multiplayer sandbox for Milestone 0 browser-native CSMC.
// Supports 20 Hz multi-player sync, CSMC weapons/ballistics, and two arenas:
//   1. `surf_rowdy`: 5-stage surf course mirroring tools/csmc_surf.py (WARM-UP, LEAN-TO, THE RIDGE, THE VALLEY, SKY WALL)
//   2. `outpost_pvp`: RowdyCraft Desert Outpost PvP/Aim arena inspired by PR #1 + CSMC am_grass2

export const WEAPONS = Object.freeze({
  ak47: {
    id: 'ak47',
    name: 'AK-47',
    slot: 0,
    kind: 'gun',
    damage: 36,
    headshotMult: 4.0,
    cycleMs: 100,
    magSize: 30,
    reserve: 90,
    reloadMs: 2400,
    maxSpeed: 215,
    automatic: true,
    scopeLevels: [],
    recoilPitch: -1.65,
    recoilYaw: 0.45,
  },
  awp: {
    id: 'awp',
    name: 'AWP',
    slot: 1,
    kind: 'gun',
    damage: 115,
    headshotMult: 4.0,
    cycleMs: 1455,
    magSize: 5,
    reserve: 30,
    reloadMs: 3600,
    maxSpeed: 200,
    scopedMaxSpeed: 100,
    automatic: false,
    scopeLevels: [40, 15],
    recoilPitch: -3.8,
    recoilYaw: 0.2,
  },
  glock: {
    id: 'glock',
    name: 'Glock-18',
    slot: 2,
    kind: 'gun',
    damage: 30,
    headshotMult: 4.0,
    cycleMs: 150,
    magSize: 20,
    reserve: 120,
    reloadMs: 2200,
    maxSpeed: 240,
    automatic: false,
    scopeLevels: [],
    recoilPitch: -0.9,
    recoilYaw: 0.25,
  },
  knife_karambit: {
    id: 'knife_karambit',
    name: 'Karambit',
    slot: 3,
    kind: 'knife',
    damage: 40,
    stabDamage: 65,
    backstabDamage: 180,
    cycleMs: 400,
    magSize: -1,
    reserve: 0,
    reloadMs: 0,
    maxSpeed: 250,
    automatic: false,
    scopeLevels: [],
    recoilPitch: 0,
    recoilYaw: 0,
  },
  hegrenade: {
    id: 'hegrenade',
    name: 'HE Grenade',
    slot: 4,
    kind: 'grenade',
    damage: 98,
    cycleMs: 900,
    magSize: 1,
    reserve: 2,
    reloadMs: 0,
    maxSpeed: 245,
    automatic: false,
    scopeLevels: [],
    recoilPitch: 0,
    recoilYaw: 0,
  },
});

export const SLOT_WEAPONS = ['ak47', 'awp', 'glock', 'knife_karambit', 'hegrenade'];

export const MOVEMENT_PRESETS = Object.freeze({
  surf: {
    name: 'surf',
    gravity: 800,
    accelerate: 10,
    airAccelerate: 150,
    airMaxWishSpeed: 30,
    friction: 5.2,
    stopSpeed: 80,
    maxVelocity: 3500,
    jumpImpulse: 301.993377,
    enableBunnyhopping: true,
    autoBunnyhopping: true,
    staminaMax: 0,
    staminaJumpCost: 0,
    staminaLandCost: 0,
    staminaRecoveryRate: 60,
    duckSpeedModifier: 0.34,
    walkSpeedModifier: 0.52,
    tickRate: 85,
  },
  bhop: {
    name: 'bhop',
    gravity: 800,
    accelerate: 5.5,
    airAccelerate: 1000,
    airMaxWishSpeed: 30,
    friction: 5.2,
    stopSpeed: 80,
    maxVelocity: 3500,
    jumpImpulse: 301.993377,
    enableBunnyhopping: true,
    autoBunnyhopping: true,
    staminaMax: 0,
    staminaJumpCost: 0,
    staminaLandCost: 0,
    staminaRecoveryRate: 60,
    duckSpeedModifier: 0.34,
    walkSpeedModifier: 0.52,
    tickRate: 128,
  },
  competitive: {
    name: 'competitive',
    gravity: 800,
    accelerate: 5.5,
    airAccelerate: 12,
    airMaxWishSpeed: 30,
    friction: 5.2,
    stopSpeed: 80,
    maxVelocity: 3500,
    jumpImpulse: 301.993377,
    enableBunnyhopping: false,
    autoBunnyhopping: false,
    staminaMax: 80,
    staminaJumpCost: 0.08,
    staminaLandCost: 0.05,
    staminaRecoveryRate: 60,
    duckSpeedModifier: 0.34,
    walkSpeedModifier: 0.52,
    tickRate: 64,
  },
});

// Material IDs shared between bridge, sandbox, and client voxel renderer:
// 1: smooth_stone, 2: stone_bricks, 3: sandstone, 4: red_sandstone, 5: crate_timber,
// 6: grass, 7: dirt, 8: sand, 9: obsidian, 10: deepslate, 11: white_concrete,
// 12: light_gray_concrete, 13: sea_lantern, 14: cyan, 15: lime, 16: yellow,
// 17: orange, 18: red, 19: blue, 20: glass

function pushBox(blocks, x0, y0, z0, x1, y1, z1, mat) {
  blocks.push({ x0, y0, z0, x1: x1 + 1, y1: y1 + 1, z1: z1 + 1, mat });
}

// ---- Map 1: 5-Stage Surf Course (from tools/csmc_surf.py) -----------------------------------

export function buildSurfCourseMap() {
  const FLOOR = 40;
  const STEP = 3;
  const SHIFT_X = 282; // Shift stage 0 centre from -282 -> 0
  const LANE_Z0 = 20;
  const LANE_Z1 = 99;
  const NORTH_Z = [0, 19];
  const SOUTH_Z = [100, 119];

  const rawPads = [
    [-296, -266, 'N'],
    [-294, -238, 'S'],
    [-258, -202, 'N'],
    [-222, -166, 'S'],
    [-186, -128, 'N'],
    [-154, -124, 'S'],
  ];

  const stages = [
    { name: 'WARM-UP', blurb: 'one ramp, 63 deg', kind: 'ramp', side: 'E', angle: 63.43, h: 16, w: 8, cx: -282 + SHIFT_X, mat: 14 },
    { name: 'LEAN-TO', blurb: 'steeper ramp, 60 deg', kind: 'ramp', side: 'W', angle: 60, h: 16, w: 10, cx: -246 + SHIFT_X, mat: 15 },
    { name: 'THE RIDGE', blurb: 'pick a side, 63 deg', kind: 'ridge', angle: 63.43, h: 16, w: 8, cx: -210 + SHIFT_X, mat: 16 },
    { name: 'THE VALLEY', blurb: 'two walls, 70 deg', kind: 'valley', angle: 70, h: 16, w: 6, cx: -174 + SHIFT_X, mat: 17 },
    { name: 'SKY WALL', blurb: 'tall and steep, 70 deg', kind: 'ramp', side: 'W', angle: 70, h: 20, w: 8, cx: -138 + SHIFT_X, mat: 18 },
  ];

  const boxes = [];
  const ramps = [];
  const pads = [];
  const signs = [];
  const targets = [];

  for (let k = 0; k < rawPads.length; k++) {
    const [rx0, rx1, end] = rawPads[k];
    const x0 = rx0 + SHIFT_X;
    const x1 = rx1 + SHIFT_X;
    const y = FLOOR - STEP * k;
    const [z0, z1] = end === 'N' ? NORTH_Z : SOUTH_Z;
    const rimMat = k === 0 ? 15 : k === 5 ? 16 : stages[k - 1].mat;

    // Platform slab & rim
    pushBox(boxes, x0, y - 3, z0, x1, y - 2, z1, 10);
    pushBox(boxes, x0 + 1, y - 1, z0 + 1, x1 - 1, y - 1, z1 - 1, 11);
    pushBox(boxes, x0, y - 1, z0, x1, y - 1, z0, rimMat);
    pushBox(boxes, x0, y - 1, z1, x1, y - 1, z1, rimMat);
    pushBox(boxes, x0, y - 1, z0, x0, y - 1, z1, rimMat);
    pushBox(boxes, x1, y - 1, z0, x1, y - 1, z1, rimMat);

    // Back wall with RowdyCraft crenellations + lantern pillars
    const wallZ = end === 'N' ? z0 - 2 : z1 + 1;
    pushBox(boxes, x0, y, wallZ, x1, y + 1, wallZ + 1, 9);
    pushBox(boxes, x0, y + 2, wallZ, x1, y + 2, wallZ + 1, rimMat);
    pushBox(boxes, x0, y + 3, wallZ, x1, y + 5, wallZ + 1, 3);
    pushBox(boxes, x0, y, end === 'N' ? z0 : z1, x0, y + 4, end === 'N' ? z0 : z1, 11);
    pushBox(boxes, x1, y, end === 'N' ? z0 : z1, x1, y + 4, end === 'N' ? z0 : z1, 11);
    pushBox(boxes, x0, y + 5, end === 'N' ? z0 : z1, x0, y + 5, end === 'N' ? z0 : z1, 13);
    pushBox(boxes, x1, y + 5, end === 'N' ? z0 : z1, x1, y + 5, end === 'N' ? z0 : z1, 13);

    // Compute spawn for this checkpoint (facing down the next stage's channel)
    let spawnX = (x0 + x1) * 0.5 + 0.5;
    let spawnZ = end === 'N' ? 10.5 : 108.5;
    let spawnYaw = end === 'N' ? 0 : 180;
    if (k === 0) {
      spawnX = stages[0].cx + 0.5;
      spawnZ = 8.5;
      spawnYaw = 0;
      // Start-line arrow & crates on the start pad
      pushBox(boxes, stages[0].cx - 5, y - 1, 17, stages[0].cx + 5, y - 1, 18, 15);
      pushBox(boxes, x0 + 2, y, z0 + 2, x0 + 3, y + 1, z0 + 3, 5);
      pushBox(boxes, x1 - 3, y, z0 + 2, x1 - 2, y + 1, z0 + 3, 5);
      signs.push({ x: stages[0].cx + 0.5, y: y + 6.5, z: 18.5, title: 'START', subtitle: 'Jump & strafe into the ramp', color: '#86c74f' });
    } else if (k < 5) {
      const next = stages[k];
      spawnX = (next.kind === 'ridge' ? next.cx - 6 : next.cx) + 0.5;
      signs.push({
        x: (x0 + x1) * 0.5 + 0.5,
        y: y + 7,
        z: end === 'N' ? z0 + 2 : z1 - 2,
        title: `CHECKPOINT ${k}`,
        subtitle: `Next: ${next.name} (${next.blurb})`,
        color: '#ffb52e',
      });
    } else {
      signs.push({
        x: (x0 + x1) * 0.5 + 0.5,
        y: y + 7.5,
        z: z1 - 2,
        title: 'FINISH',
        subtitle: 'Press R to restart run',
        color: '#ffef5c',
      });
    }

    pads.push({
      index: k,
      x0,
      x1: x1 + 1,
      y,
      z0,
      z1: z1 + 1,
      catchY: y - 20,
      spawn: { x: spawnX, y: y + 0.05, z: spawnZ, yaw: spawnYaw, pitch: 0 },
    });
  }

  // Build exact analytic surf ramps for each stage
  for (let k = 0; k < stages.length; k++) {
    const st = stages[k];
    const y0 = FLOOR - STEP * k - 12;
    const y1 = y0 + st.h;
    const eastX0 = st.cx + 2;
    const eastX1 = st.cx + 2 + st.w;
    const westX0 = st.cx - 2 - st.w + 1;
    const westX1 = st.cx - 1;

    const addStageRamp = (kind, rx0, rx1, dir) => {
      ramps.push({
        kind,
        x0: rx0,
        y0,
        z0: LANE_Z0,
        x1: rx1,
        y1,
        z1: LANE_Z1 + 1,
        dir,
        angle: st.angle,
        mat: st.mat,
      });
      // Keel & glowing fins underneath
      pushBox(boxes, rx0, y0 - 1, LANE_Z0, rx1 - 1, y0 - 1, LANE_Z1, 10);
      for (let z = LANE_Z0; z <= LANE_Z1; z += 16) {
        pushBox(boxes, rx0, y0 - 1, z, rx1 - 1, y0 - 1, z, 13);
      }
    };

    if (st.kind === 'ramp') {
      if (st.side === 'E') addStageRamp('ramp', eastX0, eastX1, 'east');
      else addStageRamp('ramp', westX0, westX1, 'west');
    } else if (st.kind === 'valley') {
      addStageRamp('ramp', westX0, westX1, 'west');
      addStageRamp('ramp', eastX0, eastX1, 'east');
    } else {
      addStageRamp('ridge', st.cx - st.w, st.cx + st.w, 'z');
    }
  }

  // Range targets on start pad & finish pad so you can shoot while warming up!
  targets.push(
    { id: 't_start_1', name: 'Range Bot 1', x: -10.5, y: FLOOR, z: 15.5, hp: 100, maxHp: 100, patrol: { axis: 'x', min: -13, max: -7, speed: 2.2 } },
    { id: 't_start_2', name: 'Range Bot 2', x: 9.5, y: FLOOR, z: 15.5, hp: 100, maxHp: 100, patrol: { axis: 'x', min: 6, max: 12, speed: 2.8 } },
  );

  return {
    id: 'surf_rowdy',
    name: 'RowdyCraft 5-Stage Surf',
    defaultMovement: 'surf',
    spawn: pads[0].spawn,
    boxes,
    ramps,
    pads,
    signs,
    targets,
  };
}

// ---- Map 2: RowdyCraft Desert Outpost PvP Arena ---------------------------------------------

export function buildOutpostPvpMap() {
  const boxes = [];
  const ramps = [];
  const signs = [];
  const targets = [];

  // Desert sandstone floor (-24..24, -28..28) with grass trim & center lane
  pushBox(boxes, -24, -2, -28, 24, -1, 28, 8);
  pushBox(boxes, -20, -1, -24, 20, -1, 24, 3);
  pushBox(boxes, -5, -1, -22, 5, -1, 22, 12);
  pushBox(boxes, -24, -1, -28, 24, -1, -26, 6);
  pushBox(boxes, -24, -1, 26, 24, -1, 28, 6);

  // Outer crenellated sandstone outpost walls
  const wallH = 6;
  pushBox(boxes, -25, 0, -29, 25, wallH, -29, 4);
  pushBox(boxes, -25, 0, 29, 25, wallH, 29, 4);
  pushBox(boxes, -25, 0, -28, -25, wallH, 28, 4);
  pushBox(boxes, 25, 0, -28, 25, wallH, 28, 4);

  // Crenellations & warm lantern windows along the outpost perimeter
  for (let x = -24; x <= 24; x += 4) {
    pushBox(boxes, x, wallH + 1, -29, x + 1, wallH + 1, -29, 3);
    pushBox(boxes, x, wallH + 1, 29, x + 1, wallH + 1, 29, 3);
    if (x % 8 === 0) {
      pushBox(boxes, x, 3, -29, x, 4, -29, 13);
      pushBox(boxes, x, 3, 29, x, 4, 29, 13);
    }
  }
  for (let z = -24; z <= 24; z += 4) {
    pushBox(boxes, -25, wallH + 1, z, -25, wallH + 1, z + 1, 3);
    pushBox(boxes, 25, wallH + 1, z, 25, wallH + 1, z + 1, 3);
    if (z % 8 === 0) {
      pushBox(boxes, -25, 3, z, -25, 4, z, 13);
      pushBox(boxes, 25, 3, z, 25, 4, z, 13);
    }
  }

  // Corner watchtowers
  for (const [tx, tz] of [[-24, -28], [21, -28], [-24, 25], [21, 25]]) {
    pushBox(boxes, tx, 0, tz, tx + 3, 10, tz + 3, 4);
    pushBox(boxes, tx + 1, 7, tz + 1, tx + 2, 8, tz + 2, 13);
  }

  // Central Obsidian/Timber cover island + stacked RowdyCraft wooden crates
  pushBox(boxes, -2, 0, -2, 2, 2, 2, 5);
  pushBox(boxes, -1, 3, -1, 1, 4, 1, 5);
  pushBox(boxes, -9, 0, -1, -7, 1, 1, 5);
  pushBox(boxes, 7, 0, -1, 9, 1, 1, 5);

  // Symmetric L-shaped sandstone tactical cover (North & South sides)
  pushBox(boxes, -10, 0, -14, -5, 2, -13, 3);
  pushBox(boxes, -10, 0, -13, -9, 2, -9, 3);
  pushBox(boxes, 5, 0, -14, 10, 2, -13, 3);
  pushBox(boxes, 9, 0, -13, 10, 2, -9, 3);

  pushBox(boxes, -10, 0, 13, -5, 2, 14, 3);
  pushBox(boxes, -10, 0, 9, -9, 2, 13, 3);
  pushBox(boxes, 5, 0, 13, 10, 2, 14, 3);
  pushBox(boxes, 9, 0, 9, 10, 2, 13, 3);

  // Spawn rooms (Blue South, Red North)
  pushBox(boxes, -6, 0, -24, 6, 0, -24, 18);
  pushBox(boxes, -6, 0, 24, 6, 0, 24, 19);
  pushBox(boxes, -12, 0, -22, -11, 2, -20, 5);
  pushBox(boxes, 11, 0, 20, 12, 2, 22, 5);

  // Two surf flank ramps along East & West walls for CS surf-peeks!
  ramps.push(
    { kind: 'ramp', x0: -23, y0: 0, z0: -14, x1: -17, y1: 6, z1: 15, dir: 'west', angle: 60, mat: 17 },
    { kind: 'ramp', x0: 17, y0: 0, z0: -14, x1: 23, y1: 6, z1: 15, dir: 'east', angle: 60, mat: 14 },
  );

  signs.push(
    { x: 0, y: 7.5, z: -26, title: 'RED OUTPOST', subtitle: 'Hold angles or surf the flanks', color: '#ff8a7a' },
    { x: 0, y: 7.5, z: 26, title: 'BLUE OUTPOST', subtitle: 'Left-click shoot · Right-click AWP scope', color: '#6ec8ff' },
  );

  // Strafe-bots in the courtyard so solo players always have live aim targets
  targets.push(
    { id: 'bot_mid', name: 'Outpost Guard', x: 0, y: 0, z: -8, hp: 100, maxHp: 100, patrol: { axis: 'x', min: -6, max: 6, speed: 3.6 } },
    { id: 'bot_west', name: 'Flank Scout', x: -13, y: 0, z: 4, hp: 100, maxHp: 100, patrol: { axis: 'z', min: -8, max: 8, speed: 4.1 } },
    { id: 'bot_east', name: 'Sniper Bot', x: 13, y: 0, z: -4, hp: 100, maxHp: 100, patrol: { axis: 'z', min: -8, max: 8, speed: 3.2 } },
  );

  return {
    id: 'outpost_pvp',
    name: 'RowdyCraft Desert Outpost',
    defaultMovement: 'competitive',
    spawn: { x: 0.5, y: 0.05, z: 21.5, yaw: 180, pitch: 0 },
    spawns: [
      { x: 0.5, y: 0.05, z: 21.5, yaw: 180, pitch: 0 },
      { x: 0.5, y: 0.05, z: -21.5, yaw: 0, pitch: 0 },
      { x: -14.5, y: 0.05, z: 18.5, yaw: 205, pitch: 0 },
      { x: 14.5, y: 0.05, z: -18.5, yaw: 25, pitch: 0 },
    ],
    boxes,
    ramps,
    pads: [],
    signs,
    targets,
  };
}

// ---- Hitscan Ray vs AABB Helper -------------------------------------------------------------

export function rayIntersectsAabb(ox, oy, oz, dx, dy, dz, minX, minY, minZ, maxX, maxY, maxZ, maxDist) {
  let tmin = 0;
  let tmax = maxDist;
  const axes = [
    [ox, dx, minX, maxX],
    [oy, dy, minY, maxY],
    [oz, dz, minZ, maxZ],
  ];
  for (const [o, d, mn, mx] of axes) {
    if (Math.abs(d) < 1e-8) {
      if (o < mn || o > mx) return null;
    } else {
      let t1 = (mn - o) / d;
      let t2 = (mx - o) / d;
      if (t1 > t2) [t1, t2] = [t2, t1];
      tmin = Math.max(tmin, t1);
      tmax = Math.min(tmax, t2);
      if (tmin > tmax) return null;
    }
  }
  return tmin >= 0 && tmin <= maxDist ? tmin : null;
}

// ---- Authoritative Multiplayer Sandbox Room -------------------------------------------------

export class SandboxRoom {
  constructor(mapData) {
    this.map = mapData;
    this.players = new Map();
    this.targets = mapData.targets.map((t) => ({ ...t, dir: 1, respawnAt: 0 }));
    this.nextId = 100;
    this.tickTimer = null;
    this.lastTickAt = Date.now();
  }

  start() {
    if (this.tickTimer) return;
    this.lastTickAt = Date.now();
    this.tickTimer = setInterval(() => this.tick(), 50); // 20 Hz server tick
  }

  stop() {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  pickSpawn(index = 0) {
    if (this.map.spawns && this.map.spawns.length > 0) {
      return { ...this.map.spawns[index % this.map.spawns.length] };
    }
    return { ...this.map.spawn };
  }

  addPlayer(ws, username, skin = 'default') {
    const id = this.nextId++;
    const spawn = this.pickSpawn(this.players.size);
    const ammo = {};
    for (const wid of SLOT_WEAPONS) {
      const w = WEAPONS[wid];
      ammo[wid] = { mag: w.magSize, reserve: w.reserve };
    }
    const player = {
      id,
      ws,
      username,
      skin,
      x: spawn.x,
      y: spawn.y,
      z: spawn.z,
      yaw: spawn.yaw,
      pitch: spawn.pitch,
      vx: 0,
      vy: 0,
      vz: 0,
      speed: 0,
      ducked: false,
      onGround: true,
      slot: 0,
      weapon: SLOT_WEAPONS[0],
      ammo,
      reloadingUntil: 0,
      lastFireAt: 0,
      scopeLevel: 0,
      health: 100,
      armor: 100,
      kills: 0,
      deaths: 0,
      movementMode: this.map.defaultMovement,
      // Surf run state
      surfCp: 0,
      surfRunning: false,
      surfStartMs: 0,
      surfBestMs: null,
      pingMs: 0,
    };
    this.players.set(id, player);

    // Send initial world + map geometry + existing players + targets
    this.sendTo(player, {
      type: 'welcome',
      mode: 'sandbox',
      mapId: this.map.id,
      mapName: this.map.name,
      entityId: id,
      username,
      spawn,
      movementMode: player.movementMode,
      movementParams: MOVEMENT_PRESETS[player.movementMode],
      heldMaxSpeed: WEAPONS[player.weapon].maxSpeed,
      map: {
        id: this.map.id,
        name: this.map.name,
        boxes: this.map.boxes,
        ramps: this.map.ramps,
        pads: this.map.pads,
        signs: this.map.signs,
      },
      players: Array.from(this.players.values())
        .filter((p) => p.id !== id)
        .map((p) => this.serializePlayer(p)),
      targets: this.targets.map((t) => this.serializeTarget(t)),
    });

    this.sendAmmo(player);
    this.broadcast({ type: 'player_join', player: this.serializePlayer(player) }, id);
    this.broadcast({ type: 'feed', text: `${username} joined ${this.map.name}`, tone: 'green' });
    return player;
  }

  removePlayer(id) {
    const p = this.players.get(id);
    if (!p) return;
    this.players.delete(id);
    this.broadcast({ type: 'player_leave', id });
    this.broadcast({ type: 'feed', text: `${p.username} left`, tone: 'muted' });
  }

  serializePlayer(p) {
    return {
      id: p.id,
      name: p.username,
      x: p.x,
      y: p.y,
      z: p.z,
      yaw: p.yaw,
      pitch: p.pitch,
      ducked: p.ducked,
      weapon: p.weapon,
      skin: p.skin,
      health: p.health,
      kills: p.kills,
      deaths: p.deaths,
      speed: Math.round(p.speed),
      surfCp: p.surfCp,
      surfBestMs: p.surfBestMs,
      pingMs: Math.round(p.pingMs),
      clientType: 'WebGL',
    };
  }

  serializeTarget(t) {
    return {
      id: t.id,
      name: t.name,
      x: t.x,
      y: t.y,
      z: t.z,
      hp: t.hp,
      maxHp: t.maxHp,
      alive: t.hp > 0,
    };
  }

  sendTo(player, msg) {
    if (player.ws.readyState === 1) {
      player.ws.send(JSON.stringify(msg));
    }
  }

  broadcast(msg, excludeId = null) {
    const raw = JSON.stringify(msg);
    for (const p of this.players.values()) {
      if (p.id !== excludeId && p.ws.readyState === 1) {
        p.ws.send(raw);
      }
    }
  }

  sendAmmo(player, notice = 'none') {
    const w = WEAPONS[player.weapon];
    const st = player.ammo[player.weapon];
    this.sendTo(player, {
      type: 'ammo_hud',
      slot: player.slot,
      weaponId: `csmc:${w.id}`,
      magazine: st.mag,
      capacity: w.magSize,
      reserve: st.reserve,
      reloading: player.reloadingUntil > Date.now(),
      notice,
    });
  }

  handleMessage(player, msg) {
    const now = Date.now();
    if (msg.type === 'move') {
      if (Number.isFinite(msg.x) && Number.isFinite(msg.y) && Number.isFinite(msg.z)) {
        player.x = msg.x;
        player.y = msg.y;
        player.z = msg.z;
        player.yaw = Number(msg.yaw) || 0;
        player.pitch = Number(msg.pitch) || 0;
        player.vx = Number(msg.vx) || 0;
        player.vy = Number(msg.vy) || 0;
        player.vz = Number(msg.vz) || 0;
        player.speed = Math.hypot(player.vx, player.vz);
        player.ducked = Boolean(msg.ducked);
        player.onGround = Boolean(msg.onGround);
        this.checkSurfProgress(player, now);
      }
    } else if (msg.type === 'slot') {
      const slot = Math.max(0, Math.min(SLOT_WEAPONS.length - 1, msg.slot | 0));
      if (slot !== player.slot) {
        player.slot = slot;
        player.weapon = SLOT_WEAPONS[slot];
        player.reloadingUntil = 0;
        player.scopeLevel = 0;
        this.sendTo(player, { type: 'scope_state', slot, weaponId: `csmc:${player.weapon}`, level: 0, levels: WEAPONS[player.weapon].scopeLevels.length, fov: 90, timeS: 0.08 });
        this.sendTo(player, {
          type: 'movement_state',
          params: MOVEMENT_PRESETS[player.movementMode],
          heldMaxSpeed: WEAPONS[player.weapon].maxSpeed,
        });
        this.sendAmmo(player);
        this.broadcast({
          type: 'gun_sound',
          weapon: player.weapon,
          event: 'draw',
          x: player.x,
          y: player.y + 1.5,
          z: player.z,
          shooter: player.id,
        });
      }
    } else if (msg.type === 'set_skin') {
      player.skin = String(msg.skin || 'default').slice(0, 32);
    } else if (msg.type === 'set_movement') {
      if (MOVEMENT_PRESETS[msg.mode]) {
        player.movementMode = msg.mode;
        this.sendTo(player, {
          type: 'movement_state',
          params: MOVEMENT_PRESETS[player.movementMode],
          heldMaxSpeed: WEAPONS[player.weapon].maxSpeed,
        });
        this.sendTo(player, { type: 'feed', text: `Movement preset -> ${msg.mode.toUpperCase()}`, tone: 'amber' });
      }
    } else if (msg.type === 'surf_reset') {
      this.resetSurfPlayer(player, 0);
    } else if (msg.type === 'surf_checkpoint') {
      this.resetSurfPlayer(player, player.surfCp);
    } else if (msg.type === 'gun_action') {
      this.handleGunAction(player, msg.action, now);
    } else if (msg.type === 'knife_action') {
      this.handleKnifeAction(player, msg.action, now);
    } else if (msg.type === 'ping') {
      if (typeof msg.rtt === 'number') player.pingMs = msg.rtt;
      this.sendTo(player, { type: 'pong', t: msg.t });
    }
  }

  handleGunAction(player, action, now) {
    const w = WEAPONS[player.weapon];
    if (!w || w.kind === 'knife') return;
    const st = player.ammo[w.id];

    // Reload
    if (action === 2) {
      if (player.reloadingUntil > now || st.mag >= w.magSize || st.reserve <= 0) return;
      player.reloadingUntil = now + w.reloadMs;
      player.scopeLevel = 0;
      this.sendTo(player, { type: 'scope_state', slot: player.slot, weaponId: `csmc:${w.id}`, level: 0, levels: w.scopeLevels.length, fov: 90, timeS: 0.08 });
      this.sendAmmo(player);
      this.broadcast({
        type: 'gun_sound',
        weapon: w.id,
        event: 'reload_start',
        x: player.x,
        y: player.y + 1.5,
        z: player.z,
        shooter: player.id,
        durationTicks: Math.round(w.reloadMs / 50),
      });
      return;
    }

    // Inspect
    if (action === 3) {
      this.broadcast({
        type: 'gun_inspect',
        entityId: player.id,
        weaponId: `csmc:${w.id}`,
        slot: player.slot,
        active: true,
      });
      return;
    }

    // Zoom / Scope
    if (action === 4) {
      if (!w.scopeLevels.length) return;
      player.scopeLevel = (player.scopeLevel + 1) % (w.scopeLevels.length + 1);
      const fov = player.scopeLevel === 0 ? 90 : w.scopeLevels[player.scopeLevel - 1];
      this.sendTo(player, {
        type: 'scope_state',
        slot: player.slot,
        weaponId: `csmc:${w.id}`,
        level: player.scopeLevel,
        levels: w.scopeLevels.length,
        fov,
        timeS: 0.08,
      });
      const maxSpeed = player.scopeLevel > 0 && w.scopedMaxSpeed ? w.scopedMaxSpeed : w.maxSpeed;
      this.sendTo(player, {
        type: 'movement_state',
        params: MOVEMENT_PRESETS[player.movementMode],
        heldMaxSpeed: maxSpeed,
      });
      this.sendTo(player, {
        type: 'gun_sound',
        weapon: w.id,
        event: player.scopeLevel > 0 ? 'zoom_in' : 'zoom_out',
        x: player.x,
        y: player.y + 1.5,
        z: player.z,
        shooter: player.id,
      });
      return;
    }

    // Fire (PRESS = 1)
    if (action === 1) {
      if (player.reloadingUntil > now) return;
      if (now - player.lastFireAt < w.cycleMs) return;
      if (st.mag <= 0) {
        this.sendAmmo(player, 'no_ammo');
        return;
      }
      player.lastFireAt = now;
      st.mag -= 1;
      if (w.id === 'awp' && player.scopeLevel > 0) {
        player.scopeLevel = 0;
        this.sendTo(player, { type: 'scope_state', slot: player.slot, weaponId: `csmc:${w.id}`, level: 0, levels: w.scopeLevels.length, fov: 90, timeS: 0.08 });
      }
      this.sendAmmo(player);

      // Recoil kickback
      const yawJitter = (Math.random() - 0.5) * 2 * w.recoilYaw;
      this.sendTo(player, { type: 'gun_recoil', pitch: w.recoilPitch, yaw: yawJitter });

      // Authoritative hitscan trace
      this.resolveShot(player, w, now);
    }
  }

  handleKnifeAction(player, action, now) {
    const w = WEAPONS.knife_karambit;
    if (now - player.lastFireAt < w.cycleMs) return;
    player.lastFireAt = now;
    const isStab = action === 1;
    this.broadcast({
      type: 'knife_event',
      knifeId: 'knife_karambit',
      event: isStab ? 'stab' : 'slash',
      entityId: player.id,
      x: player.x,
      y: player.y + 1.5,
      z: player.z,
    });
    this.resolveShot(player, { ...w, damage: isStab ? w.stabDamage : w.damage, headshotMult: 1.5 }, now, 3.2);
  }

  resolveShot(shooter, weapon, now, maxDist = 140) {
    const eyeY = shooter.y + (shooter.ducked ? 1.27 : 1.62);
    const yawRad = (shooter.yaw * Math.PI) / 180;
    const pitchRad = (shooter.pitch * Math.PI) / 180;
    const dx = -Math.sin(yawRad) * Math.cos(pitchRad);
    const dy = -Math.sin(pitchRad);
    const dz = Math.cos(yawRad) * Math.cos(pitchRad);

    // 1. Closest wall hit
    let hitDist = maxDist;
    for (const b of this.map.boxes) {
      const t = rayIntersectsAabb(shooter.x, eyeY, shooter.z, dx, dy, dz, b.x0, b.y0, b.z0, b.x1, b.y1, b.z1, hitDist);
      if (t !== null && t < hitDist) hitDist = t;
    }

    // 2. Check remote players & target bots
    let hitEntity = null;
    let hitType = null; // 'player' | 'target'
    let isHeadshot = false;

    for (const other of this.players.values()) {
      if (other.id === shooter.id || other.health <= 0) continue;
      const h = other.ducked ? 1.5 : 1.8;
      const t = rayIntersectsAabb(
        shooter.x, eyeY, shooter.z, dx, dy, dz,
        other.x - 0.35, other.y, other.z - 0.35,
        other.x + 0.35, other.y + h, other.z + 0.35,
        hitDist,
      );
      if (t !== null && t < hitDist) {
        hitDist = t;
        hitEntity = other;
        hitType = 'player';
        const hitY = eyeY + dy * t;
        isHeadshot = hitY >= other.y + h - 0.42;
      }
    }

    for (const tgt of this.targets) {
      if (tgt.hp <= 0) continue;
      const t = rayIntersectsAabb(
        shooter.x, eyeY, shooter.z, dx, dy, dz,
        tgt.x - 0.4, tgt.y, tgt.z - 0.4,
        tgt.x + 0.4, tgt.y + 1.85, tgt.z + 0.4,
        hitDist,
      );
      if (t !== null && t < hitDist) {
        hitDist = t;
        hitEntity = tgt;
        hitType = 'target';
        const hitY = eyeY + dy * t;
        isHeadshot = hitY >= tgt.y + 1.4;
      }
    }

    const endX = shooter.x + dx * hitDist;
    const endY = eyeY + dy * hitDist;
    const endZ = shooter.z + dz * hitDist;

    this.broadcast({
      type: 'gun_sound',
      weapon: weapon.id,
      event: 'fire',
      x: shooter.x,
      y: eyeY,
      z: shooter.z,
      endX,
      endY,
      endZ,
      shooter: shooter.id,
      hit: Boolean(hitEntity),
      headshot: isHeadshot,
    });

    if (!hitEntity) return;

    const dmg = Math.round(weapon.damage * (isHeadshot ? (weapon.headshotMult || 2) : 1));
    if (hitType === 'target') {
      hitEntity.hp = Math.max(0, hitEntity.hp - dmg);
      const killed = hitEntity.hp <= 0;
      this.sendTo(shooter, { type: 'hitmarker', damage: dmg, headshot: isHeadshot, killed, target: hitEntity.name });
      if (killed) {
        shooter.kills += 1;
        hitEntity.respawnAt = now + 3000;
        this.broadcast({
          type: 'feed',
          text: `${shooter.username} [${weapon.name}${isHeadshot ? ' HS' : ''}] ${hitEntity.name}`,
          tone: isHeadshot ? 'amber' : 'default',
        });
      }
    } else if (hitType === 'player') {
      const armorAbsorb = hitEntity.armor > 0 ? Math.min(hitEntity.armor, Math.round(dmg * 0.35)) : 0;
      hitEntity.armor = Math.max(0, hitEntity.armor - armorAbsorb);
      hitEntity.health = Math.max(0, hitEntity.health - (dmg - armorAbsorb));
      const killed = hitEntity.health <= 0;
      this.sendTo(shooter, { type: 'hitmarker', damage: dmg - armorAbsorb, headshot: isHeadshot, killed, target: hitEntity.username });
      this.sendTo(hitEntity, { type: 'health', health: hitEntity.health, armor: hitEntity.armor, hurt: true });
      if (killed) {
        shooter.kills += 1;
        hitEntity.deaths += 1;
        this.broadcast({
          type: 'feed',
          text: `${shooter.username} [${weapon.name}${isHeadshot ? ' HS' : ''}] ${hitEntity.username}`,
          tone: isHeadshot ? 'amber' : 'danger',
        });
        // Immediate respawn
        const sp = this.pickSpawn(hitEntity.deaths);
        hitEntity.health = 100;
        hitEntity.armor = 100;
        hitEntity.x = sp.x;
        hitEntity.y = sp.y;
        hitEntity.z = sp.z;
        hitEntity.yaw = sp.yaw;
        hitEntity.pitch = sp.pitch;
        this.sendTo(hitEntity, { type: 'teleport', ...sp });
        this.sendTo(hitEntity, { type: 'health', health: 100, armor: 100, hurt: false });
      }
    }
  }

  checkSurfProgress(player, now) {
    if (!this.map.pads || this.map.pads.length === 0) return;
    const cpPad = this.map.pads[player.surfCp];
    const startPad = this.map.pads[0];

    const onPad = (pad) =>
      player.x >= pad.x0 && player.x <= pad.x1 &&
      player.z >= pad.z0 && player.z <= pad.z1 &&
      player.y >= pad.y - 1 && player.y <= pad.y + 8;

    // Ready on start pad -> leaving it starts the timer
    if (player.surfCp === 0) {
      if (onPad(startPad)) {
        if (player.surfRunning) {
          player.surfRunning = false;
          player.surfStartMs = 0;
        }
      } else if (!player.surfRunning && player.z > startPad.z1 - 0.5) {
        player.surfRunning = true;
        player.surfStartMs = now;
        this.sendTo(player, { type: 'surf_state', cp: 0, running: true, elapsedMs: 0, bestMs: player.surfBestMs });
      }
    }

    // Advance to next checkpoint in order
    const nextIdx = player.surfCp + 1;
    if (nextIdx < this.map.pads.length && onPad(this.map.pads[nextIdx])) {
      player.surfCp = nextIdx;
      const elapsedMs = player.surfRunning ? now - player.surfStartMs : 0;
      const secs = (elapsedMs / 1000).toFixed(2);
      if (nextIdx === this.map.pads.length - 1) {
        player.surfRunning = false;
        const isPb = player.surfBestMs === null || elapsedMs < player.surfBestMs;
        if (isPb && elapsedMs > 0) player.surfBestMs = elapsedMs;
        this.broadcast({
          type: 'feed',
          text: `${player.username} FINISHED in ${secs}s${isPb ? ' (NEW PB!)' : ''}`,
          tone: 'green',
        });
      } else {
        this.sendTo(player, {
          type: 'feed',
          text: `Checkpoint ${nextIdx}/5 reached (${secs}s)`,
          tone: 'amber',
        });
      }
      this.sendTo(player, {
        type: 'surf_state',
        cp: player.surfCp,
        running: player.surfRunning,
        elapsedMs,
        bestMs: player.surfBestMs,
        checkpointChime: true,
      });
    }

    // Catch plane: fell below current stage -> teleport back to last checkpoint
    if (cpPad && player.y < cpPad.catchY) {
      this.resetSurfPlayer(player, player.surfCp);
    }
  }

  resetSurfPlayer(player, cpIndex) {
    if (!this.map.pads || this.map.pads.length === 0) {
      const sp = this.pickSpawn(0);
      this.sendTo(player, { type: 'teleport', ...sp });
      return;
    }
    const idx = Math.max(0, Math.min(this.map.pads.length - 1, cpIndex));
    player.surfCp = idx;
    if (idx === 0) {
      player.surfRunning = false;
      player.surfStartMs = 0;
    }
    const sp = this.map.pads[idx].spawn;
    player.x = sp.x;
    player.y = sp.y;
    player.z = sp.z;
    player.yaw = sp.yaw;
    player.pitch = sp.pitch;
    this.sendTo(player, { type: 'teleport', ...sp });
    this.sendTo(player, {
      type: 'surf_state',
      cp: player.surfCp,
      running: player.surfRunning,
      elapsedMs: player.surfRunning ? Date.now() - player.surfStartMs : 0,
      bestMs: player.surfBestMs,
    });
  }

  tick() {
    const now = Date.now();
    const dt = Math.min(0.1, (now - this.lastTickAt) / 1000);
    this.lastTickAt = now;

    // Complete pending reloads
    for (const p of this.players.values()) {
      if (p.reloadingUntil > 0 && now >= p.reloadingUntil) {
        p.reloadingUntil = 0;
        const w = WEAPONS[p.weapon];
        const st = p.ammo[w.id];
        if (w && st && w.magSize > 0) {
          const need = w.magSize - st.mag;
          const take = Math.min(need, st.reserve);
          st.mag += take;
          st.reserve -= take;
        }
        this.sendAmmo(p);
        this.broadcast({ type: 'gun_sound', weapon: p.weapon, event: 'reload_end', x: p.x, y: p.y + 1.5, z: p.z, shooter: p.id });
      }
    }

    // Update patrolling range targets
    for (const t of this.targets) {
      if (t.hp <= 0) {
        if (now >= t.respawnAt) {
          t.hp = t.maxHp;
        }
        continue;
      }
      if (t.patrol) {
        const axis = t.patrol.axis;
        t[axis] += t.dir * t.patrol.speed * dt;
        if (t[axis] >= t.patrol.max) {
          t[axis] = t.patrol.max;
          t.dir = -1;
        } else if (t[axis] <= t.patrol.min) {
          t[axis] = t.patrol.min;
          t.dir = 1;
        }
      }
    }

    if (this.players.size === 0) return;

    // Broadcast compact 20 Hz snapshot
    const players = Array.from(this.players.values()).map((p) => this.serializePlayer(p));
    const targets = this.targets.map((t) => this.serializeTarget(t));
    this.broadcast({ type: 'snapshot', t: now, players, targets });
  }
}
