# CS 1.6 data → Minecraft mod: research report

Scope: get real Counter-Strike 1.6 (GoldSrc) weapon behaviour, models and sounds into a Java Fabric mod using only the user's own Steam copy. Redirected from CS:S: the user owns CS 1.6 and CS:GO, not CS:S. Nothing here downloads or redistributes Valve content.

Labels: **[OBS]** read directly from a cited source this session. **[INF]** inference or memory, not verified. **[UNV]** could not be checked.

Source access: the Valve Developer Community wiki (developer.valvesoftware.com) is behind an Anubis proof-of-work wall and could not be fetched. SteamDB returned 403. Wiki-only facts are therefore [INF] or [UNV].

---

## 1. Getting the files onto macOS arm64 (no game launch)

### What is needed
- CS 1.6 is Steam **app 10** ("Counter-Strike"). It layers on Half-Life base content (app 70) and the HLDS tool (app 90). [OBS] The `dgibbs64/HLDS-appmanifest` README lists the CS 1.6 manifests as `10 70 90`, with the server installed via `+app_update 90 +app_set_config "90 mod cstrike"`. https://github.com/dgibbs64/HLDS-appmanifest/blob/main/README.md
- Exact depot IDs for app 10 are [UNV] (SteamDB blocked). Do not hardcode them. Use `+app_update 10`, which fetches all depots for the chosen platform. Run `+app_info_print 10` (a SteamCMD console command, [INF]) if depot ids are ever needed for `+download_depot`.
- Login: the user's own Steam account is required for app 10, because it is a paid, owned game. [INF] Anonymous login works for the HLDS app 90 dedicated server (https://counter-strike-boost.com/tutorials/steamcmd-download-appid-90, [OBS] per search snippet). Whether app 90 + `mod cstrike` includes the client-side `v_*.mdl` models and `weapons/*.wav` sounds is [UNV]. The server DLL precaches those paths, so the server files likely carry them, but this is not confirmed. Prefer app 10 from the owned account.

### Force the Windows platform on macOS
- `+@sSteamCmdForcePlatformType <os>` downloads files for another platform. [OBS] The GameServerManagers docker-steamcmd README documents the option with the values linux, windows, macos, and notes it and `+force_install_dir` must precede `+login`. https://github.com/GameServerManagers/docker-steamcmd
- SteamCMD itself is x86 only. [OBS] Same README: "SteamCMD is x86-only". On Apple Silicon it runs through Rosetta 2 [INF], which is a one-time `softwareupdate --install-rosetta`. Homebrew has a `steamcmd` cask: https://formulae.brew.sh/cask/steamcmd. Whether that cask works on arm64 is [UNV]. Fallback: Valve's macOS tarball under Rosetta, or DepotDownloader (https://github.com/SteamRE/DepotDownloader, a .NET app that can run on arm64, [INF]).
- Order matters: `@` settings and `force_install_dir` come before `login` [OBS, same README].

### Commands
```sh
# one-time
softwareupdate --install-rosetta --agree-to-license
brew install --cask steamcmd            # or unpack Valve's steamcmd_osx.tar.gz

mkdir -p ~/csmc-assets/cs16

# CS 1.6 client content, Windows depots, user's own account (Steam Guard prompts once)
steamcmd +@sSteamCmdForcePlatformType windows \
         +force_install_dir ~/csmc-assets/cs16 \
         +login YOUR_STEAM_USER \
         +app_update 10 validate \
         +quit
```
Expected layout [INF]: `~/csmc-assets/cs16/cstrike/{models,sound,sprites,*.wad,sound/materials.txt}` and `~/csmc-assets/cs16/valve/` (Half-Life base). Half-Life base content (app 70) may also be needed, because CS 1.6 falls back to `valve/` for some assets. Add `+app_update 70 validate` if `valve/` is missing or incomplete. [INF]

Known HLDS quirk: `app_update 90` can silently download an incomplete file set. The fix is to drop in prebuilt `appmanifest_{10,70,90}.acf` files and retry. [OBS] https://github.com/dgibbs64/HLDS-appmanifest. This only matters if the server fallback is used.

Fallbacks: DepotDownloader (`-app 10 -os windows`, [INF]), or copy the folder from a Windows or Steam Deck install.

Content is stored as loose files (`.mdl`, `.wav`, `.wad`, `.bsp`). GoldSrc has no VPK for CS 1.6. [INF] Newer Steam builds may ship `.gcf`-free loose files only. No VPK reader is needed for the 1.6 route.

---

## 2. Gameplay data: it lives in code, not scripts

