// Three.js WebGL2 Voxel & Analytic Surf Ramp Renderer styled in the RowdyCraft desert-dusk palette.
// Generates crisp 16x16 pixel-art procedural textures (zero external images) and renders both
// built-in arenas and live Fabric 1.21.1 streamed chunks + surf ramps.

import * as THREE from 'three';

function mulberry32(seed) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

function makePixelTexture(drawFn, repeat = true) {
  const canvas = document.createElement('canvas');
  canvas.width = 16;
  canvas.height = 16;
  const ctx = canvas.getContext('2d');
  drawFn(ctx);
  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestMipmapNearestFilter;
  tex.colorSpace = THREE.SRGBColorSpace;
  if (repeat) {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
  }
  return tex;
}

function noisyFill(ctx, baseRgb, spread, seed, borderColor = null) {
  const rand = mulberry32(seed);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const d = (rand() - 0.5) * spread;
      const r = Math.max(0, Math.min(255, Math.round(baseRgb[0] + d)));
      const g = Math.max(0, Math.min(255, Math.round(baseRgb[1] + d)));
      const b = Math.max(0, Math.min(255, Math.round(baseRgb[2] + d)));
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(x, y, 1, 1);
    }
  }
  if (borderColor) {
    ctx.fillStyle = borderColor;
    ctx.fillRect(0, 0, 16, 1);
    ctx.fillRect(0, 15, 16, 1);
    ctx.fillRect(0, 0, 1, 16);
    ctx.fillRect(15, 0, 1, 16);
  }
}

function buildMaterialPalette() {
  const mats = new Map();

  const solid = (id, rgb, spread, seed, opts = {}) => {
    const tex = makePixelTexture((ctx) => {
      noisyFill(ctx, rgb, spread, seed, opts.border || null);
      if (opts.draw) opts.draw(ctx);
    });
    const mat = new THREE.MeshLambertMaterial({
      map: tex,
      emissive: opts.emissive ? new THREE.Color(opts.emissive) : new THREE.Color(0x000000),
      emissiveIntensity: opts.emissiveIntensity ?? 0,
      transparent: Boolean(opts.transparent),
      opacity: opts.opacity ?? 1,
    });
    mats.set(id, { mat, tex });
  };

  // 1: smooth stone (surf ramp default)
  solid(1, [152, 148, 142], 14, 101, {
    draw: (ctx) => {
      ctx.fillStyle = 'rgba(0,0,0,0.16)';
      ctx.fillRect(0, 7, 16, 1);
      ctx.fillRect(0, 15, 16, 1);
    },
  });
  // 2: stone bricks
  solid(2, [126, 121, 118], 18, 102, {
    draw: (ctx) => {
      ctx.fillStyle = '#4c4642';
      ctx.fillRect(0, 7, 16, 1);
      ctx.fillRect(0, 15, 16, 1);
      ctx.fillRect(7, 0, 1, 7);
      ctx.fillRect(15, 8, 1, 7);
    },
  });
  // 3: desert sandstone (RowdyCraft outpost wall)
  solid(3, [196, 156, 108], 16, 103, {
    draw: (ctx) => {
      ctx.fillStyle = 'rgba(110,64,34,0.22)';
      ctx.fillRect(0, 4, 16, 1);
      ctx.fillRect(0, 11, 16, 1);
    },
  });
  // 4: red sandstone / terracotta battlements (matches PR #1 mid outpost)
  solid(4, [138, 82, 68], 18, 104, {
    draw: (ctx) => {
      ctx.fillStyle = '#5c312b';
      ctx.fillRect(0, 7, 16, 1);
      ctx.fillRect(0, 15, 16, 1);
      ctx.fillRect(8, 0, 1, 8);
      ctx.fillRect(2, 8, 1, 8);
    },
  });
  // 5: RowdyCraft wooden crate (directly inspired by lobby.js stacked crates!)
  solid(5, [128, 80, 43], 14, 105, {
    draw: (ctx) => {
      ctx.fillStyle = '#2a170e';
      ctx.fillRect(0, 0, 16, 1);
      ctx.fillRect(0, 15, 16, 1);
      ctx.fillRect(0, 0, 1, 16);
      ctx.fillRect(15, 0, 1, 16);
      ctx.fillStyle = '#5c361d';
      ctx.fillRect(3, 3, 10, 10);
      ctx.fillStyle = '#95633a';
      for (let d = 0; d < 10; d++) ctx.fillRect(3 + d, 12 - d, 2, 1);
    },
  });
  // 6: grass (matches PR #1 foreground #5c8a35)
  solid(6, [92, 138, 53], 22, 106);
  // 7: dirt (#472c20)
  solid(7, [82, 52, 38], 18, 107);
  // 8: warm desert sand
  solid(8, [212, 178, 122], 14, 108);
  // 9: obsidian / dark ink trim
  solid(9, [30, 22, 26], 12, 109, { border: '#17100c' });
  // 10: polished deepslate
  solid(10, [62, 58, 66], 12, 110, { border: '#2c2930' });
  // 11: white concrete / quartz
  solid(11, [232, 224, 212], 8, 111, { border: 'rgba(23,16,12,0.12)' });
  // 12: light gray concrete
  solid(12, [178, 170, 160], 10, 112);
  // 13: warm amber sea lantern (RowdyCraft window glow!)
  solid(13, [255, 210, 110], 16, 113, {
    emissive: '#ffb52e',
    emissiveIntensity: 0.72,
    border: '#b87618',
  });
  // 14..19: Stage accent concretes (cyan, lime, yellow, orange, red, blue)
  solid(14, [58, 184, 198], 12, 114, { border: 'rgba(23,16,12,0.18)' });
  solid(15, [106, 184, 58], 12, 115, { border: 'rgba(23,16,12,0.18)' });
  solid(16, [242, 204, 62], 12, 116, { border: 'rgba(23,16,12,0.18)' });
  solid(17, [234, 134, 46], 12, 117, { border: 'rgba(23,16,12,0.18)' });
  solid(18, [202, 68, 56], 12, 118, { border: 'rgba(23,16,12,0.18)' });
  solid(19, [66, 122, 206], 12, 119, { border: 'rgba(23,16,12,0.18)' });
  // 20: glass
  solid(20, [196, 226, 238], 8, 120, { transparent: true, opacity: 0.4, border: '#e8f4fa' });

  return mats;
}

