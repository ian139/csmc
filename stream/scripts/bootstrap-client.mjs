#!/usr/bin/env node
/**
 * Bootstraps a standalone native Fabric 1.21.1 client runtime (vanilla client JAR,
 * macOS ARM64 libraries + LWJGL natives, Fabric Loader 0.19.5, and 1.21.1 assets)
 * into CLIENT_RUNTIME_DIR (default: ~/csmc-server/client-runtime).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MC_VERSION = '1.21.1';
const FABRIC_LOADER = '0.19.5';
const RUNTIME_DIR = process.env.CLIENT_RUNTIME_DIR || path.join(os.homedir(), 'csmc-server', 'client-runtime');
const LIB_DIR = path.join(RUNTIME_DIR, 'libraries');
const ASSETS_DIR = path.join(RUNTIME_DIR, 'assets');
const MODS_DIR = path.join(RUNTIME_DIR, 'mods');
const VERSION_DIR = path.join(RUNTIME_DIR, 'versions', MC_VERSION);

fs.mkdirSync(LIB_DIR, { recursive: true });
fs.mkdirSync(path.join(ASSETS_DIR, 'indexes'), { recursive: true });
fs.mkdirSync(path.join(ASSETS_DIR, 'objects'), { recursive: true });
fs.mkdirSync(MODS_DIR, { recursive: true });
fs.mkdirSync(VERSION_DIR, { recursive: true });

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

async function downloadFile(url, dest) {
  if (fs.existsSync(dest) && fs.statSync(dest).size > 0) return false;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} downloading ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const tmp = dest + '.tmp';
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, dest);
  return true;
}

async function runPool(items, concurrency, fn) {
  let idx = 0;
  let done = 0;
  const workers = Array.from({ length: concurrency }, async () => {
    while (idx < items.length) {
      const i = idx++;
      await fn(items[i], i);
      done++;
    }
  });
  await Promise.all(workers);
  return done;
}

function ruleAllowsOs(rules) {
  if (!rules || rules.length === 0) return true;
  const isArm = process.arch === 'arm64';
  let allowed = false;
  for (const r of rules) {
    let matches = true;
    if (r.os) {
      if (r.os.name && r.os.name !== 'osx') matches = false;
      if (r.os.arch && r.os.arch !== (isArm ? 'arm64' : 'x86')) matches = false;
    }
    if (matches) allowed = r.action === 'allow';
  }
  return allowed;
}

function mavenToPath(name) {
  const parts = name.split(':');
  const [group, artifact, version, classifier] = parts;
  const dir = path.join(...group.split('.'), artifact, version);
  const file = classifier ? `${artifact}-${version}-${classifier}.jar` : `${artifact}-${version}.jar`;
  return { rel: path.join(dir, file), urlPath: `${group.replace(/\./g, '/')}/${artifact}/${version}/${file}` };
}

console.log(`[bootstrap] Preparing Fabric ${MC_VERSION} (loader ${FABRIC_LOADER}) in ${RUNTIME_DIR}`);

// 1. Fetch Mojang 1.21.1 version metadata
const manifest = await fetchJson('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json');
const verEntry = manifest.versions.find((v) => v.id === MC_VERSION);
if (!verEntry) throw new Error(`Minecraft ${MC_VERSION} not found in manifest`);
const mcMeta = await fetchJson(verEntry.url);

// 2. Fetch Fabric Loader profile metadata
const fabricMeta = await fetchJson(
  `https://meta.fabricmc.net/v2/versions/loader/${MC_VERSION}/${FABRIC_LOADER}/profile/json`,
);

// 3. Download vanilla 1.21.1 client JAR
const clientJarPath = path.join(VERSION_DIR, `${MC_VERSION}.jar`);
await downloadFile(mcMeta.downloads.client.url, clientJarPath);
console.log(`[bootstrap] Vanilla client JAR ready: ${clientJarPath}`);

// 4. Resolve & download all Mojang + Fabric libraries (deduped by group:artifact:classifier, Fabric overrides Mojang)
const cpMap = new Map();
const downloads = [];

function registerLib(key, filePath, url) {
  cpMap.set(key, filePath);
  downloads.push({ url, dest: filePath });
}

for (const lib of mcMeta.libraries) {
  if (!ruleAllowsOs(lib.rules)) continue;
  const artifact = lib.downloads?.artifact;
  if (!artifact) continue;
  // On Apple Silicon, skip x86-only macOS natives when arm64 natives exist
  const name = lib.name || '';
  if (process.arch === 'arm64' && name.endsWith(':natives-macos') && !name.includes('patch')) {
    // Keep natives-macos ONLY for libs that don't have a separate arm64 variant (check below)
  }
  const dest = path.join(LIB_DIR, artifact.path);
  const parts = name.split(':');
  const key = `${parts[0]}:${parts[1]}:${parts[3] || ''}`;
  registerLib(key, dest, artifact.url);
}

// If both :natives-macos and :natives-macos-arm64 exist for an artifact, prefer arm64
if (process.arch === 'arm64') {
  for (const key of Array.from(cpMap.keys())) {
    if (key.endsWith(':natives-macos')) {
      const armKey = `${key}-arm64`;
      if (cpMap.has(armKey)) {
        cpMap.delete(key);
      }
    }
  }
}

for (const lib of fabricMeta.libraries) {
  const { rel, urlPath } = mavenToPath(lib.name);
  const baseUrl = (lib.url || 'https://maven.fabricmc.net/').replace(/\/?$/, '/');
  const dest = path.join(LIB_DIR, rel);
  const parts = lib.name.split(':');
  const key = `${parts[0]}:${parts[1]}:${parts[3] || ''}`;
  registerLib(key, dest, baseUrl + urlPath);
}

console.log(`[bootstrap] Downloading ${cpMap.size} libraries...`);
const cpSet = new Set(cpMap.values());
const libTasks = downloads.filter((d) => cpSet.has(d.dest));
let libDownloaded = 0;
await runPool(libTasks, 16, async (t) => {
  if (await downloadFile(t.url, t.dest)) libDownloaded++;
});
console.log(`[bootstrap] Libraries ready (${libDownloaded} newly downloaded, ${cpMap.size} total on classpath)`);

// 5. Download vanilla 1.21.1 asset index + objects
const assetIndexId = mcMeta.assetIndex.id;
const assetIndexPath = path.join(ASSETS_DIR, 'indexes', `${assetIndexId}.json`);
await downloadFile(mcMeta.assetIndex.url, assetIndexPath);
const assetIndex = JSON.parse(fs.readFileSync(assetIndexPath, 'utf8'));
const objectEntries = Object.values(assetIndex.objects);
const uniqueHashes = Array.from(new Set(objectEntries.map((o) => o.hash)));

console.log(`[bootstrap] Syncing ${uniqueHashes.length} vanilla 1.21.1 asset objects...`);
let assetsDownloaded = 0;
await runPool(uniqueHashes, 24, async (hash) => {
  const prefix = hash.slice(0, 2);
  const dest = path.join(ASSETS_DIR, 'objects', prefix, hash);
  const url = `https://resources.download.minecraft.net/${prefix}/${hash}`;
  if (await downloadFile(url, dest)) assetsDownloaded++;
});
console.log(`[bootstrap] Assets ready (${assetsDownloaded} newly downloaded)`);

// 6. Save runtime-manifest.json for the stream orchestrator
const classpath = [...cpMap.values(), clientJarPath];
const runtimeManifest = {
  mcVersion: MC_VERSION,
  fabricLoader: FABRIC_LOADER,
  mainClass: fabricMeta.mainClass,
  assetIndex: assetIndexId,
  assetsDir: ASSETS_DIR,
  modsDir: MODS_DIR,
  classpath,
};
fs.writeFileSync(path.join(RUNTIME_DIR, 'runtime-manifest.json'), JSON.stringify(runtimeManifest, null, 2));
console.log(`[bootstrap] Wrote ${path.join(RUNTIME_DIR, 'runtime-manifest.json')}`);
