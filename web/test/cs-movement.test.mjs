import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CollisionWorld,
  createPlayerState,
  PRESETS,
  stepCsMovement,
  UNITS_PER_BLOCK,
} from '../public/js/cs-movement.js';

function makeInput(overrides = {}) {
  return {
    forwardMove: 0,
    sideMove: 0,
    yawDegrees: 0,
    jump: false,
    ducked: false,
    walk: false,
    maxSpeed: 215,
    halfWidth: 0.3 * UNITS_PER_BLOCK,
    height: 1.8 * UNITS_PER_BLOCK,
    stepHeight: 0.6 * UNITS_PER_BLOCK,
    surfaceFriction: 1.0,
    ...overrides,
  };
}

test('ground acceleration reaches held weapon maxSpeed (AK-47 215 u/s)', () => {
  const world = new CollisionWorld();
  world.loadMap([{ x0: -50, y0: -2, z0: -50, x1: 50, y1: 0, z1: 50 }], []);
  const state = createPlayerState(0, 0.01, 0);
  const dt = 1 / 64;

  // Settle on ground then hold forward
  for (let i = 0; i < 64; i++) {
    stepCsMovement(state, makeInput({ forwardMove: 450, maxSpeed: 215 }), PRESETS.competitive, world, dt);
  }
  assert.equal(state.grounded, true);
  const horiz = Math.hypot(state.velocity.x, state.velocity.z);
  assert.ok(horiz > 210 && horiz <= 216, `expected ~215 u/s, got ${horiz}`);
});

test('bhop air-strafe climbs above 250 u/s', () => {
  const world = new CollisionWorld();
  world.loadMap([{ x0: -100, y0: -2, z0: -100, x1: 100, y1: 0, z1: 200 }], []);
  const state = createPlayerState(0, 0.01, 0);
  const dt = 1 / 128;

  // Run up to speed
  for (let i = 0; i < 80; i++) {
    stepCsMovement(state, makeInput({ forwardMove: 450, maxSpeed: 250 }), PRESETS.bhop, world, dt);
  }
  // Auto-bhop + right air-strafe while turning smoothly right
  let yaw = 0;
  let peakSpeed = 0;
  for (let i = 0; i < 160; i++) {
    yaw += 0.9;
    stepCsMovement(state, makeInput({ sideMove: 450, yawDegrees: yaw, jump: true, maxSpeed: 250 }), PRESETS.bhop, world, dt);
    peakSpeed = Math.max(peakSpeed, Math.hypot(state.velocity.x, state.velocity.z));
  }
  assert.ok(peakSpeed > 320, `expected bhop air-strafe > 320 u/s, got ${peakSpeed}`);
});

test('surf ramp (63.43 deg) glides smoothly along the slope and flags surfing=true', () => {
  const world = new CollisionWorld();
  // Stage-1-like ramp rising east: low edge at x=2, y=0, high edge at x=10, y=16, z=0..80
  world.loadMap([], [{ kind: 'ramp', x0: 2, y0: 0, z0: 0, x1: 10, y1: 16, z1: 80, dir: 'east', angle: 63.43 }]);

  // Drop player just beside the west face of the ramp with forward velocity along +Z
  const state = createPlayerState(4.2, 6.0, 2.0);
  state.velocity.z = 380;
  const dt = 1 / 85;
  let sawSurfing = false;
  for (let i = 0; i < 120; i++) {
    // Strafe right (-X is right at yaw 0? Wait: forward=+Z, right=-X, left=+X -> hold A (left) to press into +X east-rising ramp!)
    stepCsMovement(state, makeInput({ sideMove: -450, yawDegrees: 0, maxSpeed: 250 }), PRESETS.surf, world, dt);
    if (state.surfing) sawSurfing = true;
  }

  assert.equal(sawSurfing, true, 'expected player to enter surfing contact on 63.43 deg slope');
  assert.ok(state.origin.z / UNITS_PER_BLOCK > 12, `expected forward travel along ramp, z=${state.origin.z / UNITS_PER_BLOCK}`);
  assert.ok(state.velocity.z > 250, `expected maintained forward surf velocity, vz=${state.velocity.z}`);
});

test('competitive preset enforces bunnyhop cap and stamina penalty', () => {
  const world = new CollisionWorld();
  world.loadMap([{ x0: -100, y0: -2, z0: -100, x1: 100, y1: 0, z1: 100 }], []);
  const state = createPlayerState(0, 0.01, 0);
  state.grounded = true;
  state.velocity.z = 500; // Exceeds 1.1 * 260 = 286 u/s cap
  stepCsMovement(state, makeInput({ jump: true, maxSpeed: 250 }), PRESETS.competitive, world, 1 / 64);

  assert.equal(state.jumpedThisStep, true);
  assert.ok(state.velocity.z <= 287, `expected competitive bhop cap <= 286 u/s, got ${state.velocity.z}`);
  assert.ok(state.stamina > 0, 'expected stamina penalty on competitive jump');
});