### Primary source
**ReGameDLL_CS** (reverse-engineered `mp.dll` / `cs.so`), https://github.com/rehlds/ReGameDLL_CS, MIT licence [OBS: README says "License: MIT"]. Key files, all read from `raw.githubusercontent.com/rehlds/ReGameDLL_CS/master/`:
- `regamedll/dlls/weapons.h`: damage, range modifier, reload time, accuracy divisor, max speed constants.
- `regamedll/dlls/weapontype.h`: clip sizes (`ClipSizeType`), default give, max ammo per ammo type (`MAX_AMMO_*`).
- `regamedll/dlls/wpn_shared/wpn_<name>.cpp`: per-weapon fire logic, spread branches, cycle time, `KickBack` recoil tables.
- `regamedll/dlls/cbase.cpp`: `CBaseEntity::FireBullets3`, the penetration and spread routine.
- `regamedll/dlls/player.cpp`: `CBasePlayer::TraceAttack` (hit-group multipliers) and `TakeDamage` (armour, per-weapon armour ratio).
- `regamedll/pm_shared/pm_shared.cpp`: `PM_DropPunchAngle` (recoil decay).

Caveat: the code is built with `REGAMEDLL_FIXES` / `REGAMEDLL_ADD` gates. The `#else` branches are the original 1.6 behaviour, and the fixed branches differ slightly (for example `KickBack` boundary handling). Mirror the `#else` (original) paths unless the user wants the fixed variants. [OBS]

The older `FWGS/regamedll` archive and the HL SDK (`ValveSoftware/halflife`, Valve SDK licence) are secondary sources.

### Damage pipeline (all [OBS] unless noted)
1. Per shot, `FireBullets3(vecSrc, dir, spread, distance, penetration, bulletType, damage, rangeModifier, ...)` is called with a **spread cone** (a scalar). The shot direction is `dir + x*spread*right + y*spread*up`, where `x` and `y` are each the sum of two uniform(-0.5,0.5) samples. Samples come from `UTIL_SharedRandomFloat(shared_rand+0..3)` for players, so client and server share the seed (`m_pPlayer->random_seed`).
2. Range falloff, per penetrated segment: `damage *= rangeModifier ^ (distance / 500)`, where `distance = traceFraction * remainingDistance`.
3. Hit-group multipliers (`TraceAttack`): head ×4, chest ×1, stomach ×1.25, arms ×1 [chest/arm values partly read], legs ×0.75. Head hit with `ARMOR_VESTHELM` is a spark, not blood. Shield hits zero the damage.
4. Armour (`TakeDamage`): base `ARMOR_RATIO = 0.5`, `ARMOR_BONUS = 0.5` (`player.h`). Per-weapon multiplier on the ratio is below. `healthDamage = ratio*damage`, `armorDamage = (damage - healthDamage) * bonus`. If armour is exhausted, the remainder returns to health. Explosions double the bonus.

| Weapon | armour-ratio multiplier on 0.5 |
|---|---|
| AK47, Galil | 1.55 |
| Scout, Knife | 1.7 |
| AWP | 1.95 |
| G3SG1 | 1.65 |
| SG550 | 1.45 |
| M249 | 1.5 |
| Deagle, FiveSeven, P90 | 1.5 |
| AUG, M4A1, Famas, SG552 | 1.4 |
| P228 | 1.25 |
| Elite, Glock18 | 1.05 |
| MAC10 | 0.95 |
| others (MP5N, TMP, UMP45, USP, M3, XM1014) | no case in the switch, so 1.0 (ratio stays 0.5) [INF from switch having no default] |

So the contract's `armor_ratio` is `0.5 * multiplier`, i.e. the fraction of damage that goes to health when armour is present.

### Bullet types: penetration power and max penetration distance (`FireBullets3` switch)
| Bullet | penetration power | max distance |
|---|---|---|
| 9mm | 21 | 800 |
| .45 ACP | 15 | 500 |
| .50 AE | 30 | 1000 |
| 7.62 NATO | 39 | 5000 |
| 5.56 NATO | 35 | 4000 |
| .338 Magnum | 45 | 8000 |
| 5.7mm | 30 | 2000 |
| .357 SIG | 25 | 800 |
| anything else | 0 | 0 |