function makeDuskSkyDome() {
  // Matches PR #1's desert outpost dusk sky bands (#3b2f5c -> #fdd07a)
  const canvas = document.createElement('canvas');
  canvas.width = 4;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  const bands = ['#221c3a', '#3b2f5c', '#513863', '#6e4368', '#925067', '#b76361', '#d97c58', '#f09a55', '#f9b862', '#fdd07a', '#7c5140', '#472c20'];
  const step = Math.ceil(128 / bands.length);
  bands.forEach((col, i) => {
    ctx.fillStyle = col;
    ctx.fillRect(0, i * step, 4, step + 1);
  });
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  const geo = new THREE.SphereGeometry(420, 24, 16);
  const mat = new THREE.MeshBasicMaterial({ map: tex, side: THREE.BackSide, fog: false, depthWrite: false });
  return new THREE.Mesh(geo, mat);
}

function makeTextBillboard(title, subtitle, color = '#ffef5c') {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 160;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'rgba(23, 16, 12, 0.88)';
  ctx.fillRect(4, 4, 504, 152);
  ctx.strokeStyle = '#8a5526';
  ctx.lineWidth = 6;
  ctx.strokeRect(7, 7, 498, 146);
  ctx.strokeStyle = '#17100c';
  ctx.lineWidth = 4;
  ctx.strokeRect(2, 2, 508, 156);

  ctx.textAlign = 'center';
  ctx.fillStyle = '#17100c';
  ctx.font = 'bold 54px "Jersey 10", ui-monospace, monospace';
  ctx.fillText(title, 260, 72);
  ctx.fillStyle = color;
  ctx.fillText(title, 256, 68);

  if (subtitle) {
    ctx.fillStyle = '#f0e2d2';
    ctx.font = '32px "Jersey 10", ui-monospace, monospace';
    ctx.fillText(subtitle, 256, 124);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(9.5, 3.0, 1);
  return sprite;
}

function makeNameplate(name) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 56;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'rgba(23, 16, 12, 0.85)';
  ctx.fillRect(4, 4, 248, 48);
  ctx.strokeStyle = '#ffb52e';
  ctx.lineWidth = 3;
  ctx.strokeRect(6, 6, 244, 44);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#fff';
  ctx.font = '30px "Jersey 10", ui-monospace, monospace';
  ctx.fillText(name, 128, 38);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true }));
  sprite.scale.set(2.2, 0.48, 1);
  return sprite;
}

