# Package CSMC for friends

**Future release instructions, not a published release.** Do this after Main finishes, reviews and freezes the intended features. No pack, installer, public download or final artifact hashes have been created by writing this document.

Goal: friends import one versioned pack, use the same CSMC binary/dependencies as the server, prepare their own local CS2 assets, and join with their own Minecraft Java accounts. Hosting/networking is covered separately in [infra.md](infra.md).

**Required friend platforms: Windows, Linux, and macOS.** One identical CSMC JAR/modpack serves all three; Java and asset-export executables must match each friend's OS and CPU architecture. All three platforms are release requirements, not optional future support.

## 1. What friends download

Use a **Modrinth-format `.mrpack`, imported into Prism Launcher**. It pins Minecraft and Fabric Loader and records dependency download hashes. The unpublished CSMC JAR goes inside `overrides/mods/`, so friends do not build it themselves. A Modrinth account or public Modrinth listing is not necessary to share a local `.mrpack` privately.

Publish a release folder containing only:

```text
csmc-RELEASE_ID.mrpack
csmc-asset-tools-RELEASE_ID.zip
README.txt
SHA256SUMS
```

`RELEASE_ID` must be unique for every changed pack, even while the internal mod version remains `0.1.0`. Use a version plus reviewed build/revision suffix. Never silently replace a release at the same name/URL. Include the CSMC source revision/artifact identity, exact pins, JAR SHA-256 and exporter version/checksums in the README or release manifest.

The public/private pack distinction does not grant extra content rights. Do not ship Minecraft game JARs, Valve models/textures/sounds/catalogs, your Steam content or credentials, or your personal launcher/game directory. Clients' asset exports stay local. Review your own code license and all third-party distribution terms before sharing; private sharing does not bypass third-party terms. Keep Minecraft's required unofficial-product disclaimer in the release notes.

## 2. Freeze the exact software

Current source pins; recheck `mod/gradle.properties` at the final release:

| Component | Required version / artifact |
|---|---|
| Minecraft Java Edition | `1.21.1` |
| Java runtime | Major `21`, native to the friend's OS/CPU |
| Fabric Loader | `0.19.5` |
| Fabric API | `0.116.17+1.21.1` |
| CSMC | Frozen `mod/build/libs/csmc-0.1.0.jar` |
| Exporter/tooling | Matching frozen exporter scripts; Source2Viewer CLI `20.1` is the currently documented baseline |

The dedicated server needs the same CSMC JAR and compatible pinned Loader/API, not the `.mrpack` launcher profile. See [infra.md](infra.md). Do not include JUnit, GameTest, Loom, Gradle, development dependencies, or server/world files in the client pack. No Sodium/Iris/Mod Menu dependency is currently required; add optional mods only after explicit compatibility checks and updating the lock.

At release freeze, Main builds the distributable **once**:

```sh
(
set -eu
cd /Users/ian/Projects/csmc/mod
export JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home
./gradlew remapJar
shasum -a 256 build/libs/csmc-0.1.0.jar
)
```

Distribute that exact file to the pack and server. Do not rebuild separately for each friend, select `build/libs/*.jar`, or use `-sources`, development or test JARs. Dependency ranges in `fabric.mod.json` are broader than these exact pins and do not enforce release equality. The release manifest/hash is the authority; `0.1.0` displayed in-game is not sufficient.

## 3. Create a clean authoring instance in Prism

