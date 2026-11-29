import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BufWriter,
  CSMC_CHANNELS,
  decodeAmmoHud,
  decodeCsmcCustomPayload,
  decodeGunInspect,
  decodeGunRecoil,
  decodeGunSound,
  decodeKnifeEvent,
  decodeMovementState,
  decodeScopeState,
  encodeChannelRegister,
  encodeGunAction,
  encodeKnifeAction,
  encodeMovementState,
  extractSurfRampPlanesFromNbt,
  GUN_ACTION,
  KNIFE_ACTION,
} from '../bridge/csmc-protocol.mjs';

test('encodes C2S gun_action and knife_action matching Java StreamCodec', () => {
  const fireBuf = encodeGunAction(GUN_ACTION.PRESS);
  assert.equal(fireBuf.length, 1);
  assert.equal(fireBuf[0], 1);

  const zoomBuf = encodeGunAction(GUN_ACTION.ZOOM);
  assert.equal(zoomBuf[0], 4);

  const stabBuf = encodeKnifeAction(KNIFE_ACTION.STAB);
  assert.equal(stabBuf.length, 1);
  assert.equal(stabBuf[0], 1);
});

test('encodes minecraft:register channel list as NUL-separated UTF-8', () => {
  const buf = encodeChannelRegister([CSMC_CHANNELS.GUN_ACTION, CSMC_CHANNELS.MOVEMENT_STATE]);
  assert.equal(buf.toString('utf8'), 'csmc:gun_action\0csmc:movement_state');
});

test('decodes AmmoHudPayload including magazine+1 wire offset', () => {
  const buf = new BufWriter()
    .writeVarInt(0)
    .writeResourceLocation('csmc:ak47')
    .writeVarInt(30 + 1) // magazine + 1
    .writeVarInt(30)
    .writeVarInt(90)
    .writeBoolean(false)
    .writeVarInt(1) // NOTICE_NO_AMMO
    .toBuffer();

  const decoded = decodeAmmoHud(buf);
  assert.deepEqual(decoded, {
    slot: 0,
    weaponId: 'csmc:ak47',
    magazine: 30,
    capacity: 30,
    reserve: 90,
    reloading: false,
    notice: 'no_ammo',
  });
});

test('decodes GunSoundPayload, GunRecoilPayload, GunInspectPayload, ScopeStatePayload, KnifeEventPayload', () => {
  const soundBuf = new BufWriter()
    .writeUtf('ak47')
    .writeByte(0)
    .writeDouble(10.5)
    .writeDouble(64.0)
    .writeDouble(-22.25)
    .writeVarInt(42)
    .writeVarInt(0)
    .writeVarInt(7)
    .writeVarInt(29 + 1)
    .writeVarInt(0)
    .toBuffer();
  const s = decodeGunSound(soundBuf);
  assert.equal(s.weapon, 'ak47');
  assert.equal(s.event, 'fire');
  assert.equal(s.shooter, 42);
  assert.equal(s.magazine, 29);

  const recoilBuf = new BufWriter().writeFloat(-1.5).writeFloat(0.25).toBuffer();
  const r = decodeGunRecoil(recoilBuf);
  assert.ok(Math.abs(r.pitch + 1.5) < 1e-5);
  assert.ok(Math.abs(r.yaw - 0.25) < 1e-5);

  const inspectBuf = new BufWriter()
    .writeVarInt(9)
    .writeResourceLocation('csmc:awp')
    .writeVarInt(1)
    .writeBoolean(true)
    .toBuffer();
  assert.deepEqual(decodeGunInspect(inspectBuf), {
    entityId: 9,
    weaponId: 'csmc:awp',
    slot: 1,
    active: true,
  });

  const scopeBuf = new BufWriter()
    .writeVarInt(1)
    .writeResourceLocation('csmc:awp')
    .writeVarInt(2)
    .writeVarInt(2)
    .writeFloat(15.0)
    .writeFloat(0.08)
    .toBuffer();
  const sc = decodeScopeState(scopeBuf);
  assert.equal(sc.level, 2);
  assert.equal(sc.fov, 15.0);

  const knifeBuf = new BufWriter()
    .writeUtf('knife_karambit')
    .writeUtf('backstab')
    .writeVarInt(12)
    .writeDouble(1)
    .writeDouble(2)
    .writeDouble(3)
    .toBuffer();
  assert.deepEqual(decodeKnifeEvent(knifeBuf), {
    knifeId: 'knife_karambit',
    event: 'backstab',
    entityId: 12,
    x: 1,
    y: 2,
    z: 3,
  });
});

test('round-trips MovementStatePayload (active and off)', () => {
  const activePayload = {
    params: {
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
    heldMaxSpeed: 215,
  };
  const encoded = encodeMovementState(activePayload);
  const decoded = decodeCsmcCustomPayload(CSMC_CHANNELS.MOVEMENT_STATE, encoded);
  assert.equal(decoded.type, 'movement_state');
  assert.deepEqual(decoded.params, activePayload.params);
  assert.equal(decoded.heldMaxSpeed, 215);

  const offEncoded = encodeMovementState({ params: null, heldMaxSpeed: 250 });
  const offDecoded = decodeMovementState(offEncoded);
  assert.equal(offDecoded.params, null);
  assert.equal(offDecoded.heldMaxSpeed, 250);
});

test('extracts SurfRampBlockEntity planes from Minecraft NBT', () => {
  const nbt = {
    type: 'compound',
    value: {
      planes: {
        type: 'list',
        value: {
          type: 'compound',
          value: [
            { nx: { value: -0.894427 }, ny: { value: 0.447214 }, nz: { value: 0 }, d: { value: 0.25 } },
          ],
        },
      },
    },
  };
  const planes = extractSurfRampPlanesFromNbt(nbt);
  assert.equal(planes.length, 1);
  assert.ok(Math.abs(planes[0].nx + 0.894427) < 1e-6);
  assert.equal(extractSurfRampPlanesFromNbt({}), null);
});
