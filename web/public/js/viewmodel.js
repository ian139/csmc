// First-person Viewmodel Renderer (overlay scene so weapons never clip walls).
// Supports:
//   1. Procedural RowdyCraft/CSMC blocky viewmodels (AK-47, AWP, Glock-18, Karambit, HE Grenade) + skins
//   2. Optional runtime loading of locally exported CS2 GLTF models from `/cache/models/<id>/<id>.gltf`

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

export const SKIN_FINISHES = Object.freeze({
  default: { name: 'Rowdy Timber', primary: '#7b4b2a', accent: '#ffb52e', metal: '#2c2928', glove: '#4d2b18' },
  outpost: { name: 'Outpost Sand', primary: '#c49c6c', accent: '#ffcb63', metal: '#47362b', glove: '#7c5140' },
  redline: { name: 'Redline', primary: '#1e1b1d', accent: '#d93829', metal: '#2b282b', glove: '#1a1a1d' },
  asiimov: { name: 'Asiimov', primary: '#ece7df', accent: '#f07818', metal: '#222124', glove: '#383430' },
  dragon_lore: { name: 'Dragon Lore', primary: '#d99a26', accent: '#6b8e23', metal: '#2f2618', glove: '#5c3c18' },
  fade: { name: 'Fade', primary: '#d458a8', accent: '#ffcf48', metal: '#5c4b9e', glove: '#2b2444' },
  case_hardened: { name: 'Case Hardened', primary: '#4a88c8', accent: '#d8a846', metal: '#5b6674', glove: '#3b4a5e' },
});

function box(w, h, d, color, x, y, z, rx = 0, ry = 0, rz = 0) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshLambertMaterial({ color }));
  m.position.set(x, y, z);
  m.rotation.set(rx, ry, rz);
  return m;
}

function buildVoxelWeapon(weaponId, skinId) {
  const sk = SKIN_FINISHES[skinId] || SKIN_FINISHES.default;
  const g = new THREE.Group();

  // Right gloved forearm & hand (blocky RowdyCraft style)
  g.add(box(0.11, 0.11, 0.36, '#d9a982', 0.16, -0.18, 0.18, 0.25, -0.18, 0));
  g.add(box(0.125, 0.12, 0.14, sk.glove, 0.13, -0.15, 0.03, 0.2, -0.18, 0));
  // Left support hand
  g.add(box(0.11, 0.1, 0.22, sk.glove, -0.08, -0.14, -0.22, 0.1, 0.45, 0));

  if (weaponId === 'ak47') {
    g.add(box(0.065, 0.095, 0.56, sk.metal, 0, -0.02, -0.24)); // Receiver
    g.add(box(0.068, 0.068, 0.26, sk.primary, 0, -0.025, -0.34)); // Handguard
    g.add(box(0.062, 0.09, 0.22, sk.primary, 0, -0.045, 0.14, -0.12, 0, 0)); // Stock
    g.add(box(0.03, 0.03, 0.34, '#242224', 0, -0.005, -0.64)); // Barrel
    g.add(box(0.024, 0.024, 0.22, sk.accent, 0, 0.03, -0.5)); // Gas tube stripe
    g.add(box(0.046, 0.19, 0.075, sk.accent, 0, -0.14, -0.26, 0.28, 0, 0)); // Curved mag
    g.add(box(0.014, 0.045, 0.018, '#17100c', 0, 0.04, -0.74)); // Front sight
  } else if (weaponId === 'awp') {
    g.add(box(0.072, 0.095, 0.68, sk.primary, 0, -0.03, -0.26)); // Chassis
    g.add(box(0.034, 0.034, 0.52, '#222226', 0, 0.0, -0.76)); // Long barrel
    g.add(box(0.052, 0.052, 0.06, sk.accent, 0, 0.0, -1.0)); // Muzzle brake
    g.add(box(0.056, 0.056, 0.32, '#17100c', 0, 0.075, -0.24)); // Scope tube
    g.add(box(0.066, 0.066, 0.07, sk.accent, 0, 0.075, -0.4)); // Scope lens ring
    g.add(box(0.05, 0.08, 0.09, sk.metal, 0, -0.1, -0.24)); // Box mag
  } else if (weaponId === 'glock') {
    g.add(box(0.058, 0.068, 0.32, sk.metal, 0, 0.01, -0.22)); // Slide
    g.add(box(0.054, 0.04, 0.28, sk.primary, 0, -0.04, -0.2)); // Frame
    g.add(box(0.048, 0.14, 0.075, sk.primary, 0, -0.12, -0.09, -0.22, 0, 0)); // Grip
    g.add(box(0.062, 0.018, 0.16, sk.accent, 0, 0.02, -0.26)); // Accent stripe
  } else if (weaponId === 'knife_karambit') {
    // Curved Karambit claw silhouette
    g.add(box(0.032, 0.045, 0.16, sk.glove, 0.02, -0.08, -0.12, 0.3, -0.2, 0.4)); // Handle
    g.add(box(0.016, 0.052, 0.16, sk.primary, -0.02, -0.02, -0.24, -0.25, 0.35, 0.2)); // Blade base
    g.add(box(0.014, 0.042, 0.13, sk.accent, -0.09, 0.03, -0.34, -0.45, 0.72, 0.1)); // Curved tip
  } else {
    // HE Grenade
    g.add(box(0.11, 0.14, 0.11, '#4f8f2d', 0, -0.04, -0.2));
    g.add(box(0.115, 0.03, 0.115, '#ffef5c', 0, -0.03, -0.2));
    g.add(box(0.045, 0.04, 0.045, '#8a847c', 0, 0.05, -0.2));
  }

  return g;
}

