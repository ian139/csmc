// Pure ES module port of CSMC's Source-engine player movement (`CsGameMovement.java` + `CsMovementParams.java`)
// with exact Minkowski-expanded convex brush hull tracing for AABBs and analytic surf ramps.
// Axes: Minecraft world axes (x east, y up, z south), 40 Source units per block.

export const UNITS_PER_BLOCK = 40.0;
export const NON_JUMP_VELOCITY = 140.0;
export const WALKABLE_NORMAL = 0.7;
export const MAX_BUMPS = 4;
export const MAX_CLIP_PLANES = 5;
export const GROUND_PROBE = 2.0;
export const DIST_EPSILON = 0.03125;
export const COORD_RESOLUTION = 1.0 / 32.0;
export const BUNNYHOP_BASE_SPEED = 260.0;
export const BUNNYJUMP_MAX_SPEED_FACTOR = 1.1;
export const RISING_AIR_FRICTION = 0.25;
export const STAMINA_RANGE = 100.0;
export const STAMINA_REFERENCE_RATE = 64.0;
export const CONTACT_TOLERANCE = 1e-6;
export const PARALLEL_TOLERANCE = 1e-7;

export const PRESETS = Object.freeze({
  competitive: {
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
  bhop: {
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
  surf: {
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
});

// ---- Convex Brush Collision World (Blocks + Analytic Surf Ramps) ----------------------------

/**
 * Builds convex half-space brushes (in Source units) from a surf ramp definition.
 * Every plane has unit outward normal (nx, ny, nz) and distance d such that inside is n·p <= d.
 */
export function buildRampBrushesInUnits(ramp) {
  const U = UNITS_PER_BLOCK;
  const x0 = ramp.x0 * U;
  const y0 = ramp.y0 * U;
  const z0 = ramp.z0 * U;
  const x1 = ramp.x1 * U;
  const y1 = ramp.y1 * U;
  const z1 = ramp.z1 * U;
  const rad = ((ramp.angle ?? 63.43) * Math.PI) / 180;
  const sinA = Math.sin(rad);
  const cosA = Math.cos(rad);

  const basePlanes = [
    { nx: -1, ny: 0, nz: 0, d: -x0 },
    { nx: 1, ny: 0, nz: 0, d: x1 },
    { nx: 0, ny: -1, nz: 0, d: -y0 },
    { nx: 0, ny: 1, nz: 0, d: y1 },
    { nx: 0, ny: 0, nz: -1, d: -z0 },
    { nx: 0, ny: 0, nz: 1, d: z1 },
  ];

  if (ramp.kind === 'ridge') {
    // Double-sided symmetrical ridge: west flank rises east toward midX, east flank rises west toward midX
    const midX = (x0 + x1) * 0.5;
    // West slope plane: starts at (x0, y0) rising east; outward normal (-sinA, cosA, 0)
    const westSlope = {
      nx: -sinA,
      ny: cosA,
      nz: 0,
      d: -sinA * x0 + cosA * y0,
    };
    // East slope plane: starts at (x1, y0) rising west; outward normal (sinA, cosA, 0)
    const eastSlope = {
      nx: sinA,
      ny: cosA,
      nz: 0,
      d: sinA * x1 + cosA * y0,
    };
    return [
      {
        minX: x0, minY: y0, minZ: z0, maxX: x1, maxY: y1, maxZ: z1,
        planes: [...basePlanes, westSlope, eastSlope],
      },
    ];
  }

  // Single ramp rising east (low edge at x0 -> outward normal (-sinA, cosA, 0))
  // or rising west (low edge at x1 -> outward normal (sinA, cosA, 0))
  const slope =
    ramp.dir === 'east'
      ? { nx: -sinA, ny: cosA, nz: 0, d: -sinA * x0 + cosA * y0 }
      : { nx: sinA, ny: cosA, nz: 0, d: sinA * x1 + cosA * y0 };

  return [
    {
      minX: x0, minY: y0, minZ: z0, maxX: x1, maxY: y1, maxZ: z1,
      planes: [...basePlanes, slope],
    },
  ];
}

export class CollisionWorld {
  constructor() {
    this.brushes = []; // { minX, minY, minZ, maxX, maxY, maxZ, planes: [{nx,ny,nz,d}] }
    this.chunkBrushes = new Map(); // key "cx,cz" -> brush[]
    this.staticBrushes = [];
  }

  clear() {
    this.staticBrushes = [];
    this.chunkBrushes.clear();
    this.brushes = [];
  }

  loadMap(boxes, ramps) {
    this.clear();
    const U = UNITS_PER_BLOCK;
    for (const b of boxes || []) {
      const x0 = b.x0 * U;
      const y0 = b.y0 * U;
      const z0 = b.z0 * U;
      const x1 = b.x1 * U;
      const y1 = b.y1 * U;
      const z1 = b.z1 * U;
      this.staticBrushes.push({
        minX: x0, minY: y0, minZ: z0, maxX: x1, maxY: y1, maxZ: z1,
        planes: [
          { nx: -1, ny: 0, nz: 0, d: -x0 },
          { nx: 1, ny: 0, nz: 0, d: x1 },
          { nx: 0, ny: -1, nz: 0, d: -y0 },
          { nx: 0, ny: 1, nz: 0, d: y1 },
          { nx: 0, ny: 0, nz: -1, d: -z0 },
          { nx: 0, ny: 0, nz: 1, d: z1 },
        ],
      });
    }
    for (const r of ramps || []) {
      for (const brush of buildRampBrushesInUnits(r)) {
        this.staticBrushes.push(brush);
      }
    }
    this.rebuildList();
  }

  setChunk(cx, cz, blocks, ramps) {
    const key = `${cx},${cz}`;
    const U = UNITS_PER_BLOCK;
    const list = [];
    for (let i = 0; i < blocks.length; i += 4) {
      const x0 = blocks[i] * U;
      const y0 = blocks[i + 1] * U;
      const z0 = blocks[i + 2] * U;
      const x1 = x0 + U;
      const y1 = y0 + U;
      const z1 = z0 + U;
      list.push({
        minX: x0, minY: y0, minZ: z0, maxX: x1, maxY: y1, maxZ: z1,
        planes: [
          { nx: -1, ny: 0, nz: 0, d: -x0 },
          { nx: 1, ny: 0, nz: 0, d: x1 },
          { nx: 0, ny: -1, nz: 0, d: -y0 },
          { nx: 0, ny: 1, nz: 0, d: y1 },
          { nx: 0, ny: 0, nz: -1, d: -z0 },
          { nx: 0, ny: 0, nz: 1, d: z1 },
        ],
      });
    }
    for (const r of ramps || []) {
      const x0 = r.x * U;
      const y0 = r.y * U;
      const z0 = r.z * U;
      const planes = [
        { nx: -1, ny: 0, nz: 0, d: -x0 },
        { nx: 1, ny: 0, nz: 0, d: x0 + U },
        { nx: 0, ny: -1, nz: 0, d: -y0 },
        { nx: 0, ny: 1, nz: 0, d: y0 + U },
        { nx: 0, ny: 0, nz: -1, d: -z0 },
        { nx: 0, ny: 0, nz: 1, d: z0 + U },
      ];
      for (const p of r.planes || []) {
        const len = Math.hypot(p.nx, p.ny, p.nz) || 1;
        const nx = p.nx / len;
        const ny = p.ny / len;
        const nz = p.nz / len;
        const d = (p.d / len) * U + nx * x0 + ny * y0 + nz * z0;
        planes.push({ nx, ny, nz, d });
      }
      list.push({ minX: x0, minY: y0, minZ: z0, maxX: x0 + U, maxY: y0 + U, maxZ: z0 + U, planes });
    }
    this.chunkBrushes.set(key, list);
    this.rebuildList();
  }

  unloadChunk(cx, cz) {
    if (this.chunkBrushes.delete(`${cx},${cz}`)) {
      this.rebuildList();
    }
  }

  rebuildList() {
    const out = this.staticBrushes.slice();
    for (const arr of this.chunkBrushes.values()) {
      for (let i = 0; i < arr.length; i++) out.push(arr[i]);
    }
    this.brushes = out;
  }

  /**
   * Sweeps player hull centered horizontally at (sx, sz) with feet at sy, halfWidth hw, height h,
   * from (sx, sy, sz) to (ex, ey, ez) against all brushes using Minkowski plane expansion.
   */
  traceHull(sx, sy, sz, ex, ey, ez, hw, h) {
    const minSweepX = Math.min(sx, ex) - hw - 1;
    const maxSweepX = Math.max(sx, ex) + hw + 1;
    const minSweepY = Math.min(sy, ey) - 1;
    const maxSweepY = Math.max(sy, ey) + h + 1;
    const minSweepZ = Math.min(sz, ez) - hw - 1;
    const maxSweepZ = Math.max(sz, ez) + hw + 1;

    let bestFraction = 1.0;
    let bestNx = 0;
    let bestNy = 0;
    let bestNz = 0;
    let startSolid = false;
    let allSolid = false;

    const brushes = this.brushes;
    for (let bi = 0; bi < brushes.length; bi++) {
      const brush = brushes[bi];
      if (
        brush.maxX < minSweepX || brush.minX > maxSweepX ||
        brush.maxY < minSweepY || brush.minY > maxSweepY ||
        brush.maxZ < minSweepZ || brush.minZ > maxSweepZ
      ) {
        continue;
      }

      let enterFrac = -1.0;
      let leaveFrac = 1.0;
      let startsOut = false;
      let getsOut = false;
      let hitNx = 0;
      let hitNy = 0;
      let hitNz = 0;
      let missed = false;

      const planes = brush.planes;
      for (let pi = 0; pi < planes.length; pi++) {
        const pl = planes[pi];
        // Minkowski expansion of hull [-hw..hw, 0..h, -hw..hw] along outward normal (nx, ny, nz):
        // deepest corner into -n gives positive support offset:
        const offset = Math.abs(pl.nx) * hw + Math.abs(pl.nz) * hw + (pl.ny < 0 ? -pl.ny * h : 0);
        const dist = pl.d + offset;

        const d1 = pl.nx * sx + pl.ny * sy + pl.nz * sz - dist;
        const d2 = pl.nx * ex + pl.ny * ey + pl.nz * ez - dist;

        if (d1 >= -CONTACT_TOLERANCE) startsOut = true;
        if (d2 >= -CONTACT_TOLERANCE) getsOut = true;

        if (d1 > 0 && d2 >= d1 - PARALLEL_TOLERANCE) {
          missed = true;
          break;
        }
        if (d1 <= 0 && d2 <= 0) continue;

        if (d1 > d2) {
          // Entering
          const f = (d1 - DIST_EPSILON) / (d1 - d2);
          if (f > enterFrac) {
            enterFrac = f;
            hitNx = pl.nx;
            hitNy = pl.ny;
            hitNz = pl.nz;
          }
        } else {
          // Leaving
          const f = (d1 + DIST_EPSILON) / (d1 - d2);
          if (f < leaveFrac) {
            leaveFrac = f;
          }
        }
      }

      if (missed) continue;

      if (!startsOut) {
        startSolid = true;
        if (!getsOut) allSolid = true;
        continue;
      }

      if (enterFrac < leaveFrac && enterFrac > -1.0 && enterFrac < bestFraction) {
        bestFraction = Math.max(0.0, enterFrac);
        bestNx = hitNx;
        bestNy = hitNy;
        bestNz = hitNz;
      }
    }

    return {
      fraction: bestFraction,
      endX: sx + (ex - sx) * bestFraction,
      endY: sy + (ey - sy) * bestFraction,
      endZ: sz + (ez - sz) * bestFraction,
      nx: bestNx,
      ny: bestNy,
      nz: bestNz,
      startSolid,
      allSolid,
      hit: bestFraction < 1.0,
    };
  }
}

// ---- Source FullWalkMove Physics (1:1 port of CsGameMovement.java) --------------------------

export function createPlayerState(x = 0, y = 0, z = 0) {
  return {
    origin: { x: x * UNITS_PER_BLOCK, y: y * UNITS_PER_BLOCK, z: z * UNITS_PER_BLOCK },
    velocity: { x: 0, y: 0, z: 0 },
    grounded: false,
    groundNormalY: 0,
    surfing: false,
    stamina: 0,
    jumpHeldLastStep: false,
    jumpedThisStep: false,
    landedThisStep: false,
  };
}

function clampAxis(value, max) {
  if (!Number.isFinite(value)) return 0.0;
  if (value > max) return max;
  if (value < -max) return -max;
  return value;
}

function checkVelocity(v, params) {
  const max = params.maxVelocity;
  v.x = clampAxis(v.x, max);
  v.y = clampAxis(v.y, max);
  v.z = clampAxis(v.z, max);
}

function airborneSurfaceFriction(catVy) {
  return catVy > 0.0 && catVy <= NON_JUMP_VELOCITY ? RISING_AIR_FRICTION : 1.0;
}

export function staminaSpeedRatio(stamina) {
  return stamina > 0.0 ? (STAMINA_RANGE - stamina) / STAMINA_RANGE : 1.0;
}

function effectiveMaxSpeed(input, params) {
  const max = input.maxSpeed;
  if (input.ducked) return max * params.duckSpeedModifier;
  if (input.walk) return max * params.walkSpeedModifier;
  return max;
}

function clipVelocity(inX, inY, inZ, nx, ny, nz, overbounce) {
  const backoff = (inX * nx + inY * ny + inZ * nz) * overbounce;
  let ox = inX - nx * backoff;
  let oy = inY - ny * backoff;
  let oz = inZ - nz * backoff;
  const adjust = ox * nx + oy * ny + oz * nz;
  if (adjust < 0.0) {
    ox -= nx * adjust;
    oy -= ny * adjust;
    oz -= nz * adjust;
  }
  return { x: ox, y: oy, z: oz };
}

function wishVelocity(input) {
  const yaw = (input.yawDegrees * Math.PI) / 180;
  const sin = Math.sin(yaw);
  const cos = Math.cos(yaw);
  const fmove = input.forwardMove;
  const smove = input.sideMove;
  const wx = -sin * fmove - cos * smove;
  const wz = cos * fmove - sin * smove;
  return { x: wx, z: wz, speed: Math.hypot(wx, wz) };
}

function tryPlayerMove(state, input, world, dt) {
  const origin = state.origin;
  const v = state.velocity;
  const px = [];
  const py = [];
  const pz = [];

  let origX = v.x;
  let origY = v.y;
  let origZ = v.z;
  const primalX = v.x;
  const primalY = v.y;
  const primalZ = v.z;
  let allFraction = 0.0;
  let timeLeft = dt;

  for (let bump = 0; bump < MAX_BUMPS; bump++) {
    if (v.x === 0 && v.y === 0 && v.z === 0) break;
    const endX = origin.x + timeLeft * v.x;
    const endY = origin.y + timeLeft * v.y;
    const endZ = origin.z + timeLeft * v.z;
    const pm = world.traceHull(origin.x, origin.y, origin.z, endX, endY, endZ, input.halfWidth, input.height);
    allFraction += pm.fraction;

    if (pm.allSolid) {
      v.x = v.y = v.z = 0;
      return;
    }

    if (pm.fraction > 0) {
      origin.x = pm.endX;
      origin.y = pm.endY;
      origin.z = pm.endZ;
      origX = v.x;
      origY = v.y;
      origZ = v.z;
      px.length = py.length = pz.length = 0;
    }

    if (pm.fraction === 1.0) break;

    if (pm.ny > 0 && pm.ny < WALKABLE_NORMAL) {
      state.surfing = true;
    }
    timeLeft -= timeLeft * pm.fraction;

    if (px.length >= MAX_CLIP_PLANES) {
      v.x = v.y = v.z = 0;
      break;
    }
    px.push(pm.nx);
    py.push(pm.ny);
    pz.push(pm.nz);

    if (px.length === 1 && !state.grounded) {
      const c = clipVelocity(origX, origY, origZ, px[0], py[0], pz[0], 1.0);
      v.x = origX = c.x;
      v.y = origY = c.y;
      v.z = origZ = c.z;
    } else {
      let i;
      for (i = 0; i < px.length; i++) {
        const c = clipVelocity(origX, origY, origZ, px[i], py[i], pz[i], 1.0);
        v.x = c.x;
        v.y = c.y;
        v.z = c.z;
        let j;
        for (j = 0; j < px.length; j++) {
          if (j !== i && v.x * px[j] + v.y * py[j] + v.z * pz[j] < 0) break;
        }
        if (j === px.length) break;
      }
      if (i === px.length) {
        if (px.length !== 2) {
          v.x = v.y = v.z = 0;
          break;
        }
        let dx = py[0] * pz[1] - pz[0] * py[1];
        let dy = pz[0] * px[1] - px[0] * pz[1];
        let dz = px[0] * py[1] - py[0] * px[1];
        const len = Math.hypot(dx, dy, dz);
        if (len > 0) {
          dx /= len;
          dy /= len;
          dz /= len;
        }
        const d = dx * v.x + dy * v.y + dz * v.z;
        v.x = dx * d;
        v.y = dy * d;
        v.z = dz * d;
      }
      if (v.x * primalX + v.y * primalY + v.z * primalZ <= 0) {
        v.x = v.y = v.z = 0;
        break;
      }
    }
  }

  if (allFraction === 0) {
    v.x = v.y = v.z = 0;
  }
}

function stayOnGround(state, input, world) {
  const o = state.origin;
  const up = world.traceHull(o.x, o.y, o.z, o.x, o.y + 2.0, o.z, input.halfWidth, input.height);
  const down = world.traceHull(up.endX, up.endY, up.endZ, o.x, o.y - input.stepHeight, o.z, input.halfWidth, input.height);
  if (down.fraction > 0 && down.fraction < 1.0 && !down.startSolid && down.ny >= WALKABLE_NORMAL) {
    if (Math.abs(o.y - down.endY) > 0.5 * COORD_RESOLUTION) {
      o.x = down.endX;
      o.y = down.endY;
      o.z = down.endZ;
    }
  }
}

function stepMove(state, input, world, dt) {
  const o = state.origin;
  const v = state.velocity;
  const posX = o.x, posY = o.y, posZ = o.z;
  const velX = v.x, velY = v.y, velZ = v.z;

  tryPlayerMove(state, input, world, dt);
  const downX = o.x, downY = o.y, downZ = o.z;
  const downVx = v.x, downVy = v.y, downVz = v.z;

  o.x = posX; o.y = posY; o.z = posZ;
  v.x = velX; v.y = velY; v.z = velZ;

  const step = input.stepHeight + DIST_EPSILON;
  const up = world.traceHull(o.x, o.y, o.z, o.x, o.y + step, o.z, input.halfWidth, input.height);
  if (!up.startSolid && !up.allSolid) {
    o.x = up.endX; o.y = up.endY; o.z = up.endZ;
  }

  tryPlayerMove(state, input, world, dt);

  const down = world.traceHull(o.x, o.y, o.z, o.x, o.y - step, o.z, input.halfWidth, input.height);
  if (down.ny < WALKABLE_NORMAL) {
    o.x = downX; o.y = downY; o.z = downZ;
    v.x = downVx; v.y = downVy; v.z = downVz;
    return;
  }
  if (!down.startSolid && !down.allSolid) {
    o.x = down.endX; o.y = down.endY; o.z = down.endZ;
  }
  const downDist = (downX - posX) ** 2 + (downZ - posZ) ** 2;
  const upDist = (o.x - posX) ** 2 + (o.z - posZ) ** 2;
  if (downDist > upDist) {
    o.x = downX; o.y = downY; o.z = downZ;
    v.x = downVx; v.y = downVy; v.z = downVz;
  } else {
    v.y = downVy;
  }
}

function categorize(state, input, world) {
  if (state.velocity.y > NON_JUMP_VELOCITY) {
    state.grounded = false;
    return;
  }
  const o = state.origin;
  const pm = world.traceHull(o.x, o.y, o.z, o.x, o.y - GROUND_PROBE, o.z, input.halfWidth, input.height);
  if (pm.hit && pm.ny >= WALKABLE_NORMAL) {
    state.grounded = true;
    state.groundNormalY = pm.ny;
    state.velocity.y = 0;
    return;
  }
  if (pm.hit && pm.ny > 0) {
    state.surfing = true;
  }
  const q = input.halfWidth * 0.5;
  for (const [ox, oz] of [[-q, -q], [q, q], [-q, q], [q, -q]]) {
    const qtr = world.traceHull(o.x + ox, o.y, o.z + oz, o.x + ox, o.y - GROUND_PROBE, o.z + oz, q, input.height);
    if (qtr.hit && qtr.ny >= WALKABLE_NORMAL) {
      state.grounded = true;
      state.groundNormalY = qtr.ny;
      state.velocity.y = 0;
      return;
    }
  }
  state.grounded = false;
}

export function stepCsMovement(state, input, params, world, dt) {
  const v = state.velocity;
  const wasGrounded = state.grounded;
  state.jumpedThisStep = false;
  state.landedThisStep = false;
  state.surfing = false;

  const fallVelocity = wasGrounded ? 0.0 : -v.y;
  if (state.stamina > 0.0) {
    state.stamina = Math.max(0.0, state.stamina - params.staminaRecoveryRate * dt);
  }
  state.stamina = Math.min(state.stamina, params.staminaMax);

  const surfaceFriction = wasGrounded
    ? (input.surfaceFriction ?? 1.0)
    : airborneSurfaceFriction(v.y + params.gravity * 0.5 * dt);

  checkVelocity(v, params);
  // StartGravity
  v.y -= params.gravity * 0.5 * dt;
  checkVelocity(v, params);

  // CheckJumpButton
  if (input.jump && state.grounded && (!state.jumpHeldLastStep || params.autoBunnyhopping)) {
    if (!params.enableBunnyhopping) {
      const cap = BUNNYJUMP_MAX_SPEED_FACTOR * BUNNYHOP_BASE_SPEED;
      const spd = Math.hypot(v.x, v.y, v.z);
      if (spd > cap) {
        const f = cap / spd;
        v.x *= f; v.y *= f; v.z *= f;
      }
    }
    state.grounded = false;
    const impulse = params.jumpImpulse * staminaSpeedRatio(state.stamina);
    if (input.ducked) v.y = impulse;
    else v.y += impulse;
    state.stamina = Math.min(params.staminaMax, state.stamina + params.staminaJumpCost * params.jumpImpulse);
    v.y -= params.gravity * 0.5 * dt;
    checkVelocity(v, params);
    state.jumpedThisStep = true;
  }

  // Friction on ground
  if (state.grounded) {
    v.y = 0.0;
    const speed = Math.hypot(v.x, v.y, v.z);
    if (speed >= 0.1) {
      const fr = params.friction * surfaceFriction;
      const control = speed < params.stopSpeed ? params.stopSpeed : speed;
      const drop = control * fr * dt;
      const newSpeed = Math.max(0.0, speed - drop);
      if (newSpeed !== speed) {
        const scale = newSpeed / speed;
        v.x *= scale; v.y *= scale; v.z *= scale;
      }
    }
  }
  checkVelocity(v, params);

  // WalkMove or AirMove
  const wish = wishVelocity(input);
  let wishX = 0, wishZ = 0;
  let wishSpeed = wish.speed;
  if (wishSpeed > 0) {
    wishX = wish.x / wishSpeed;
    wishZ = wish.z / wishSpeed;
  }
  const maxSpeed = effectiveMaxSpeed(input, params);
  if (wishSpeed > maxSpeed) wishSpeed = maxSpeed;

  if (state.grounded) {
    v.y = 0;
    const cur = v.x * wishX + v.z * wishZ;
    const add = wishSpeed - cur;
    if (add > 0) {
      const acc = Math.min(add, params.accelerate * dt * wishSpeed * surfaceFriction);
      v.x += acc * wishX;
      v.z += acc * wishZ;
    }
    const ratio = staminaSpeedRatio(state.stamina);
    if (ratio < 1.0) {
      const scale = Math.pow(ratio, dt * STAMINA_REFERENCE_RATE);
      v.x *= scale; v.z *= scale;
    }
    if (Math.hypot(v.x, v.y, v.z) < 1.0) {
      v.x = v.y = v.z = 0;
    } else {
      const o = state.origin;
      const destX = o.x + v.x * dt;
      const destZ = o.z + v.z * dt;
      const pm = world.traceHull(o.x, o.y, o.z, destX, o.y, destZ, input.halfWidth, input.height);
      if (pm.fraction === 1.0) {
        o.x = pm.endX; o.y = pm.endY; o.z = pm.endZ;
        stayOnGround(state, input, world);
      } else {
        stepMove(state, input, world, dt);
        stayOnGround(state, input, world);
      }
    }
  } else {
    // AirAccelerate
    const wishSpd = Math.min(wishSpeed, params.airMaxWishSpeed);
    const cur = v.x * wishX + v.z * wishZ;
    const add = wishSpd - cur;
    if (add > 0) {
      const acc = Math.min(add, params.airAccelerate * wishSpeed * dt * surfaceFriction);
      v.x += acc * wishX;
      v.z += acc * wishZ;
    }
    tryPlayerMove(state, input, world, dt);
  }

  categorize(state, input, world);
  checkVelocity(v, params);
  // FinishGravity
  v.y -= params.gravity * 0.5 * dt;
  checkVelocity(v, params);
  if (state.grounded) v.y = 0.0;

  if (state.grounded && !wasGrounded && !state.jumpedThisStep) {
    state.landedThisStep = true;
    if (fallVelocity > 0.0) {
      state.stamina = Math.min(params.staminaMax, state.stamina + params.staminaLandCost * fallVelocity);
    }
  }
  state.jumpHeldLastStep = Boolean(input.jump);
}