### CS 1.6 bullet penetration algorithm (from `FireBullets3`)
```
power, maxDist = by bulletType
dmgMod = 0.5
loop while penetration != 0:
    trace vecSrc -> vecEnd
    texType = UTIL_TextureHit(...)   # char from sound/materials.txt
    switch texType:
        METAL    : power *= 0.15; dmgMod = 0.2;  sparks
        CONCRETE : power *= 0.25
        GRATE    : power *= 0.5;  dmgMod = 0.4;  sparks
        VENT     : power *= 0.5;  dmgMod = 0.45; sparks
        TILE     : power *= 0.65; dmgMod = 0.3
        COMPUTER : power *= 0.4;  dmgMod = 0.45; sparks
        WOOD     : dmgMod = 0.6
        default  : unchanged  (dmgMod keeps its previous value, initial 0.5)
    if hit:
        penetration--
        curDist = frac * distance
        damage *= rangeMod ^ (curDist / 500)
        if curDist > maxDist: penetration = 0
        if !IsPenetrableEntity: penetration = 0
        if shield hit: stop
        if hit entity not SOLID_BSP or penetration == 0:
            power = 42; dmgMod = 0.75; distMod = 0.75   # entities, such as players, and the last segment
        else distMod = 0.5
        vecSrc = hitPos + dir * power               # re-enter past the surface by `power` units
        distance = (distance - curDist) * distMod
        vecEnd = vecSrc + dir * distance
        TraceAttack(damage)
        damage *= dmgMod
    else penetration = 0
```
Notes [OBS]:
- `iPenetration` per weapon is the number of surfaces the bullet may pass through (table below). Wall thickness is not measured. The bullet is simply restarted `power` units beyond the impact point, so a thin wall passes and a thick one is hit again.
- `dmgMod` and `power` are mutated cumulatively across loop iterations (`power *= ...` repeats), a quirk to keep for fidelity.
- `UTIL_TextureHit` maps the texture name to a material char via `sound/materials.txt` (`LOAD_FILE_FOR_ME("sound/materials.txt", ...)`, [OBS] in `sound.cpp`). That file is read from the user's install at runtime. The char-to-class code set (C, M, D, V, G, T, S, W, P, Y, F, plus snow) is [OBS] only in part (`CHAR_TEX_DIRT`, `SNOW`, `GLASS`, `COMPUTER` appear in `sound.cpp`).
- Minecraft mapping: GoldSrc textures map to Minecraft block materials by a hand table (stone to concrete, iron to metal, planks to wood, glass and so on). The `materials.txt` data cannot be applied to Minecraft blocks directly. That table is mod-authored.
- Shotguns do not use `FireBullets3`. They call `FireBuckshots(count, ..., vecCone, 3000 or 3048, ..., damage)`, with `M3` 9 pellets and `XM1014` 6. The cone vectors (`M3_CONE_VECTOR` etc.) were not retrieved [UNV].

### Spread and accuracy model (all [OBS])
Spread is a scalar passed to `FireBullets3`, computed per shot from player state:
- **Rifles/SMGs**: `m_flAccuracy` rises with shots fired in a burst: `acc = (shots³ / DIVISOR) + 0.35`, capped at 1.25 (AK47: divisor 200 → `AK47_ACCURACY_DIVISOR`). `m_iShotsFired` and `m_flAccuracy` reset to 0 and 0.2 on deploy and reload. Spread by state, AK47:
  - airborne: `0.04 + 0.4*acc`
  - speed > 140: `0.04 + 0.07*acc`
  - otherwise: `0.0275*acc`
  Other rifles use the same three-branch shape with different constants (table below).
- **Pistols (semi-auto)**: `acc` is time-based, not shot-count based. USP: on each press `acc -= (0.3 - (now - lastFire)) * 0.275`, clamped to [0.6, 0.92]. Spread = `base * (1 - acc)`, with base chosen by airborne / moving / ducking / standing (USP unsilenced base values 1.2 / 0.225 / ? / ?; the ducking and standing values were cut off in the fetch, so the unsilenced duck and stand bases are [UNV]. Silenced: 1.3 / 0.25 / 0.125 / 0.15). Pistol shots require a fresh trigger pull (`m_iShotsFired > 1` returns).
- **Snipers**: Scout and AWP use discrete spreads and no `acc`: AWP unscoped-state spread by stance 0.85 air, 0.25 (>140), 0.1 (>10), 0.0 duck, 0.001 stand. Scout: 0.2 / 0.075 / 0 / 0.007. G3SG1 and SG550 mix `(1-acc)*spread`. Scoped state handling is in the same files.
- Spread unit: the cone scalar multiplies the right/up vectors, so it is roughly a tangent (radians for small angles), not degrees. [INF]

### Recoil model (all [OBS])
Recoil is a view **punch angle** applied by `CBasePlayerWeapon::KickBack(up_base, lateral_base, up_modifier, lateral_modifier, up_max, lateral_max, direction_change)` after each shot (original `#else` path):
```
if shotsFired == 1: kickUp = up_base;     kickLat = lat_base
else:               kickUp = shotsFired*up_modifier + up_base
                    kickLat = shotsFired*lat_modifier + lat_base
punch.pitch -= kickUp;   clamp to >= -up_max
if direction == 1: punch.yaw += kickLat (clamp <= lat_max) else punch.yaw -= kickLat (clamp >= -lat_max)
if direction_change>0 && random(0..direction_change)==0: direction = !direction
```
- Decay: `PM_DropPunchAngle`: normalise the punch vector, `len -= (10 + len*0.5) * frametime`, floor at 0. [OBS] `pm_shared.cpp`
- Shots are fired along `v_angle + punchangle` (`UTIL_MakeVectors(v_angle + punchangle)`), so recoil moves the aim point. [OBS]
- The contract field `recoil` as a "list of [pitch,yaw] steps" does **not exist** in 1.6. The model is the 7-number `KickBack` tuple per stance (moving / airborne / ducking / standing), with random yaw direction. Recommend extending the weapon JSON with a `kickback` object (keyed by stance) instead of a step list. See the mapping table.
- AK47 `KickBack` args by stance (moving, air, duck, stand): `(1.5,0.45,0.225,0.05,6.5,2.5,7)`, `(2.0,1.0,0.5,0.35,9.0,6.0,5)`, `(0.9,0.35,0.15,0.025,5.5,1.5,9)`, `(1.0,0.375,0.175,0.0375,5.75,1.75,8)`. Per-weapon tuples for all 24 guns come from the same `wpn_*.cpp` files and are a mechanical extraction, not yet written into JSON.

