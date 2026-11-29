// WebSocket <-> Live Fabric 1.21.1 CSMC Protocol Bridge.
// Connects a lightweight headless Minecraft 1.21.1 (protocol 767) client via minecraft-protocol + prismarine-chunk
// and streams compact voxel chunks, surf ramp planes, entity transforms, and CSMC custom payloads to the browser.

import mc from 'minecraft-protocol';
import createChunkClass from 'prismarine-chunk';
import createRegistry from 'prismarine-registry';
import { Vec3 } from 'vec3';
import {
  CSMC_CHANNELS,
  decodeCsmcCustomPayload,
  encodeChannelRegister,
  encodeGunAction,
  encodeKnifeAction,
  extractSurfRampPlanesFromNbt,
} from './csmc-protocol.mjs';

const MC_VERSION = '1.21.1';
const registry = createRegistry(MC_VERSION);
const ChunkColumn = createChunkClass(MC_VERSION);

// Compact palette mapping Minecraft block names to our RowdyCraft voxel material IDs
const BLOCK_NAME_TO_MAT = new Map([
  ['air', 0],
  ['cave_air', 0],
  ['void_air', 0],
  ['barrier', 0],
  ['smooth_stone', 1],
  ['stone', 1],
  ['cobblestone', 1],
  ['stone_bricks', 2],
  ['sandstone', 3],
  ['smooth_sandstone', 3],
  ['cut_sandstone', 3],
  ['chiseled_sandstone', 3],
  ['red_sandstone', 4],
  ['terracotta', 4],
  ['oak_planks', 5],
  ['spruce_planks', 5],
  ['dark_oak_planks', 5],
  ['barrel', 5],
  ['grass_block', 6],
  ['dirt', 7],
  ['sand', 8],
  ['obsidian', 9],
  ['bedrock', 9],
  ['black_concrete', 9],
  ['gray_concrete', 10],
  ['polished_deepslate', 10],
  ['deepslate_tiles', 10],
  ['blackstone', 10],
  ['white_concrete', 11],
  ['quartz_block', 11],
  ['quartz_pillar', 11],
  ['light_gray_concrete', 12],
  ['sea_lantern', 13],
  ['glowstone', 13],
  ['cyan_concrete', 14],
  ['lime_concrete', 15],
  ['yellow_concrete', 16],
  ['orange_concrete', 17],
  ['red_concrete', 18],
  ['blue_concrete', 19],
  ['glass', 20],
  ['white_stained_glass', 20],
]);

export function mapBlockNameToMat(name) {
  if (!name) return 0;
  const clean = name.startsWith('minecraft:') ? name.slice(10) : name;
  if (BLOCK_NAME_TO_MAT.has(clean)) return BLOCK_NAME_TO_MAT.get(clean);
  if (clean.includes('air') || clean.includes('sign') || clean.includes('plate') || clean.includes('torch')) return 0;
  if (clean.includes('surf_ramp')) return 0; // Rendered analytically from block entity planes
  if (clean.includes('sand')) return 3;
  if (clean.includes('wood') || clean.includes('log') || clean.includes('plank')) return 5;
  if (clean.includes('grass') || clean.includes('leaves')) return 6;
  if (clean.includes('lantern') || clean.includes('lamp')) return 13;
  if (clean.includes('cyan') || clean.includes('aqua')) return 14;
  if (clean.includes('lime') || clean.includes('green')) return 15;
  if (clean.includes('yellow') || clean.includes('gold')) return 16;
  if (clean.includes('orange')) return 17;
  if (clean.includes('red')) return 18;
  if (clean.includes('blue')) return 19;
  return 1;
}

function parseChatText(raw) {
  if (!raw) return '';
  if (typeof raw === 'string') {
    try {
      return parseChatText(JSON.parse(raw));
    } catch {
      return raw;
    }
  }
  if (typeof raw === 'object') {
    if (raw.type === 'string' && typeof raw.value === 'string') return raw.value;
    if (raw.type === 'compound' && raw.value) {
      const parts = [];
      if (raw.value.text?.value) parts.push(raw.value.text.value);
      if (raw.value.extra?.value?.value) {
        for (const item of raw.value.extra.value.value) parts.push(parseChatText(item));
      }
      return parts.join('');
    }
    let out = typeof raw.text === 'string' ? raw.text : '';
    if (Array.isArray(raw.extra)) out += raw.extra.map(parseChatText).join('');
    return out;
  }
  return String(raw);
}

