// Binary codecs for CSMC Fabric 1.21.1 CustomPacketPayloads (matching RegistryFriendlyByteBuf).
// Every channel name and field layout mirrors mod/src/main/java/dev/csmc/network/* and movement/MovementStatePayload.java.

export const CSMC_CHANNELS = Object.freeze({
  // Client -> Server
  GUN_ACTION: 'csmc:gun_action',
  KNIFE_ACTION: 'csmc:knife_action',
  // Server -> Client
  AMMO_HUD: 'csmc:ammo_hud',
  GUN_SOUND: 'csmc:gun_sound',
  GUN_RECOIL: 'csmc:gun_recoil',
  GUN_INSPECT: 'csmc:gun_inspect',
  SCOPE_STATE: 'csmc:scope_state',
  KNIFE_EVENT: 'csmc:knife_event',
  MOVEMENT_STATE: 'csmc:movement_state',
});

export const GUN_ACTION = Object.freeze({
  RELEASE: 0,
  PRESS: 1,
  RELOAD: 2,
  INSPECT: 3,
  ZOOM: 4,
});

export const KNIFE_ACTION = Object.freeze({
  SLASH: 0,
  STAB: 1,
});

export const GUN_SOUND_EVENT = Object.freeze({
  0: 'fire',
  1: 'reload_start',
  2: 'reload_end',
  3: 'reload_cancel',
  4: 'draw',
  5: 'zoom_in',
  6: 'zoom_out',
});

export const AMMO_NOTICE = Object.freeze({
  0: 'none',
  1: 'no_ammo',
  2: 'reload_cancelled',
});

// ---- Minecraft ByteBuf primitives -----------------------------------------------------------

export class BufReader {
  constructor(buf) {
    this.buf = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
    this.offset = 0;
  }

  readByte() {
    const v = this.buf.readInt8(this.offset);
    this.offset += 1;
    return v;
  }

  readUByte() {
    const v = this.buf.readUInt8(this.offset);
    this.offset += 1;
    return v;
  }

  readBoolean() {
    return this.readUByte() !== 0;
  }

  readFloat() {
    const v = this.buf.readFloatBE(this.offset);
    this.offset += 4;
    return v;
  }

  readDouble() {
    const v = this.buf.readDoubleBE(this.offset);
    this.offset += 8;
    return v;
  }

  readVarInt() {
    let numRead = 0;
    let result = 0;
    while (true) {
      if (numRead >= 5) throw new RangeError('VarInt is too big');
      const read = this.readUByte();
      result |= (read & 0x7f) << (7 * numRead);
      numRead++;
      if ((read & 0x80) === 0) break;
    }
    return result | 0;
  }

  readUtf(maxLen = 32767) {
    const byteLen = this.readVarInt();
    if (byteLen < 0 || byteLen > maxLen * 4 || this.offset + byteLen > this.buf.length) {
      throw new RangeError(`Invalid UTF string length: ${byteLen}`);
    }
    const str = this.buf.toString('utf8', this.offset, this.offset + byteLen);
    this.offset += byteLen;
    return str;
  }

  readResourceLocation() {
    return this.readUtf(32767);
  }
}

export class BufWriter {
  constructor() {
    this.parts = [];
  }

  writeByte(v) {
    const b = Buffer.allocUnsafe(1);
    b.writeInt8(v, 0);
    this.parts.push(b);
    return this;
  }

  writeUByte(v) {
    const b = Buffer.allocUnsafe(1);
    b.writeUInt8(v & 0xff, 0);
    this.parts.push(b);
    return this;
  }

  writeBoolean(v) {
    return this.writeUByte(v ? 1 : 0);
  }

  writeFloat(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeFloatBE(v, 0);
    this.parts.push(b);
    return this;
  }

  writeDouble(v) {
    const b = Buffer.allocUnsafe(8);
    b.writeDoubleBE(v, 0);
    this.parts.push(b);
    return this;
  }