### Per-weapon constants [OBS]
Columns: dmg = `*_DAMAGE`; rm = range modifier; clip; reserve = `MAX_AMMO_*` of the ammo type; reload s; cycle s (primary, as passed to `*Fire`; pistols subtract a constant inside, shown as `x−y`); pen = `iPenetration`; bullet type; dist = distance argument.

| Weapon | dmg | rm | clip | ammo (reserve) | reload | cycle | pen | bullet | dist |
|---|---|---|---|---|---|---|---|---|---|
| ak47 | 36 | 0.98 | 30 | 762nato (90) | 2.45 | 0.0955 | 2 | 7.62 | 8192 |
| aug | 32 | 0.96 | 30 | 556nato (90) | 3.3 | 0.0825 (0.135 zoomed) | 2 | 5.56 | 8192 |
| awp | 115 | 0.99 | 10 | 338magnum (30) | 2.5 | 1.45 | 3 | .338 | 8192 |
| deagle | 54 | 0.81 | 7 | 50ae (35) | 2.2 | 0.3−0.075 | 2 | .50AE | 4096 |
| elite | 36 | 0.75 | 30 | 9mm (120) | 4.5 | 0.2−0.078 or −0.125 | 1 | 9mm | 8192 |
| famas | 30 (burst 34) | 0.96 | 25 | 556nato (90) | 3.3 | 0.0825 (burst 0.55) | 2 | 5.56 | 8192 |
| fiveseven | 20 | 0.885 | 20 | 57mm (100) | 2.7 | 0.2−0.05 | 1 | 5.7 | 4096 |
| g3sg1 | 80 | 0.98 | 20 | 762nato (90) | 3.5 | 0.25 | 3 | 7.62 | 8192 |
| galil | 30 | 0.98 | 35 | 556nato (90) | 2.45 | 0.0875 | 2 | 5.56 | 8192 |
| glock18 | 25 | 0.75 | 20 | 9mm (120) | 2.2 | 0.2−0.05 (burst call uses 0.5) | 1 | 9mm | 8192 |
| m249 | 32 | 0.97 | 100 | 556natobox (200) | 4.7 | 0.1 | 2 | 5.56 | 8192 |
| m3 | 20 ×9 pellets | n/a | 8 | buckshot (32) | per-shell | 0.875 | n/a | buckshot | 3000 |
| m4a1 | 32 (sil 33) | 0.97 (sil 0.95) | 30 | 556nato (90) | 3.05 | 0.0875 | 2 | 5.56 | 8192 |
| mac10 | 29 | 0.82 | 30 | 45acp (100) | 3.15 | 0.07 | 1 | .45 | 8192 |
| mp5navy | 26 | 0.84 | 30 | 9mm (120) | 2.63 | 0.075 | 1 | 9mm | 8192 |
| p228 | 32 | 0.8 | 13 | 357sig (52) | 2.7 | 0.2−0.05 | 1 | .357SIG | 4096 |
| p90 | 21 | 0.885 | 50 | 57mm (100) | 3.4 | 0.066 | 1 | 5.7 | 8192 |
| scout | 75 | 0.98 | 10 | 762nato (90) | 2.0 | 1.25 | 3 | 7.62 | 8192 |
| sg550 | 70 | 0.98 | 30 | 556nato (90) | 3.35 | 0.25 | 2 | 5.56 | 8192 |
| sg552 | 33 | 0.955 | 30 | 556nato (90) | 3.0 | 0.0825 (0.135 zoomed) | 2 | 5.56 | 8192 |
| tmp | 20 | 0.85 | 30 | 9mm (120) | 2.12 | 0.07 | 1 | 9mm | 8192 |
| ump45 | 30 | 0.82 | 25 | 45acp (100) | 3.5 | 0.1 | 1 | .45 | 8192 |
| usp | 34 (sil 30) | 0.79 | 12 | 45acp (100) | 2.7 | 0.225−0.075 | 1 | .45 | 4096 |
| xm1014 | 20 ×6 pellets | n/a | 7 | buckshot (32) | per-shell | 0.25 | n/a | buckshot | 3048 |
| knife | stab 65 / swing 15 (fast 20); backstab ×3 | n/a | none | n/a | n/a | slash 0.4, stab 1.1 etc. | n/a | n/a | stab 32 / swing 48 |