/**
 * Extracts visible surface blocks + surf ramp block entities from a decoded prismarine-chunk column.
 * Sends a compact sparse array of `[x, y, z, matId]` for blocks that have at least one air neighbor.
 */
function extractChunkSurface(chunk, cx, cz, blockEntities) {
  const blocks = [];
  const ramps = [];
  const baseX = cx * 16;
  const baseZ = cz * 16;

  // Scan the vertical range where arenas/hub/surf courses live (-64..319)
  const minY = chunk.minY ?? -64;
  const maxY = minY + (chunk.worldHeight ?? 384);

  // First record any surf ramp block entities in this chunk
  const rampCoords = new Set();
  if (Array.isArray(blockEntities)) {
    for (const be of blockEntities) {
      const planes = extractSurfRampPlanesFromNbt(be.nbtData ?? be);
      if (!planes) continue;
      const lx = be.x & 15;
      const lz = be.z & 15;
      const wx = baseX + lx;
      const wy = be.y;
      const wz = baseZ + lz;
      rampCoords.add(`${wx},${wy},${wz}`);
      ramps.push({ x: wx, y: wy, z: wz, planes });
    }
  }

  // Only inspect non-empty sections for speed
  for (let sy = minY; sy < maxY; sy += 16) {
    let anySolid = false;
    // Quick sample check before scanning full 16x16x16 section
    const probePos = new Vec3(0, sy, 0);
    for (let y = sy; y < sy + 16; y++) {
      for (let z = 0; z < 16; z++) {
        for (let x = 0; x < 16; x++) {
          probePos.set(x, y, z);
          const stateId = chunk.getBlockStateId(probePos);
          if (stateId === 0) continue;
          const block = registry.blocksByStateId[stateId];
          const mat = mapBlockNameToMat(block?.name);
          if (mat === 0) continue;
          anySolid = true;

          // Surface cull inside the chunk (neighbors outside chunk are emitted as boundary faces)
          let exposed = x === 0 || x === 15 || z === 0 || z === 15 || y === minY || y === maxY - 1;
          if (!exposed) {
            const neighbors = [
              chunk.getBlockStateId(new Vec3(x + 1, y, z)),
              chunk.getBlockStateId(new Vec3(x - 1, y, z)),
              chunk.getBlockStateId(new Vec3(x, y + 1, z)),
              chunk.getBlockStateId(new Vec3(x, y - 1, z)),
              chunk.getBlockStateId(new Vec3(x, y, z + 1)),
              chunk.getBlockStateId(new Vec3(x, y, z - 1)),
            ];
            for (const nid of neighbors) {
              if (nid === 0 || mapBlockNameToMat(registry.blocksByStateId[nid]?.name) === 0) {
                exposed = true;
                break;
              }
            }
          }
          if (exposed) {
            blocks.push(baseX + x, y, baseZ + z, mat);
          }
        }
      }
      if (!anySolid && y === sy + 15) break;
    }
  }

  return { cx, cz, blocks, ramps };
}

export class FabricBridgeSession {
  constructor({ ws, username, host, port, onClose }) {
    this.ws = ws;
    this.username = username;
    this.host = host;
    this.port = port;
    this.onClose = onClose;
    this.client = null;
    this.closed = false;
    this.selfEntityId = null;
    this.playersByUuid = new Map();
    this.entities = new Map();
    this.sentChunks = new Set();
    this.pos = { x: 0, y: 64, z: 0, yaw: 0, pitch: 0, onGround: true };
  }

  send(msg) {
    if (this.closed || this.ws.readyState !== 1) return;
    this.ws.send(JSON.stringify(msg));
  }