1. Install a stable [Prism Launcher](https://prismlauncher.org/download/) release, record its version, and use it for the pack qualification check. No instance export has been exercised for this project yet.
2. Create a **new** instance: Minecraft `1.21.1`, Fabric Loader `0.19.5`. Select native Java 21 in the instance's Java settings. Do not clone `mod/run`, `mod/run-client2` or your personal Minecraft folder.
3. In the instance editor's Mods page, use the Modrinth download browser to add **Fabric API `0.116.17+1.21.1`**. Verify the selected game/version rather than accepting a newer recommendation.
4. Add the one frozen `csmc-0.1.0.jar` manually. This custom mod need not be uploaded anywhere to be included as an override.
5. Initially distribute **no personal configuration**. Let each friend choose volume, controls and viewmodel size. If a shared config is later needed, whitelist its exact paths and check it for local cache paths/debug settings first.
6. Prepare assets locally for the author's own qualification run (section 6), but keep them outside the instance/export. Do not give the pack an absolute path into the author's home directory.

### Export the `.mrpack`

Use Prism's **Export Instance** dialog and select the **Modrinth format** option. Set name, unique release/version ID and summary. Labels may differ with Prism versions; this workflow comes from upstream export source and must be checked against the stable application used for release.

Inspect the selection tree, not just the default exclusions. Export only the custom mod and explicitly approved configuration. Known Modrinth dependencies such as Fabric API should become hash-pinned downloads in the manifest rather than bundled third-party JARs. The local/unpublished CSMC JAR should become an override.

Explicitly exclude:

- `saves/`, world/server folders, datapacks from a personal world, player inventories and server operator lists.
- `options.txt`, `servers.dat`, launcher/account/session data, tokens, usernames/profile shortcuts and personal screenshots.
- Logs, crash reports, debug traces, caches, `.gradle`, `.fabric`, `__pycache__`, `.pyc` files and tool binaries.
- `.csmc/`, any CS2 export/cache, `manifest.json` from that cache, `skins/`, `models/`, `sounds/` and `.composited/` exports.
- Development JVM properties/environment (especially `csmc.devSkin`, screenshot/preload flags), absolute author cache paths, Gradle launch scripts and fake `CsmcPlayer1/2` launch identities.

Do not assume `saves/` is automatically excluded. Never export the launcher data directory containing accounts. Keep the exporter tools in their separate allowlisted ZIP, not among Minecraft instance overrides.

Expected structure (schematic, not a ready-to-use manifest):

```text
csmc-RELEASE_ID.mrpack  [ZIP]
  modrinth.index.json
  overrides/
    mods/
      csmc-0.1.0.jar
```

The index must use `formatVersion: 1`, `game: minecraft`, a unique `versionId`, exact dependencies `minecraft: 1.21.1` and `fabric-loader: 0.19.5`. Its Fabric API `files` entry must contain the correct relative `mods/...jar` path, HTTPS download URL, byte length, and **both SHA-1 and SHA-512** hashes. The pack's outer SHA-256 and the CSMC override's separately recorded SHA-256 cover the custom binary too. Do not hand-invent hashes or assume arbitrary download hosts are accepted; let Prism resolve known Modrinth files to their CDN metadata.

## 4. Package only the exporter code friends need

The mod synchronizes gameplay and skin identifiers, **not game assets**. Friends need the matching exporter revision and instructions to generate assets from their own lawfully accessible CS2 files.

Build a separate ZIP from a new, empty staging directory. The commands below are future-only and intentionally copy named code/docs, never the game cache:

```sh
(
set -eu
cd /Users/ian/Projects/csmc
STAGE="$HOME/csmc-asset-tools-stage"
OUT="$HOME/csmc-asset-tools-RELEASE_ID.zip"  # Set the actual release ID before running.
test ! -e "$STAGE"
test ! -e "$OUT"
mkdir -p "$STAGE/tools" "$STAGE/docs"
cp tools/export-cs2-assets tools/cs2_arms.py tools/cs2_guns.py \
  tools/cs2_knives.py tools/cs2_grenades.py tools/cs2_skins.py \
  tools/cs2_case.py tools/cs2_gloves.py tools/cs2_icons.py "$STAGE/tools/"
cp docs/setup.md docs/cs2-data.md "$STAGE/docs/"
# Add required license/attribution files for this frozen code before archiving.
# Recheck imports after glove or other exporter changes: add any new required helper modules explicitly.
cd "$STAGE"
shasum -a 256 tools/* docs/* > SHA256SUMS
python3 -m zipfile -c "$OUT" tools docs SHA256SUMS
)
```

This is a packaging recipe, not an existing release-builder or automatic installer. At freeze, make the helper allowlist complete for the actual exporter, including `cs2_gloves.py`. Missing helper imports are a release blocker. Pin the release-tested NumPy and Pillow versions in an exporter requirements file, include and checksum it in this ZIP, and use that file for friends' dependency installation. The commands below show the current dependency names, not a completed dependency lock. Include applicable project/third-party notices; Source2Viewer's attribution requirement is documented in `setup.md`. Prefer links to upstream Python/ffmpeg/Source2Viewer downloads over redistributing unreviewed platform-specific binaries.

Create the final release-folder `SHA256SUMS` **after** the pack, tools ZIP and README are final. On macOS, for example, run `shasum -a 256` on those three explicitly named files. Publish the expected archive checksums through the trusted release announcement as well; a checksum only inside a replaceable archive does not authenticate the download.

## 5. What to send friends

Send one trusted release-folder link (a private release/download location is sufficient), plus:

- Exact release ID and outer SHA-256 for both archives.
- Prism download link and Java 21 requirement; choose ARM64 versus x64 appropriately.
- Own Minecraft Java entitlement/Microsoft account required. Never share your account/session files.
- Own lawful CS2 file access and local asset export required; installing just the mod does not include CS models, animations, gloves, skins or sounds.
- Server address and allowlist instructions. The planned private endpoint is `memorized-server.tail0047af.ts.net:25565`, requiring authorized Tailscale access; it is **not deployed by this guide**. For non-Tailscale friends, send the public endpoint only after [infra.md](infra.md)'s external connectivity check succeeds. Never tell friends to use `localhost` for your remote server.

No passwords, Steam tokens, SSH keys or authentication URLs belong in the README or pack. You can use a private file host/GitHub release where appropriate, but do not publish a public pack until content rights/notices are reviewed.

## 6. Friend installation checklist

### A. Import the identical modpack

1. Download the two archives from the release link. Check the outer SHA-256 against the trusted announcement **before importing or running scripts**:
   - macOS: `shasum -a 256 /path/to/csmc-RELEASE_ID.mrpack`
   - Linux: `sha256sum /path/to/csmc-RELEASE_ID.mrpack`
   - Windows PowerShell: `Get-FileHash 'C:\Downloads\csmc-RELEASE_ID.mrpack' -Algorithm SHA256`
   Repeat for the asset-tools ZIP. A mismatch means stop and obtain the correct files.
2. Install Prism, then sign into **your own** Microsoft account with Minecraft Java Edition.
3. **Add Instance → Import**, selecting the `.mrpack` file or trusted pack URL. Let Prism fetch its pinned Minecraft/Fabric/dependency files. You do not need the Fabric installer or a JDK/Gradle project to use a Prism instance.
4. In the instance Java settings, select **Java 21**, native to the computer. Prism offers automatic Java management in supported installations; verify the selected runtime instead of relying on the system `java` command. A desktop Java runtime is needed on clients (do not blindly follow the server's headless-JRE instructions).
5. Check Versions shows Minecraft `1.21.1` / Fabric `0.19.5`, and Mods has exactly the intended CSMC JAR and Fabric API `0.116.17+1.21.1`. Use Open Folder to hash the CSMC JAR against the release README if needed. Do not add extra mods before this baseline works.

### B. Generate local CS2 assets

Unzip the separately checksummed asset tools. Requirements:

| Requirement | Notes |
|---|---|
| Python | `3.9+`; glove export also requires **NumPy and Pillow** in the Python environment used to run the exporter |
| Source2Viewer CLI | Matching release/OS/CPU executable, not just its GUI; use release-tested version |
| ffmpeg | On PATH, with `libvorbis` or native Vorbis encoding; OGG output is needed for in-game audio |
| CS2 files | Own `game/csgo/pak01_dir.vpk` plus referenced numbered chunks; `game/core` may supply shared grenade audio |
| Cache filesystem | Writable external directory supporting hard links (e.g. local NTFS/APFS/ext4); avoid unverified FAT/exFAT/network/cloud-synced folders |

The CLI tools support multiple operating systems upstream, but this project's complete Windows/Linux export-and-play workflow has **not** yet been qualified. Do not advertise those platforms as one-click installs until their release checks pass. Pick native Apple Silicon/x64 tools on macOS as appropriate. Framework-dependent Source2Viewer builds may need a .NET runtime; use the official platform release instructions rather than assuming every build is self-contained.

Example macOS/Linux commands from the extracted tools directory; replace `RELEASE_ID` and the two executable/archive paths:

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install numpy Pillow  # At release, use the shipped, tested requirements file instead.
export CSMC_S2V_CLI="/absolute/path/to/Source2Viewer-CLI"
export CSMC_CACHE="$HOME/.csmc/cache-RELEASE_ID"
VPK="/absolute/path/to/game/csgo/pak01_dir.vpk"
python3 tools/export-cs2-assets --vpk "$VPK"
python3 tools/export-cs2-assets --vpk "$VPK" --knives
python3 tools/export-cs2-assets --vpk "$VPK" --arms
python3 tools/export-cs2-assets --vpk "$VPK" --gloves
python3 tools/export-cs2-assets --vpk "$VPK" --grenades
python3 tools/export-cs2-assets --vpk "$VPK" --skins
python3 tools/export-cs2-assets --vpk "$VPK" --icons
python3 tools/cs2_case.py --vpk "$VPK"
python3 tools/cs2_case.py --vpk "$VPK" --case crate_community_4 --item inventory_weapon_case
```

These are separate modes; do not combine `--arms`, `--gloves`, `--knives`, `--grenades`, `--skins`, `--icons` or `--gun-clips` in one invocation. A fresh cache and the frozen exporter avoid mixing old/new animation/catalog formats. Firearm export includes its clips; `--gun-clips` is the separate clip refresh mode if needed. For shared grenade audio add `--extra-vpk /absolute/path/to/game/core/pak01_dir.vpk` to the grenade command when available, with its chunks present too. See the release's final `setup.md` for glove export details.

For Windows PowerShell, create an isolated environment and invoke its Python directly (no activation-policy change or Unix shebang required):

```powershell
py -3 -m venv .venv
$Python = Join-Path $PWD '.venv\Scripts\python.exe'
& $Python -m pip install numpy Pillow  # At release, use the shipped, tested requirements file instead.
$env:CSMC_S2V_CLI = 'C:\Tools\Source2Viewer\Source2Viewer-CLI.exe'
$env:CSMC_CACHE = "$HOME\.csmc\cache-RELEASE_ID"
$Vpk = 'D:\SteamLibrary\steamapps\common\Counter-Strike Global Offensive\game\csgo\pak01_dir.vpk'
& $Python tools/export-cs2-assets --vpk $Vpk
& $Python tools/export-cs2-assets --vpk $Vpk --gloves
# Repeat the separate --knives, --arms, --grenades, --skins and --icons modes and case commands above with & $Python.
```

Check exporter results, not just directory existence. Missing VPK chunks or failed required models/textures/audio must be resolved before claiming a complete export. The currently documented M14 asset is absent from the inspected CS2 content; record this as a known placeholder limitation, not an excuse to ignore unrelated failures. WAV/MP3 fallback exports do not supply the OGG playback expected by the mod.

In Prism's **instance JVM arguments**, set `-Dcsmc.cache=/absolute/path/to/your/cache-RELEASE_ID`. On Windows use a quoted argument such as `"-Dcsmc.cache=C:\Users\YourName\.csmc\cache-RELEASE_ID"` when the path contains spaces. Do not paste the author's home path; do not assume a GUI launcher inherits terminal environment variables. The default, if no override is used, is your own `~/.csmc/cache`.

### C. Join and verify

Launch that Prism instance, add the server address from the release README, and join after the owner allowlists your actual Java username. Keep online authentication enabled; `runLanClient1/2` and fake development usernames are not friend installation methods.

Check model/arms/skin/sound loading, inspect/reload/scope behavior, and magazine/reserve conservation with another real client. Open **Options → Gun Viewmodel...** for local size/position preferences. Cache processing can take time on first launch; a successful connection alone does not prove all art is loaded.

## 7. Release qualification before sharing

Use a clean imported instance, not the author's Gradle client:

- Inspect `.mrpack` with a ZIP reader: only the intended mod/config overrides; exact version/hash-pinned dependencies; no accounts, worlds, private exports, machine paths or debug flags.
- Confirm CSMC override SHA-256 matches the server and release manifest; confirm Fabric API metadata/version and dependency hashes match the pinned file. Test checksum mismatch rejection rather than bypassing errors.
- Import with the stable Prism version recorded for release and launch with Java 21. Verify no missing class/mixin or network payload errors against the frozen dedicated server.
- Extract the asset-tools ZIP in a fresh folder and ensure all sibling Python imports resolve. Before calling the release plug-and-play, verify clean pack import, local export, audio, cache selection and actual server play on **Windows, Linux, and macOS**, using the friends' actual CPU architectures. One successful Mac run does not satisfy this gate.
- Freeze the private CS2 source build/tool/export compatibility expectations. Identical scripts do not imply byte-identical exports: source updates, path/mtime fingerprints and tool versions can differ. Do not hash whole friends' manifests and expect equality. Compare required catalog IDs/schema/asset coverage instead, and keep server metadata compatible with client exports.
- Recheck new glove/movement dependencies and any added scripts after integration. This guide records current evidence, not an assurance that unfinished features need no packaging changes.
- Review licenses/notices for every bundled file and referenced mod; don't ship unlicensed assets because a launcher can import them.

## 8. Updates and troubleshooting

Ship a new unique pack/tools release and checksums for every protocol/schema/code update. Keep old files available for deliberate rollback. The safest upgrade is importing the new pack as a **separate Prism instance**; preserve the old instance/cache until the new one is accepted. Change the server and all clients together if the packet format changed. Avoid blindly overwriting friends' personal controls, volume or viewmodel settings.

Maintain a separate cache per incompatible exporter/content release and select it through instance JVM arguments. Never delete the previous cache to force an upgrade. Instance re-import can remove/reapply previous overrides, so do not treat the pack as storage for a friend's personal config. Restore compatible old JARs/export schema and server snapshot together when rolling back; see [infra.md](infra.md).

| Symptom | First checks |
|---|---|
| Connection refused | Correct remote endpoint, server running, tailnet permission or public forwarding; not localhost |
| Authentication/allowlist failure | Real signed-in Java account; owner has allowlisted its actual username; don't disable online-mode |
| Missing mixin/class, incompatible payload, disconnect at join | Same CSMC hash and exact Loader/API/Minecraft pins; remove stale duplicate JARs |
| Placeholder guns/arms/skins | Correct cache JVM argument, complete owner-local export, matching catalog/manifest/sidecars; client restart after catalog changes |
| No CS sounds | ffmpeg available during export, actual OGG files generated, client volume settings |
| Script import or chunk errors | All frozen sibling helpers included; index plus required numbered/core VPK chunks present |
| A pack imports but features differ | Pack/JAR hash, server metadata snapshot and local export compatibility; version label alone is insufficient |

For support, send release ID, OS/CPU, Java version, a sanitized launcher/game log and screenshots. Logs can contain usernames, local paths, IPs and authentication data; inspect before sharing. Never send account databases, access tokens, full launcher folders or Steam credentials.

## Evidence and sources

Read-only repository inspection confirmed pins, artifact layout, cache consumers and exporter modes. No modpack builder, friend installer or cross-platform setup automation currently exists. This document's export/import/build commands have not been run as a release. Final binaries, hashes, Windows/Linux qualification and a public download URL remain release-time work.

- [Prism downloads](https://prismlauncher.org/download/), [modpack import](https://prismlauncher.org/wiki/getting-started/download-modpacks/), [Import tab](https://prismlauncher.org/wiki/help-pages/zip-import/)
- [Prism Java installation](https://prismlauncher.org/wiki/getting-started/installing-java/), [Java settings](https://prismlauncher.org/wiki/help-pages/java-settings/)
- [Modrinth pack format](https://support.modrinth.com/en/articles/8802351-modrinth-modpack-format-mrpack), [modpack permissions](https://support.modrinth.com/en/articles/8797527-obtaining-modpack-permissions)
- [Prism Modrinth exporter source](https://github.com/PrismLauncher/PrismLauncher/blob/develop/launcher/modplatform/modrinth/ModrinthPackExportTask.cpp), [export selection source](https://github.com/PrismLauncher/PrismLauncher/blob/develop/launcher/ui/dialogs/ExportInstanceDialog.cpp); confirm behavior against the chosen stable app, not just develop.
- [Source2Viewer CLI](https://s2v.app/ValveResourceFormat/guides/command-line.html), [Steam Subscriber Agreement](https://store.steampowered.com/subscriber_agreement/), [Minecraft Usage Guidelines](https://www.minecraft.net/en-us/usage-guidelines)
- Project: `mod/gradle.properties`, `mod/build.gradle`, `CachePaths.java`, `tools/export-cs2-assets` and its sibling helpers; [setup.md](setup.md), [infra.md](infra.md).