export class ViewmodelOverlay {
  constructor() {
    this.visible = true;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(68, window.innerWidth / window.innerHeight, 0.02, 20);

    const hemi = new THREE.HemisphereLight('#ffe8c4', '#4d3328', 1.35);
    this.scene.add(hemi);
    const key = new THREE.DirectionalLight('#ffd699', 1.1);
    key.position.set(1.5, 2.5, 2.0);
    this.scene.add(key);

    this.root = new THREE.Group();
    this.root.position.set(0.28, -0.24, -0.42);
    this.scene.add(this.root);

    this.muzzleFlash = new THREE.Mesh(
      new THREE.BoxGeometry(0.14, 0.14, 0.14),
      new THREE.MeshBasicMaterial({ color: '#ffef5c', transparent: true, opacity: 0 }),
    );
    this.muzzleFlash.position.set(0, 0.01, -0.82);
    this.root.add(this.muzzleFlash);

    this.weaponHolder = new THREE.Group();
    this.root.add(this.weaponHolder);

    this.weaponId = 'ak47';
    this.skinId = 'default';
    this.useGltf = false;
    this.availableGltfModels = new Set();
    this.gltfCache = new Map();
    this.loader = new GLTFLoader();

    // Animation state
    this.recoilZ = 0;
    this.recoilPitch = 0;
    this.reloadT = 0;
    this.inspectT = 0;
    this.slashT = 0;
    this.flashT = 0;
    this.bobPhase = 0;
    this.deployT = 0;

    this.rebuildModel();
  }

  resize() {
    this.camera.aspect = window.innerWidth / Math.max(1, window.innerHeight);
    this.camera.updateProjectionMatrix();
  }

  setAvailableGltfModels(list) {
    this.availableGltfModels = new Set(list || []);
  }

  setWeapon(weaponId) {
    if (this.weaponId === weaponId) return;
    this.weaponId = weaponId;
    this.deployT = 1.0;
    this.inspectT = 0;
    this.reloadT = 0;
    this.rebuildModel();
  }

  setSkin(skinId) {
    this.skinId = skinId || 'default';
    if (!this.useGltf) this.rebuildModel();
  }

  setUseGltf(enabled) {
    this.useGltf = Boolean(enabled);
    this.rebuildModel();
  }

  clearHolder() {
    while (this.weaponHolder.children.length) {
      this.weaponHolder.remove(this.weaponHolder.children[0]);
    }
  }

  rebuildModel() {
    this.clearHolder();
    const voxel = buildVoxelWeapon(this.weaponId, this.skinId);
    this.weaponHolder.add(voxel);

    if (this.useGltf && this.availableGltfModels.has(this.weaponId)) {
      this.loadGltfIntoHolder(this.weaponId);
    }
  }