  writeVarInt(value) {
    let v = value >>> 0;
    const bytes = [];
    while (true) {
      if ((v & ~0x7f) === 0) {
        bytes.push(v);
        break;
      }
      bytes.push((v & 0x7f) | 0x80);
      v >>>= 7;
    }
    this.parts.push(Buffer.from(bytes));
    return this;
  }

  writeUtf(str) {
    const data = Buffer.from(String(str), 'utf8');
    this.writeVarInt(data.length);
    this.parts.push(data);
    return this;
  }

  writeResourceLocation(rl) {
    return this.writeUtf(rl);
  }

  toBuffer() {
    return Buffer.concat(this.parts);
  }
}

// ---- Encoders (C2S) -------------------------------------------------------------------------

export function encodeGunAction(action) {
  return new BufWriter().writeUByte(action).toBuffer();
}

export function encodeKnifeAction(action) {
  return new BufWriter().writeByte(action).toBuffer();
}

/**
 * Builds the `minecraft:register` plugin channel payload (NUL-separated channel list)
 * so Fabric's ServerPlayNetworking recognizes this client supports CSMC channels.
 */
export function encodeChannelRegister(channels) {
  return Buffer.from(channels.join('\0'), 'utf8');
}

// ---- Decoders (S2C) -------------------------------------------------------------------------

export function decodeAmmoHud(buf) {
  const r = new BufReader(buf);
  const slot = r.readVarInt();
  const weaponId = r.readResourceLocation();
  const magazine = r.readVarInt() - 1;
  const capacity = r.readVarInt();
  const reserve = r.readVarInt();
  const reloading = r.readBoolean();
  const noticeCode = r.readVarInt();
  return {
    slot,
    weaponId,
    magazine,
    capacity,
    reserve,
    reloading,
    notice: AMMO_NOTICE[noticeCode] ?? 'none',
  };
}

export function decodeGunSound(buf) {
  const r = new BufReader(buf);
  const weapon = r.readUtf(64);
  const eventCode = r.readByte();
  const x = r.readDouble();
  const y = r.readDouble();
  const z = r.readDouble();
  const shooter = r.readVarInt();
  const durationTicks = r.readVarInt();
  const sequence = r.readVarInt();
  const magazine = r.readVarInt() - 1;
  const rounds = r.readVarInt();
  return {
    weapon,
    eventCode,
    event: GUN_SOUND_EVENT[eventCode] ?? 'fire',
    x,
    y,
    z,
    shooter,
    durationTicks,
    sequence,
    magazine,
    rounds,
  };
}

export function decodeGunRecoil(buf) {
  const r = new BufReader(buf);
  return {
    pitch: r.readFloat(),
    yaw: r.readFloat(),
  };
}

export function decodeGunInspect(buf) {
  const r = new BufReader(buf);
  return {
    entityId: r.readVarInt(),
    weaponId: r.readResourceLocation(),
    slot: r.readVarInt(),
    active: r.readBoolean(),
  };
}

export function decodeScopeState(buf) {
  const r = new BufReader(buf);
  return {
    slot: r.readVarInt(),
    weaponId: r.readResourceLocation(),
    level: r.readVarInt(),
    levels: r.readVarInt(),
    fov: r.readFloat(),
    timeS: r.readFloat(),
  };
}

export function decodeKnifeEvent(buf) {
  const r = new BufReader(buf);
  return {
    knifeId: r.readUtf(64),
    event: r.readUtf(16),
    entityId: r.readVarInt(),
    x: r.readDouble(),
    y: r.readDouble(),
    z: r.readDouble(),
  };
}