  start() {
    this.send({
      type: 'status',
      stage: 'connecting',
      detail: `Bridging to Fabric 1.21.1 server ${this.host}:${this.port} as ${this.username}...`,
    });

    try {
      this.client = mc.createClient({
        host: this.host,
        port: this.port,
        username: this.username,
        version: MC_VERSION,
        auth: 'offline',
        hideErrors: true,
      });
    } catch (err) {
      this.fail(`Bridge failed to start: ${err.message}`);
      return;
    }

    const c = this.client;

    c.on('error', (err) => {
      this.fail(`Fabric server error (${this.host}:${this.port}): ${err.code || err.message}`);
    });

    c.on('end', (reason) => {
      if (!this.closed) {
        this.send({ type: 'error', message: `Disconnected from Fabric server: ${reason || 'connection closed'}` });
        this.close();
      }
    });

    c.on('kick_disconnect', (packet) => {
      this.fail(`Kicked by Fabric server: ${parseChatText(packet.reason)}`);
    });

    c.on('disconnect', (packet) => {
      this.fail(`Disconnected: ${parseChatText(packet.reason)}`);
    });

    c.on('login', (packet) => {
      this.selfEntityId = packet.entityId;
      // Advertise CSMC custom plugin channels to Fabric's ServerPlayNetworking
      try {
        c.write('custom_payload', {
          channel: 'minecraft:register',
          data: encodeChannelRegister(Object.values(CSMC_CHANNELS)),
        });
      } catch {
        // Non-fatal if server ignores register packet
      }

      this.send({
        type: 'welcome',
        mode: 'fabric',
        mapId: 'fabric_live',
        mapName: `Fabric 1.21.1 (${this.host}:${this.port})`,
        username: this.username,
        entityId: this.selfEntityId,
        movementMode: 'competitive',
      });
    });

    c.on('position', (packet) => {
      const flags = packet.flags ?? 0;
      const x = (flags & 0x01) ? this.pos.x + packet.x : packet.x;
      const y = (flags & 0x02) ? this.pos.y + packet.y : packet.y;
      const z = (flags & 0x04) ? this.pos.z + packet.z : packet.z;
      const yaw = (flags & 0x08) ? this.pos.yaw + packet.yaw : packet.yaw;
      const pitch = (flags & 0x10) ? this.pos.pitch + packet.pitch : packet.pitch;
      this.pos = { x, y, z, yaw, pitch, onGround: false };

      if (packet.teleportId != null) {
        c.write('teleport_confirm', { teleportId: packet.teleportId });
      }
      this.send({ type: 'teleport', x, y, z, yaw, pitch });
    });

    c.on('map_chunk', (packet) => {
      try {
        const col = new ChunkColumn({ minY: -64, worldHeight: 384 });
        col.load(packet.chunkData, packet.bitMap, true);
        const key = `${packet.x},${packet.z}`;
        this.sentChunks.add(key);
        const surface = extractChunkSurface(col, packet.x, packet.z, packet.blockEntities);
        if (surface.blocks.length > 0 || surface.ramps.length > 0) {
          this.send({ type: 'chunk', ...surface });
        }
      } catch {
        // Skip malformed or unsupported modded sections gracefully
      }
    });

    c.on('unload_chunk', (packet) => {
      const key = `${packet.chunkX},${packet.chunkZ}`;
      if (this.sentChunks.delete(key)) {
        this.send({ type: 'chunk_unload', cx: packet.chunkX, cz: packet.chunkZ });
      }
    });

    c.on('block_change', (packet) => {
      const block = registry.blocksByStateId[packet.type];
      this.send({
        type: 'block_change',
        x: packet.location.x,
        y: packet.location.y,
        z: packet.location.z,
        mat: mapBlockNameToMat(block?.name),
      });
    });

    c.on('tile_entity_data', (packet) => {
      const planes = extractSurfRampPlanesFromNbt(packet.nbtData);
      if (planes && packet.location) {
        this.send({
          type: 'surf_ramp_update',
          x: packet.location.x,
          y: packet.location.y,
          z: packet.location.z,
          planes,
        });
      }
    });

    c.on('player_info', (packet) => {
      if (!Array.isArray(packet.data)) return;
      for (const entry of packet.data) {
        if (entry.uuid && entry.player?.name) {
          this.playersByUuid.set(entry.uuid, entry.player.name);
        }
      }
    });

    c.on('spawn_entity', (packet) => {
      // Track remote players (player entity type in 1.21.1)
      const ent = {
        id: packet.entityId,
        uuid: packet.objectUUID,
        name: this.playersByUuid.get(packet.objectUUID) || `Entity_${packet.entityId}`,
        x: packet.x,
        y: packet.y,
        z: packet.z,
        yaw: (packet.yaw ?? 0) * (360 / 256),
        pitch: (packet.pitch ?? 0) * (360 / 256),
        isPlayer: this.playersByUuid.has(packet.objectUUID),
      };
      if (ent.isPlayer && ent.id !== this.selfEntityId) {
        this.entities.set(ent.id, ent);
        this.send({ type: 'player_join', player: ent });
      }
    });

    c.on('rel_entity_move', (packet) => {
      const ent = this.entities.get(packet.entityId);
      if (!ent) return;
      ent.x += packet.dX / 4096;
      ent.y += packet.dY / 4096;
      ent.z += packet.dZ / 4096;
      this.send({ type: 'player_move', id: ent.id, x: ent.x, y: ent.y, z: ent.z, yaw: ent.yaw, pitch: ent.pitch });
    });

    c.on('entity_move_look', (packet) => {
      const ent = this.entities.get(packet.entityId);
      if (!ent) return;
      ent.x += packet.dX / 4096;
      ent.y += packet.dY / 4096;
      ent.z += packet.dZ / 4096;
      ent.yaw = (packet.yaw ?? 0) * (360 / 256);
      ent.pitch = (packet.pitch ?? 0) * (360 / 256);
      this.send({ type: 'player_move', id: ent.id, x: ent.x, y: ent.y, z: ent.z, yaw: ent.yaw, pitch: ent.pitch });
    });

    c.on('entity_teleport', (packet) => {
      const ent = this.entities.get(packet.entityId);
      if (!ent) return;
      ent.x = packet.x;
      ent.y = packet.y;
      ent.z = packet.z;
      ent.yaw = (packet.yaw ?? 0) * (360 / 256);
      ent.pitch = (packet.pitch ?? 0) * (360 / 256);
      this.send({ type: 'player_move', id: ent.id, x: ent.x, y: ent.y, z: ent.z, yaw: ent.yaw, pitch: ent.pitch });
    });

    c.on('entity_destroy', (packet) => {
      const ids = packet.entityIds ?? [];
      for (const id of ids) {
        if (this.entities.delete(id)) {
          this.send({ type: 'player_leave', id });
        }
      }
    });

    c.on('update_health', (packet) => {
      this.send({
        type: 'health',
        health: Math.round((packet.health ?? 20) * 5),
        food: packet.food ?? 20,
      });
    });

    c.on('action_bar', (packet) => {
      const text = parseChatText(packet.text);
      if (text) this.send({ type: 'actionbar', text });
    });

    c.on('system_chat', (packet) => {
      const text = parseChatText(packet.content);
      if (text) this.send({ type: packet.isActionBar ? 'actionbar' : 'feed', text });
    });

    c.on('custom_payload', (packet) => {
      if (!packet.channel?.startsWith('csmc:')) return;
      try {
        const decoded = decodeCsmcCustomPayload(packet.channel, packet.data);
        if (decoded) this.send(decoded);
      } catch {
        // Ignore unknown/malformed CSMC packets
      }
    });
  }