  async loadGltfIntoHolder(weaponId) {
    try {
      let gltfScene = this.gltfCache.get(weaponId);
      if (!gltfScene) {
        const gltf = await this.loader.loadAsync(`/cache/models/${weaponId}/${weaponId}.gltf`);
        gltfScene = gltf.scene;
        // Normalize CS2 Source2 scale into viewmodel space
        const box3 = new THREE.Box3().setFromObject(gltfScene);
        const size = new THREE.Vector3();
        box3.getSize(size);
        const maxDim = Math.max(size.x, size.y, size.z) || 1;
        const scale = 0.72 / maxDim;
        gltfScene.scale.setScalar(scale);
        const center = new THREE.Vector3();
        box3.getCenter(center);
        gltfScene.position.set(-center.x * scale, -center.y * scale, -center.z * scale - 0.18);
        gltfScene.rotation.y = Math.PI * 0.5;
        this.gltfCache.set(weaponId, gltfScene);
      }
      if (this.weaponId === weaponId && this.useGltf) {
        this.clearHolder();
        this.weaponHolder.add(gltfScene.clone());
      }
    } catch {
      // Keep procedural RowdyCraft voxel fallback seamlessly
    }
  }

  triggerFire() {
    this.recoilZ = 0.11;
    this.recoilPitch = 0.16;
    this.flashT = 0.055;
    this.inspectT = 0;
  }

  triggerSlash() {
    this.slashT = 1.0;
    this.inspectT = 0;
  }

  triggerReload(durationSec = 2.0) {
    this.reloadT = durationSec;
    this.inspectT = 0;
  }

  triggerInspect() {
    this.inspectT = 2.2;
  }

  update(dt, speedUnits, grounded) {
    // Decay recoil
    this.recoilZ = Math.max(0, this.recoilZ - dt * 0.95);
    this.recoilPitch = Math.max(0, this.recoilPitch - dt * 1.4);
    this.deployT = Math.max(0, this.deployT - dt * 3.8);
    this.slashT = Math.max(0, this.slashT - dt * 3.6);
    if (this.reloadT > 0) this.reloadT = Math.max(0, this.reloadT - dt);
    if (this.inspectT > 0) this.inspectT = Math.max(0, this.inspectT - dt);

    // Muzzle flash
    if (this.flashT > 0) {
      this.flashT = Math.max(0, this.flashT - dt);
      this.muzzleFlash.material.opacity = this.flashT / 0.055;
      this.muzzleFlash.rotation.z += dt * 45;
    } else {
      this.muzzleFlash.material.opacity = 0;
    }

    // Gentle walking bob (matching CSMC's gentle knife/gun bob)
    const moveFactor = grounded ? Math.min(1, speedUnits / 240) : 0.12;
    this.bobPhase += dt * (4.5 + moveFactor * 6.5);
    const bobX = Math.sin(this.bobPhase) * 0.012 * moveFactor;
    const bobY = Math.abs(Math.cos(this.bobPhase)) * 0.014 * moveFactor;

    const reloadDip = this.reloadT > 0 ? Math.sin(Math.min(1, this.reloadT) * Math.PI) * 0.16 : 0;
    const deployDip = this.deployT * 0.22;
    const slashSwing = Math.sin(this.slashT * Math.PI);

    this.root.position.set(
      0.28 + bobX - slashSwing * 0.22,
      -0.24 - bobY - reloadDip - deployDip,
      -0.42 + this.recoilZ - slashSwing * 0.14,
    );

    const inspectYaw = this.inspectT > 0 ? Math.sin(this.inspectT * 2.8) * 0.55 : 0;
    const inspectRoll = this.inspectT > 0 ? Math.sin(this.inspectT * 2.8) * 0.35 : 0;
    this.root.rotation.set(
      this.recoilPitch - reloadDip * 1.4 - deployDip * 1.6 - slashSwing * 0.4,
      inspectYaw + slashSwing * 0.55,
      inspectRoll - slashSwing * 0.35,
    );
  }
}
