# Near-term backlog

Requested features to plan after current work; not started or scheduled. No implementation is authorized by this list alone.

## Glove skins (done)
- [x] Add selectable glove finishes to the existing CS arms/gloves rendering, worn from a glove slot in the survival inventory next to the offhand (shield) slot.

## CS:GO movement and surfing
- [ ] Add CS:GO-style movement, including bunny hopping and surfing, suitable for LAN multiplayer.
- [ ] Investigate surf blocks/items or another collision/geometry approach that supports surfing in Minecraft.
- [ ] Investigate importing or adapting decompiled surf maps from user-provided, permitted files; decide whether direct map conversion or a comparable Minecraft-native method works better.

## Weapon icon and ammo HUD (done)
- [x] Replace the temporary ammo action-bar readout with a compact, persistent bottom-right HUD while holding a gun, inspired only by the reference screenshot's ammo/icon area.
- [x] Show a white silhouette of the held weapon, a thin vertical divider, a large magazine-round count, and a smaller reserve-ammo count beside it; keep the background minimal and the typography readable.
- [x] Use actual server-authoritative magazine and total matching inventory ammo values, updating on shots and completed reloads. Keep magazine capacity distinct from reserve ammo; do not copy the screenshot's example numbers or show duplicate ammo readouts.
- [x] Hide it when no gun is held and respect Minecraft GUI scaling without overlapping the hotbar. Scope is the weapon icon/ammunition display only, not the screenshot's other visuals or assets.

## Stronger bullet-resistant armor
- [ ] Add stronger armor that meaningfully protects against gunfire.
- [ ] Give it a more realistic CS-style appearance rather than only vanilla armor visuals.
- [ ] Determine how protection, penetration, durability, and existing enchantments should interact before implementation.

## Hidden and unused CS weapons/items
- [ ] Inventory hidden, unused, legacy, and special-mode CS weapons/items in the available game files, including shields and syringes/healthshots; investigate whether rocket-launcher-style weapons exist.
- [ ] Distinguish functional items from leftover assets, incomplete prototypes, and items absent from the available CS version. Do not assume the requested examples exist.
- [ ] Add all discovered usable items, with their relevant first-person hand/viewmodels, arms/gloves, animations, sounds, and gameplay effects where available; document missing assets or behavior.

## Ammunition categories
- [ ] Add dedicated sniper ammunition and shotgun shells.
- [ ] Make pistols and SMGs share one ammunition type; retain rifle ammunition for rifles and machine guns.
- [ ] Update weapon assignments, reload consumption, reserve HUD, crafting, and item labels consistently.

## Weapon damage and role balancing
- [ ] Keep guns highly damaging and stronger than vanilla weapons, while giving each gun a useful role rather than making one gun the best choice everywhere.
- [ ] Balance damage alongside range, spread, recoil, fire rate, magazine capacity, reload time, penetration, movement, and ammunition cost to establish meaningful tradeoffs.
- [ ] Evaluate against both vanilla mobs and armored LAN players, coordinating with the stronger-armor backlog item; do not commit to exact values before playtesting.

## Silencer attach and detach
- [ ] Let the M4A1-S and USP-S remove and fit their silencers, using CS2's attach/detach viewmodel animations, with the matching sound and damage/accuracy behavior.

## Other players see CS animations (final item)
- [ ] Show other players' weapons and knives with CS-style third-person animation instead of the current simple swing/world model.
- [ ] Revisit the revolver prime clip and any remaining unwired viewmodel clips at the same time.