Caveats [OBS unless noted]:
- The `elite` `FireBullets3` call appears to have the penetration/bulletType arguments in swapped order in the fetched source (`8192, BULLET_PLAYER_9MM, 1`). Read the file before encoding.
- `GetNextAttackDelay(x)` wraps the cycle time. Its effect (client weapon prediction offsets) was not read [UNV].
- Reload times are `*_RELOAD_TIME` constants. The code notes they can differ from the model animation length (for example G3SG1: constant 3.5 vs 4.7 s animation), so animation playback must be rescaled or clamped. [OBS]
- Movement speeds (`*_MAX_SPEED`, for example AK 221, AWP 210 unscoped [unread], scoped 150) are also in `weapons.h`; they are not in the contract but are cheap to add.

### Mapping to the weapon JSON contract
CS 1.6 has no `weapon_*.txt`. Every "script key" below is a source constant or expression.

| Contract field | CS 1.6 source | Notes |
|---|---|---|
| `id` | class suffix (`weapon_ak47`) | direct |
| `display_name` | none in code; hand-supplied (client localisation `cstrike/resource` is [UNV]) | **not provided** |
| `damage` | `*_DAMAGE` in `weapons.h` | direct. Shotguns: per pellet, plus a `pellets` field |
| `rate_of_fire_rpm` / `cycle_time_s` | cycle arg to `*Fire` (minus pistol offset) | prefer `cycle_time_s`; rpm = 60/cycle |
| `magazine_size` | `*_MAX_CLIP` (`weapontype.h`) | direct |
| `reserve_ammo` | `MAX_AMMO_<type>` (`weapontype.h`) | cap per ammo type (not the buy-time grant) |
| `reload_time_s` | `*_RELOAD_TIME` | see animation mismatch caveat |
| `range` | `distance` arg to `FireBullets3` (8192 / 4096; 3000 buckshot) | GoldSrc units. 1 inch ≈ 1 unit, ~1 block ≈ 40 units [INF], so scale needed |
| `range_modifier` | `*_RANGE_MODIFER` | per 500 units `dmg *= rm^(d/500)` |
| `penetration_power` | derived from bullet type (table above) | split into two fields: `penetration_power` + `penetration_distance` |
| (extra) `penetration_count` | `iPenetration` arg (1/2/3) | **new, needed**. CS:S scripts do not apply |
| `armor_ratio` | `0.5 * per-weapon multiplier` (`player.cpp`, `player.h`) | derived. `armor_bonus` 0.5 global |
| `spread_base` | stand-still branch coefficient (e.g. AK 0.0275 × acc) | **partial**: spread is a formula of stance × accuracy |
| `spread_moving` | moving branch (AK `0.04 + 0.07*acc`) | **partial**: plus airborne branch, duck branch |
| `recoil` | `KickBack(...)` 7-tuple per stance | **contract mismatch**: no [pitch,yaw] list in 1.6. Use a `kickback` object. `recoil: null` is wrong for every gun |
| `automatic` | rifles/SMGs: no semi gate; pistols/snipers: `m_iShotsFired > 1` or similar gate | derive per weapon, [INF] for exact set |
| `ammo_type` | `pszAmmo1` | direct (762Nato etc.) |
| Not provided anywhere, add yourself | `accuracy_divisor`, `accuracy_min/max`, `accuracy_decay`, `moving_speed_threshold` (140; 0 for pistols), `max_speed`, `silencer`/`burst` variants, `zoom_fov` | read from code |

Extra items the contract needs: `bullet_type`, `penetration_distance`, `penetration_count`, `kickback{moving,air,duck,stand}`, `spread_air`, `spread_duck`, `pellets`, `armor_bonus`.

### Reconstructions and other sources checked
- ReGameDLL_CS: primary, above.
- `Metastruct/gmod-csweapons` (Unlicense) ports **CS:S** C++ to Lua: relevant only for the cross-check, not 1.6. [OBS] It states it "doesn't contain the latest balance changes and recoils/spread patterns".
- Source SDK 2013 contains no `cstrike` game code. (A path probe for `shared/cstrike/weapon_csbase.cpp` returned 404.) [OBS]
- AlliedModders "CS Weapons Information" lists `ClipMaxAmmo`, `MaxSpeed`, etc. by dump: https://wiki.alliedmods.net/CS_Weapons_Information [OBS as a search hit only; contents unread].

---

## 3. Asset pipeline (GoldSrc)