function buildBoxWithTiledUVs(w, h, d) {
  const geo = new THREE.BoxGeometry(w, h, d);
  const uv = geo.attributes.uv;
  // Face order in BoxGeometry: +x, -x, +y, -y, +z, -z (4 verts per face)
  const dims = [
    [d, h], [d, h],
    [w, d], [w, d],
    [w, h], [w, h],
  ];
  for (let f = 0; f < 6; f++) {
    const [uScale, vScale] = dims[f];
    for (let v = 0; v < 4; v++) {
      const idx = f * 4 + v;
      uv.setXY(idx, uv.getX(idx) * uScale, uv.getY(idx) * vScale);
    }
  }
  uv.needsUpdate = true;
  return geo;
}

/**
 * Builds exact polygonal extruded wedge/ridge geometry for an analytic surf ramp.
 */
function buildSurfRampMesh(ramp, material) {
  const x0 = ramp.x0, y0 = ramp.y0, z0 = ramp.z0;
  const x1 = ramp.x1, y1 = ramp.y1, z1 = ramp.z1;
  const w = x1 - x0;
  const h = y1 - y0;
  const depth = z1 - z0;
  const rad = ((ramp.angle ?? 63.43) * Math.PI) / 180;
  const tanA = Math.tan(rad);

  const shape = new THREE.Shape();
  if (ramp.kind === 'ridge') {
    const halfW = w * 0.5;
    const peakY = Math.min(h, halfW * tanA);
    const flatHalf = Math.max(0, halfW - peakY / tanA);
    shape.moveTo(0, 0);
    shape.lineTo(w, 0);
    shape.lineTo(halfW + flatHalf, peakY);
    if (flatHalf > 0.01) shape.lineTo(halfW - flatHalf, peakY);
    shape.closePath();
  } else if (ramp.dir === 'east') {
    // Low on west (0,0), rises east toward (w, topY)
    const riseX = Math.min(w, h / tanA);
    const topY = Math.min(h, w * tanA);
    shape.moveTo(0, 0);
    shape.lineTo(w, 0);
    shape.lineTo(w, topY);
    if (w - riseX > 0.01) shape.lineTo(riseX, topY);
    shape.closePath();
  } else {
    // Low on east (w,0), rises west toward (0, topY)
    const riseX = Math.min(w, h / tanA);
    const topY = Math.min(h, w * tanA);
    shape.moveTo(0, 0);
    shape.lineTo(w, 0);
    if (w - riseX > 0.01) shape.lineTo(w - riseX, topY);
    shape.lineTo(0, topY);
    shape.closePath();
  }

  const geo = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false });
  // Scale UVs to 1-block tiling
  const uv = geo.attributes.uv;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i), uv.getY(i));
  }
  geo.computeVertexNormals();

  const mesh = new THREE.Mesh(geo, material);
  mesh.position.set(x0, y0, z0);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