export function decodeMovementState(buf) {
  const r = new BufReader(buf);
  const hasParams = r.readBoolean();
  let params = null;
  if (hasParams) {
    params = {
      gravity: r.readDouble(),
      accelerate: r.readDouble(),
      airAccelerate: r.readDouble(),
      airMaxWishSpeed: r.readDouble(),
      friction: r.readDouble(),
      stopSpeed: r.readDouble(),
      maxVelocity: r.readDouble(),
      jumpImpulse: r.readDouble(),
      enableBunnyhopping: r.readBoolean(),
      autoBunnyhopping: r.readBoolean(),
      staminaMax: r.readDouble(),
      staminaJumpCost: r.readDouble(),
      staminaLandCost: r.readDouble(),
      staminaRecoveryRate: r.readDouble(),
      duckSpeedModifier: r.readDouble(),
      walkSpeedModifier: r.readDouble(),
      tickRate: r.readVarInt(),
    };
  }
  const heldMaxSpeed = r.readDouble();
  return { params, heldMaxSpeed };
}

export function encodeMovementState(payload) {
  const w = new BufWriter();
  const p = payload.params;
  w.writeBoolean(p != null);
  if (p != null) {
    w.writeDouble(p.gravity);
    w.writeDouble(p.accelerate);
    w.writeDouble(p.airAccelerate);
    w.writeDouble(p.airMaxWishSpeed);
    w.writeDouble(p.friction);
    w.writeDouble(p.stopSpeed);
    w.writeDouble(p.maxVelocity);
    w.writeDouble(p.jumpImpulse);
    w.writeBoolean(Boolean(p.enableBunnyhopping));
    w.writeBoolean(Boolean(p.autoBunnyhopping));
    w.writeDouble(p.staminaMax);
    w.writeDouble(p.staminaJumpCost);
    w.writeDouble(p.staminaLandCost);
    w.writeDouble(p.staminaRecoveryRate);
    w.writeDouble(p.duckSpeedModifier);
    w.writeDouble(p.walkSpeedModifier);
    w.writeVarInt(p.tickRate);
  }
  w.writeDouble(payload.heldMaxSpeed);
  return w.toBuffer();
}

export function decodeCsmcCustomPayload(channel, data) {
  switch (channel) {
    case CSMC_CHANNELS.AMMO_HUD:
      return { type: 'ammo_hud', ...decodeAmmoHud(data) };
    case CSMC_CHANNELS.GUN_SOUND:
      return { type: 'gun_sound', ...decodeGunSound(data) };
    case CSMC_CHANNELS.GUN_RECOIL:
      return { type: 'gun_recoil', ...decodeGunRecoil(data) };
    case CSMC_CHANNELS.GUN_INSPECT:
      return { type: 'gun_inspect', ...decodeGunInspect(data) };
    case CSMC_CHANNELS.SCOPE_STATE:
      return { type: 'scope_state', ...decodeScopeState(data) };
    case CSMC_CHANNELS.KNIFE_EVENT:
      return { type: 'knife_event', ...decodeKnifeEvent(data) };
    case CSMC_CHANNELS.MOVEMENT_STATE:
      return { type: 'movement_state', ...decodeMovementState(data) };
    default:
      return null;
  }
}

/**
 * Extracts block-local surf ramp planes from a Minecraft 1.21.1 block entity NBT payload
 * (`SurfRampBlockEntity`: `planes: [{nx, ny, nz, d}, ...]`).
 */
export function extractSurfRampPlanesFromNbt(nbt) {
  if (!nbt || typeof nbt !== 'object') return null;
  const root = nbt.value && typeof nbt.value === 'object' ? nbt.value : nbt;
  const planesTag = root.planes;
  const entries = planesTag?.value?.value ?? planesTag?.value ?? (Array.isArray(planesTag) ? planesTag : null);
  if (!Array.isArray(entries) || entries.length < 1 || entries.length > 4) return null;
  const out = [];
  for (const entry of entries) {
    const v = entry?.value ?? entry;
    const nx = Number(v?.nx?.value ?? v?.nx);
    const ny = Number(v?.ny?.value ?? v?.ny);
    const nz = Number(v?.nz?.value ?? v?.nz);
    const d = Number(v?.d?.value ?? v?.d);
    if (![nx, ny, nz, d].every(Number.isFinite)) return null;
    out.push({ nx, ny, nz, d });
  }
  return out;
}