### Formats [OBS from search/headers; internals from `studio.h`]
- Models are GoldSrc **MDL v10** (`IDST` header): `studio.h` defines bones, bodyparts, meshes as triangle strips/fans, sequences (animation), textures, hitboxes, attachments, and events. Header fields seen: `numseqgroups` (demand-loaded external sequence files), `numtextures` / `texturedataindex` (raw palettised textures embedded in the model), `STUDIO_LOOPING` sequence flag. Source: `ValveSoftware/halflife` `studio.h` (found in the mdlviewer or engine dir; https://github.com/ValveSoftware/halflife).
- Weapon models are `models/v_<w>.mdl` (first person), `p_<w>.mdl` (third person), `w_<w>.mdl` (world); paths from `Precache()` in each `wpn_*.cpp`. [OBS] Example: `models/v_ak47.mdl`, `w_ak47.mdl`, `rshell.mdl`.
- Animations are sequences inside the v_ model; the enums (`AK47_DRAW`, `AK47_RELOAD`, ...) are sequence indices in `weapons.h` (`ak47_e`). [OBS] Sequences are bone-keyframe RLE-compressed (`mstudioanimvalue_t`), sampled at the sequence fps. [INF]
- Weapon sounds are wavs under `sound/weapons/` (`weapons/ak47-1.wav`, `ak47_clipout.wav`, `ak47_boltpull.wav`...). [OBS]
- Textures inside MDLs are 8-bit palettised bitmaps embedded in the file, so no WAD is needed for weapon models. Level textures are in `*.wad`, which matter only if worlds are imported. [INF]
- Fire effects (muzzle flash, anim events) are in client events (`events/ak47.sc`), referenced by `PRECACHE_EVENT`. [OBS]

### Tools
| Tool | Role | macOS arm64 | Licence | Maintenance | Java-native |
|---|---|---|---|---|---|
| **Crowbar** (https://github.com/ZeqMacaw/Crowbar) | MDL v10 decompile → SMD/QC (+BMP) | no: .NET Framework / WinForms, Windows only | [UNV] | active historically | no |
| **studiodec** (https://github.com/wootguy/studiodec) | CLI GoldSrc MDL decompiler (stripped Crowbar) | no: VB.NET, VS build, 32-bit x86 Windows (README: "switch to x86"); README says a crossplatform C++ one "doesn't exist yet" [OBS] | "Other" [OBS] | low (1 star) | no |
| **Toodles2You/halflife-tools** (https://github.com/Toodles2You/halflife-tools) | GoldSrc model & sprite decompiler | [UNV] language not read | [UNV] | [UNV] | no |
| **XiangXtreme/goldsrc-model-toolchain** (https://github.com/XiangXtreme/goldsrc-model-toolchain) | Blender 5.2 MDL v10 import/export | Blender runs on arm64; add-on is Python [OBS] | [UNV] | new (2026) | no |
| **fnky/studiomdl** | cross-platform *compiler* (SMD→MDL) | n/a | [UNV] | old | no |
| **HL SDK `studio.h` + `StudioModel.cpp`** (ValveSoftware/halflife) | reference loader/renderer | C++ source, portable | HL1 SDK licence: free use, distribute modified Valve games free and in source/object form (https://raw.githubusercontent.com/ValveSoftware/halflife/master/LICENSE) [OBS] | frozen | no, but a ~500 line port to Java is straightforward [INF] |
| **ffmpeg** | wav → ogg (libvorbis) | `brew install ffmpeg`, native arm64 [INF] | LGPL/GPL by build [INF] | very active | no |
| **oggenc** (vorbis-tools) | wav → ogg | `brew install vorbis-tools` [INF] | BSD-style/LGPL [INF] | slow | no |

I found no maintained Java library for GoldSrc MDL (searches returned a Rust-free set of C, C++, C#, TS and VB projects only; a TypeScript/WebGL viewer appears under the `goldsrc` topic). Absence of a Java library is a search result, not proof. [UNV]

### Recommended pipeline (one concrete choice)
**A Java-native, runtime importer inside the mod.** The user points the mod at `~/csmc-assets/cs16` (config path). On first launch the mod reads the loose files and writes a *local, git-ignored* generated resource pack and data cache. Nothing is shipped.

1. **MDL v10 parser in Java** (~600 lines, written from `studio.h`, which is public under the HL1 SDK licence): read header, bones, bodyparts, models, meshes (decode tri strips/fans into triangles), embedded 8-bit textures with palette, sequences with decoded animation values (bone position/rotation per frame at the sequence fps), events, attachments. This is the only step with no off-the-shelf Java solution.
2. **Mesh → Minecraft**: Minecraft Java has no arbitrary-mesh item model. Render the weapon with a custom `BakedModel` or entity renderer submitting the parsed triangles with the GoldSrc texture uploaded as a `NativeImage` / dynamic texture. Do the skeletal animation on the CPU per frame (bone matrices from the decoded sequences). Writing OBJ/glTF and loading it as a vanilla item model loses animation, so skip it. Exact Fabric render API for 26.3 is [UNV].
3. **Textures**: palette index → RGBA at load. In GoldSrc, palette index 255 is transparent for masked textures (`STUDIO_NF_MASKED` flag [INF]).
4. **Sounds**: the wavs are plain PCM. Minecraft's sound system needs Ogg Vorbis. Options: (a) a one-off `ffmpeg -i in.wav -c:a libvorbis out.ogg` at import time, via a user-installed ffmpeg (simplest; the one external dependency); (b) skip OGG and play PCM through the LWJGL OpenAL that Minecraft already bundles [INF], which avoids encoding and the dependency. Recommend (b) if the sound-event integration allows it, otherwise (a). Choice is open.
5. **Gameplay data**: hand-port the constants from section 2 into `data/csmc/weapons/*.json` (the constants themselves are facts and carry no Valve art, but see the ReGameDLL MIT licence, in section 4). Not generated at runtime.

Rationale: no tool in the table runs natively on macOS arm64 and is maintained *and* Java-native; the format is small and documented by a public header; keeping decode logic in the mod means no committed or redistributed derivative assets, which is the legal constraint. Ranked alternative if writing a parser is rejected: decompile with Crowbar on a Windows machine, then import SMD (still needs a Java SMD parser, and decompilation produces derivative files you would have to keep local).

Animation caveat: decoded sequence data ignores the engine's runtime features (blending, bone controllers, events firing the muzzle flash). v_ models need only a few sequences (idle, shoot, reload, draw), so skip blending. [INF]

---

## 4. Legal and practical notes (not legal advice)

- **Steam Subscriber Agreement**: grants "a non-exclusive license and right, to use the Content and Services for your personal, non-commercial use". It also forbids, without Valve's written consent, copying, reproducing, publishing, distributing, translating, reverse engineering, modifying, decompiling or creating derivative works of the Content. https://store.steampowered.com/subscriber_agreement/ [OBS, sections 2 and the restriction paragraph]. Decompiling models and converting them to a new format is a grey area even locally. Keep outputs local, never distribute them.
- **Fan content clause**: SSA §D lets users "incorporate content from Valve games into your Fan Art" and distribute it, "solely on a non-commercial basis" [OBS]. It defines Fan Art as art, fiction, and audio-visual works. Whether a mod counts is not stated [UNV]. Don't rely on it to ship assets.
- **Valve mod guidance**: mods should be non-commercial, based on the official SDK, and clearly not Valve-endorsed; "TF2 mods can only redistribute their own game files, and load TF2 content from a local install" (a TF2-specific statement). https://partner.steamgames.com/doc/sdk/uploading/distributing_source_engine [OBS]. That is the same load-from-local-install model this project uses, though it is not a CS 1.6 or Minecraft-mod ruling.
- **HL1 SDK licence** (covers `studio.h`, GoldSrc game code): free use to develop a modified Valve game on the Half-Life 1 engine; distribution of the SDK or modifications only for free, and the licence file must accompany any distribution. https://raw.githubusercontent.com/ValveSoftware/halflife/master/LICENSE [OBS]. A Minecraft mod is not a GoldSrc-engine mod, so this licence may not apply. [UNV] To be safe, write the MDL parser from the format layout and avoid copying SDK code verbatim.
- **ReGameDLL_CS** is MIT [OBS] and reconstructs Valve's proprietary `mp.dll`. Using numbers (damage, spread coefficients) is using game facts; copying code verbatim is licensed by MIT but derives from reverse engineering. Re-implement in Java rather than transliterating line by line. Not legal advice, and the provenance risk is [UNV].
- **Practical rules**:
  1. Assets stay in the user's own install directory. The mod reads them from a configured path at runtime and caches converted output in an untracked cache folder. No `.mdl`, `.wav`, `.wad`, textures or derived meshes in the repo. Add them to `.gitignore`.
  2. The JSON weapon data contains only numbers and ids (no art), written by hand from the source constants.
  3. The mod must not ship names or art that imply Valve endorsement. Use a distinct mod name.
  4. Anyone running the mod needs their own CS 1.6 install. Multiplayer: every LAN player needs their own copy. The server needs the data too (for gameplay JSON) but not the art, if the data JSON ships in the jar.
  5. Do not use the app 90 anonymous HLDS download as a way around ownership. Use the owned account.

---

## 5. LAN multiplayer: netcode and lag compensation

What the source shows [OBS]:
- GoldSrc computes the shot on both client and server, synced by a shared random seed: `FireBullets3(..., shared_rand = m_pPlayer->random_seed)` uses `UTIL_SharedRandomFloat(shared_rand + 0..3)`. Both sides compute the same spread offsets so the client sees the tracer and decals in the same place that the server hits. Weapon fire is predicted client-side (`CLIENT_WEAPONS`, `PLAYBACK_EVENT_FULL` with `FEV_NOTHOST`); the event args include the spread (`vecDir.x/y`) and `punchangle*100`.
- Recoil is **view state**: `punchangle` is applied to `v_angle` when computing the aim vector (`UTIL_MakeVectors(v_angle + punchangle)`) and decays in `PM_DropPunchAngle`, in shared player-movement code that both sides run each usercmd. So recoil must be deterministic per usercmd.
- `m_iShotsFired`, `m_flAccuracy`, `m_flLastFire` are weapon state that both client and server must track identically, or spread diverges. Accuracy for pistols uses `gpGlobals->time` (wall-clock deltas), so it depends on the usercmd timing.

Implications for the Fabric mod:
- **Server-authoritative design**: the client sends fire intent with its aim angles and a sequence number or seed; the server recomputes spread from its own authoritative `shotsFired`/`accuracy`/stance state, and does the trace and penetration. The client may predict recoil visuals and tracers.
- **Seed**: send/derive a per-shot seed (for example from the usercmd or tick) so the client's predicted tracer matches the server's spread. Alternatively, let the server pick the spread and echo it back; the client then has no prediction of hit location. Both are viable; the choice is a design decision.
- **Lag compensation**: not present in the cited source files. GoldSrc does it in the engine (`sv_unlag`, interpolation settings), outside `mp.dll`. [INF] Valve's Source (not GoldSrc) version is in `player_lagcompensation.cpp` (`sv_unlag`, `sv_maxunlag 1.0`, https://github.com/ValveSoftware/source-sdk-2013/blob/master/src/game/server/player_lagcompensation.cpp, [OBS] as a search hit). Valve's networking page lists lag compensation and input prediction sections but its GoldSrc content was unreadable (wiki blocked). On a LAN, latency is a few ms, so lag compensation may be skippable; if needed, keep a short ring buffer of player AABBs per tick on the server and rewind by client ping + interp when tracing. [INF]
- **Minecraft specifics** [INF]: 20 TPS server tick (50 ms) is coarser than GoldSrc's per-frame usercmds. Automatic weapons at 0.066 s (P90) to 0.0955 s (AK) cycle faster than one tick for the high-RPM guns, so the server must process multiple shots per tick (fire-time accumulator) rather than one per tick, or cap effective rate.
- **Penetration and block breaking** run entirely server-side, since block state is authoritative. GoldSrc's trace semantics (`SOLID_BSP` vs entities) map to blocks vs entities.
- Reload time and the `Deploy()` timers are server timers (`m_flNextPrimaryAttack`, `GetNextAttackDelay`). Animations on the client should follow server state, not drive it.

---

## Open uncertainties
1. Exact depot IDs and whether `+app_update 10` with a forced Windows platform downloads all needed depots on macOS arm64 (SteamCMD under Rosetta not tested here; SteamDB blocked). Whether `app 90 + mod cstrike` (anonymous) includes models and sounds is unknown.
2. Whether `valve/` base content (app 70) is required for weapon assets.
3. Hit-group multiplier values for chest and arms were partly cut off in the fetch (head ×4, stomach ×1.25, legs ×0.75 confirmed; chest ×1 confirmed; arms not read). USP unsilenced duck/stand bases, buckshot cone vectors, and the remaining per-weapon spread branches/`KickBack` tuples for the other 22 guns were not fully transcribed; they exist in the cited files.
4. Elite's argument order in `FireBullets3` and its two cycle offsets (−0.078 / −0.125 per mode) need a direct read.
5. Original (`#else`) vs `REGAMEDLL_FIXES` behaviour: the user must choose which to replicate.
6. `sound/materials.txt` format and the complete char-to-material mapping; the texture-to-Minecraft-block table is a design task.
7. Reliability of the shotgun pellet model (`FireBuckshots`) and `GetNextAttackDelay` semantics were not read.
8. GoldSrc MDL layout details beyond `studio.h` headers (strip/fan decoding, animation RLE, external sequence groups for any weapon model that uses them) are [INF]; the Valve wiki MDL page was inaccessible.
9. Licences for Crowbar, studiodec, Toodles2You tools and the Blender toolchain were not verified. There is no confirmed Java GoldSrc MDL library.
10. Legal: whether a Minecraft mod counts as "Fan Art" under SSA §D, whether runtime decode of user-owned files is a "derivative work" under the SSA restriction paragraph, and whether the HL1 SDK licence applies to a non-GoldSrc project, are unresolved and not legal advice.
11. Minecraft 26.3 Fabric rendering API for custom meshes, and OpenAL-vs-OGG sound integration, were not researched (out of scope).
12. Lag compensation internals in GoldSrc (engine-side) were not read; only inferred.