export class VoxelRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.webgpuSupported = typeof navigator !== 'undefined' && Boolean(navigator.gpu);
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.autoClear = false;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog('#c8765b', 65, 290);

    this.camera = new THREE.PerspectiveCamera(90, window.innerWidth / window.innerHeight, 0.08, 600);
    this.camera.rotation.order = 'YXZ';

    // Sky dome + blocky RowdyCraft dusk sun
    this.sky = makeDuskSkyDome();
    this.scene.add(this.sky);

    const sunGeo = new THREE.PlaneGeometry(34, 34);
    const sunMat = new THREE.MeshBasicMaterial({ color: '#ffeeb0', fog: false, depthWrite: false });
    this.sunMesh = new THREE.Mesh(sunGeo, sunMat);
    this.scene.add(this.sunMesh);

    // Warm desert dusk lighting
    const hemi = new THREE.HemisphereLight('#ffd8a8', '#4a332d', 1.15);
    this.scene.add(hemi);
    const dir = new THREE.DirectionalLight('#ffcf86', 1.15);
    dir.position.set(-60, 95, 50);
    this.scene.add(dir);
    const fill = new THREE.DirectionalLight('#8a6b9e', 0.42);
    fill.position.set(70, 30, -80);
    this.scene.add(fill);

    this.palette = buildMaterialPalette();
    this.worldGroup = new THREE.Group();
    this.scene.add(this.worldGroup);

    this.chunkGroups = new Map();
    this.remotePlayers = new Map();
    this.targetMeshes = new Map();
    this.tracers = [];
    this.unitCubeGeo = new THREE.BoxGeometry(1, 1, 1);

    this.rendererInfo = {
      backend: 'WebGL2',
      webgpuAvailable: this.webgpuSupported,
      gpu: this.detectGpuName(),
    };
  }

  detectGpuName() {
    try {
      const gl = this.renderer.getContext();
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      if (dbg) return gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || 'WebGL2 GPU';
    } catch {}
    return 'WebGL2 GPU';
  }

  resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  setFov(fov) {
    if (Math.abs(this.camera.fov - fov) > 0.05) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
  }

  getMaterial(matId) {
    return (this.palette.get(matId) || this.palette.get(1)).mat;
  }

  clearWorld() {
    while (this.worldGroup.children.length) {
      const ch = this.worldGroup.children.pop();
      ch.geometry?.dispose?.();
    }
    for (const grp of this.chunkGroups.values()) {
      this.scene.remove(grp);
    }
    this.chunkGroups.clear();
    for (const rp of this.remotePlayers.values()) {
      this.scene.remove(rp.group);
    }
    this.remotePlayers.clear();
    for (const tm of this.targetMeshes.values()) {
      this.scene.remove(tm.group);
    }
    this.targetMeshes.clear();
  }

  loadSandboxMap(map) {
    this.clearWorld();
    // Arena boxes
    for (const b of map.boxes || []) {
      const w = b.x1 - b.x0;
      const h = b.y1 - b.y0;
      const d = b.z1 - b.z0;
      const geo = buildBoxWithTiledUVs(w, h, d);
      const mesh = new THREE.Mesh(geo, this.getMaterial(b.mat));
      mesh.position.set(b.x0 + w * 0.5, b.y0 + h * 0.5, b.z0 + d * 0.5);
      this.worldGroup.add(mesh);
    }

    // Exact analytic surf ramps
    for (const r of map.ramps || []) {
      const mesh = buildSurfRampMesh(r, this.getMaterial(r.mat || 1));
      this.worldGroup.add(mesh);
      // Crisp dark ink edge outline along the ramp so slopes read effortlessly at high speed
      const edges = new THREE.EdgesGeometry(mesh.geometry, 25);
      const line = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: '#17100c', opacity: 0.45, transparent: true }));
      line.position.copy(mesh.position);
      this.worldGroup.add(line);
    }

    // Floating RowdyCraft signs
    for (const s of map.signs || []) {
      const sp = makeTextBillboard(s.title, s.subtitle, s.color);
      sp.position.set(s.x, s.y, s.z);
      this.worldGroup.add(sp);
    }
  }

  /**
   * Renders a streamed Fabric 1.21.1 chunk using per-material InstancedMesh for fast draw calls.
   */
  setFabricChunk(cx, cz, blocks, ramps) {
    const key = `${cx},${cz}`;
    const prev = this.chunkGroups.get(key);
    if (prev) {
      this.scene.remove(prev);
      this.chunkGroups.delete(key);
    }

    const group = new THREE.Group();
    const byMat = new Map();
    for (let i = 0; i < blocks.length; i += 4) {
      const mat = blocks[i + 3];
      let arr = byMat.get(mat);
      if (!arr) {
        arr = [];
        byMat.set(mat, arr);
      }
      arr.push(blocks[i], blocks[i + 1], blocks[i + 2]);
    }

    const dummy = new THREE.Object3D();
    for (const [matId, coords] of byMat.entries()) {
      const count = coords.length / 3;
      const inst = new THREE.InstancedMesh(this.unitCubeGeo, this.getMaterial(matId), count);
      for (let i = 0; i < count; i++) {
        dummy.position.set(coords[i * 3] + 0.5, coords[i * 3 + 1] + 0.5, coords[i * 3 + 2] + 0.5);
        dummy.updateMatrix();
        inst.setMatrixAt(i, dummy.matrix);
      }
      inst.instanceMatrix.needsUpdate = true;
      group.add(inst);
    }

    // Surf ramp cells in streamed chunks
    for (const r of ramps || []) {
      const mesh = new THREE.Mesh(this.unitCubeGeo, this.getMaterial(14));
      mesh.position.set(r.x + 0.5, r.y + 0.5, r.z + 0.5);
      mesh.scale.set(1, 0.5, 1);
      group.add(mesh);
    }

    this.scene.add(group);
    this.chunkGroups.set(key, group);
  }

  unloadFabricChunk(cx, cz) {
    const key = `${cx},${cz}`;
    const prev = this.chunkGroups.get(key);
    if (prev) {
      this.scene.remove(prev);
      this.chunkGroups.delete(key);
    }
  }

  // ---- Blocky Player Avatars & Range Targets ------------------------------------------------

  buildHumanoidAvatar(name, accentColor, isBot = false) {
    const group = new THREE.Group();
    const torsoMat = new THREE.MeshLambertMaterial({ color: accentColor });
    const skinMat = new THREE.MeshLambertMaterial({ color: isBot ? '#d98a14' : '#e6b894' });
    const legMat = new THREE.MeshLambertMaterial({ color: '#3b322e' });
    const gunMat = new THREE.MeshLambertMaterial({ color: '#2b2522' });

    const leftLeg = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.72, 0.24), legMat);
    leftLeg.position.set(-0.14, 0.36, 0);
    const rightLeg = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.72, 0.24), legMat);
    rightLeg.position.set(0.14, 0.36, 0);

    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.68, 0.28), torsoMat);
    torso.position.set(0, 1.06, 0);

    const head = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.44, 0.44), skinMat);
    head.position.set(0, 1.62, 0);

    // Visor / bandana accent
    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.12, 0.46), new THREE.MeshLambertMaterial({ color: '#17100c' }));
    visor.position.set(0, 1.66, 0);

    // Held blocky rifle silhouette
    const rifle = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.14, 0.72), gunMat);
    rifle.position.set(0.32, 1.15, 0.34);

    const plate = makeNameplate(name);
    plate.position.set(0, 2.2, 0);

    group.add(leftLeg, rightLeg, torso, head, visor, rifle, plate);
    return { group, head, torso, rifle };
  }

  syncRemotePlayers(players, selfId) {
    const seen = new Set();
    for (const p of players) {
      if (p.id === selfId) continue;
      seen.add(p.id);
      let entry = this.remotePlayers.get(p.id);
      if (!entry) {
        const colors = ['#4f8f2d', '#7b4b2a', '#c95b3c', '#3d8aa8', '#c89b32'];
        const av = this.buildHumanoidAvatar(p.name, colors[p.id % colors.length], false);
        this.scene.add(av.group);
        entry = { ...av, tx: p.x, ty: p.y, tz: p.z, tyaw: p.yaw };
        av.group.position.set(p.x, p.y, p.z);
        this.remotePlayers.set(p.id, entry);
      }
      entry.tx = p.x;
      entry.ty = p.y;
      entry.tz = p.z;
      entry.tyaw = p.yaw;
    }
    for (const [id, entry] of this.remotePlayers.entries()) {
      if (!seen.has(id)) {
        this.scene.remove(entry.group);
        this.remotePlayers.delete(id);
      }
    }
  }

  syncTargets(targets) {
    const seen = new Set();
    for (const t of targets || []) {
      seen.add(t.id);
      let entry = this.targetMeshes.get(t.id);
      if (!entry) {
        const av = this.buildHumanoidAvatar(t.name, '#98382b', true);
        this.scene.add(av.group);
        entry = { ...av };
        this.targetMeshes.set(t.id, entry);
      }
      entry.group.visible = t.alive !== false && t.hp > 0;
      entry.group.position.set(t.x, t.y, t.z);
    }
    for (const [id, entry] of this.targetMeshes.entries()) {
      if (!seen.has(id)) {
        this.scene.remove(entry.group);
        this.targetMeshes.delete(id);
      }
    }
  }

  spawnTracer(sx, sy, sz, ex, ey, ez, headshot = false) {
    const pts = [new THREE.Vector3(sx, sy, sz), new THREE.Vector3(ex, ey, ez)];
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const mat = new THREE.LineBasicMaterial({
      color: headshot ? '#ffef5c' : '#ffb52e',
      transparent: true,
      opacity: 0.9,
    });
    const line = new THREE.Line(geo, mat);
    this.scene.add(line);

    const spark = new THREE.Mesh(
      new THREE.BoxGeometry(0.18, 0.18, 0.18),
      new THREE.MeshBasicMaterial({ color: headshot ? '#ff5c4d' : '#ffef5c', transparent: true, opacity: 1 }),
    );
    spark.position.set(ex, ey, ez);
    this.scene.add(spark);

    this.tracers.push({ line, spark, age: 0, maxAge: 0.16 });
  }

  updateCamera(x, eyeY, z, yawDeg, pitchDeg, dt) {
    this.camera.position.set(x, eyeY, z);
    // Minecraft yaw: 0 faces +Z, 90 faces -X; Three.js camera looks down -Z so rotation.y = PI - yawRad
    const yawRad = (yawDeg * Math.PI) / 180;
    const pitchRad = (pitchDeg * Math.PI) / 180;
    this.camera.rotation.y = Math.PI - yawRad;
    this.camera.rotation.x = -pitchRad;

    // Keep sky dome & sun anchored relative to player
    this.sky.position.set(x, eyeY, z);
    this.sunMesh.position.set(x - 160, eyeY + 85, z + 150);
    this.sunMesh.lookAt(x, eyeY, z);

    // Smoothly interpolate remote players
    const lerp = Math.min(1, dt * 16);
    for (const rp of this.remotePlayers.values()) {
      rp.group.position.x += (rp.tx - rp.group.position.x) * lerp;
      rp.group.position.y += (rp.ty - rp.group.position.y) * lerp;
      rp.group.position.z += (rp.tz - rp.group.position.z) * lerp;
      rp.group.rotation.y = -(rp.tyaw * Math.PI) / 180;
    }

    // Fade tracers
    for (let i = this.tracers.length - 1; i >= 0; i--) {
      const tr = this.tracers[i];
      tr.age += dt;
      const t = tr.age / tr.maxAge;
      if (t >= 1) {
        this.scene.remove(tr.line);
        this.scene.remove(tr.spark);
        tr.line.geometry.dispose();
        tr.spark.geometry.dispose();
        this.tracers.splice(i, 1);
      } else {
        tr.line.material.opacity = (1 - t) * 0.9;
        tr.spark.material.opacity = 1 - t;
        tr.spark.scale.setScalar(1 + t * 1.4);
      }
    }
  }

  render(viewmodelOverlay = null) {
    this.renderer.clear();
    this.renderer.render(this.scene, this.camera);
    if (viewmodelOverlay && viewmodelOverlay.visible) {
      this.renderer.clearDepth();
      this.renderer.render(viewmodelOverlay.scene, viewmodelOverlay.camera);
    }
  }
}