  handleClientMessage(msg) {
    if (!this.client || this.closed) return;
    try {
      if (msg.type === 'move') {
        this.pos.x = msg.x;
        this.pos.y = msg.y;
        this.pos.z = msg.z;
        this.pos.yaw = msg.yaw;
        this.pos.pitch = msg.pitch;
        this.pos.onGround = Boolean(msg.onGround);
        this.client.write('position_look', {
          x: msg.x,
          y: msg.y,
          z: msg.z,
          yaw: msg.yaw,
          pitch: msg.pitch,
          onGround: Boolean(msg.onGround),
        });
      } else if (msg.type === 'gun_action') {
        this.client.write('custom_payload', {
          channel: CSMC_CHANNELS.GUN_ACTION,
          data: encodeGunAction(msg.action),
        });
      } else if (msg.type === 'knife_action') {
        this.client.write('custom_payload', {
          channel: CSMC_CHANNELS.KNIFE_ACTION,
          data: encodeKnifeAction(msg.action),
        });
      } else if (msg.type === 'slot') {
        this.client.write('held_item_slot', { slotId: Math.max(0, Math.min(8, msg.slot | 0)) });
      } else if (msg.type === 'chat' && typeof msg.text === 'string') {
        if (msg.text.startsWith('/')) {
          this.client.write('chat_command', { command: msg.text.slice(1) });
        } else {
          this.client.write('chat_message', {
            message: msg.text.slice(0, 256),
            timestamp: BigInt(Date.now()),
            salt: 0n,
            offset: 0,
            acknowledged: Buffer.alloc(3),
          });
        }
      }
    } catch {
      // Ignore write errors while closing
    }
  }

  fail(message) {
    this.send({ type: 'error', message });
    this.close();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.client?.end();
    } catch {}
    this.client = null;
    this.onClose?.();
  }
}
