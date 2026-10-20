package dev.csmc.data;

import com.google.gson.Gson;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.mojang.logging.LogUtils;
import dev.csmc.CsmcMod;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import net.fabricmc.fabric.api.resource.IdentifiableResourceReloadListener;
import net.fabricmc.fabric.api.resource.ResourceManagerHelper;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.server.packs.PackType;
import net.minecraft.server.packs.resources.ResourceManager;
import net.minecraft.server.packs.resources.SimpleJsonResourceReloadListener;
import net.minecraft.server.packs.resources.SimplePreparableReloadListener;
import net.minecraft.util.profiling.ProfilerFiller;
import org.slf4j.Logger;

/**
 * Server-side weapon definitions. Layers, lowest first: generated class placeholders, datapack
 * {@code data/<namespace>/weapons/**.json}, the user's local {@code ~/.csmc/cache/data/weapons.vdata}
 * ({@link Cs2WeaponImporter}), then authored balance overrides from {@code data/<namespace>/weapon_balance/}
 * ({@link WeaponBalance}). Rebuilt on startup and every datapack reload ({@code /reload}).
 *
 * <p>Bundled definitions are self-authored approximations. Invalid datapack definitions retain the
 * previous snapshot. An absent or unreadable local export keeps the datapack definitions; malformed
 * imported weapons are logged and individually retain their datapack fallback when available. Malformed
 * balance overrides are logged and ignored individually; they never reject the reload.
 */
public final class WeaponRegistry {
    private static final Logger LOGGER = LogUtils.getLogger();
    private static final Gson GSON = new Gson();

    public static final String DIRECTORY = "weapons";
    public static final ResourceLocation LISTENER_ID = CsmcMod.id("weapons");

    private static volatile Map<ResourceLocation, WeaponData> weapons = Map.of();
    private static volatile List<String> lastErrors = List.of();
    private static volatile List<String> lastBalanceErrors = List.of();
    private static volatile Set<ResourceLocation> balanced = Set.of();
    private static boolean registered;

    private WeaponRegistry() {}

    /** Weapon definition for an id, or null if unknown. */
    public static WeaponData get(ResourceLocation id) {
        return weapons.get(id);
    }

    /** Immutable snapshot of all loaded weapons. */
    public static Map<ResourceLocation, WeaponData> all() {
        return weapons;
    }

    /** Errors from the most recent reload; empty when it succeeded. */
    public static List<String> lastErrors() {
        return lastErrors;
    }

    /** Rejected balance override files from the most recent installed reload; empty when all applied. */
    public static List<String> lastBalanceErrors() {
        return lastBalanceErrors;
    }

    /** Weapons whose balance override was applied by the most recent installed reload. */
    public static java.util.Set<ResourceLocation> balanced() {
        return balanced;
    }

    /** Registers the weapon and {@link MaterialTable} SERVER_DATA reload listeners. Idempotent. */
    public static synchronized void register() {
        if (registered) {
            return;
        }
        registered = true;
        ResourceManagerHelper.get(PackType.SERVER_DATA).registerReloadListener(new Listener());
        MaterialTable.register();
    }

    /**
     * Builds and installs every layer atomically.
     *
     * @return true if the registry was replaced; false if any datapack definition failed (previous registry kept)
     */
    static boolean apply(Map<ResourceLocation, JsonElement> files, Map<ResourceLocation, JsonElement> balanceFiles) {
        Build build = build(files, balanceFiles, CachePaths.root().resolve("data/weapons.vdata"));
        if (build.weapons() == null) {
            lastErrors = build.errors();
            for (String error : build.errors()) {
                LOGGER.error("[csmc] Invalid weapon definition {}", error);
            }
            LOGGER.error("[csmc] Rejected weapon reload ({} invalid files); keeping previous {} weapons{}",
                    build.errors().size(), weapons.size(),
                    weapons.isEmpty() ? " — WEAPON REGISTRY IS EMPTY, guns will not fire" : "");
            return false;
        }
        weapons = build.weapons();
        lastErrors = List.of();
        lastBalanceErrors = build.balanceErrors();
        balanced = build.balanced();
        if (weapons.isEmpty()) {
            LOGGER.error("[csmc] No weapon definitions found under data/*/{}/ — weapon registry is empty", DIRECTORY);
        } else {
            LOGGER.info("[csmc] Loaded {} weapons ({} balance overrides): {}", weapons.size(), balanced.size(),
                    weapons.keySet());
        }
        return true;
    }

    /**
     * One layer build. {@code weapons} is null, with one message per file in {@code errors}, when a datapack
     * weapon definition is invalid. {@code balanced} lists applied overrides; each ignored override has one
     * {@code "<id>: <reason>"} message in {@code balanceErrors}.
     */
    public record Build(@org.jetbrains.annotations.Nullable Map<ResourceLocation, WeaponData> weapons,
            Set<ResourceLocation> balanced, List<String> errors, List<String> balanceErrors) {}

    /**
     * Builds every layer without touching the installed registry.
     *
     * @param vdata the local CS2 export to import; a missing file skips the import layer
     */
    public static Build build(
            Map<ResourceLocation, JsonElement> files, Map<ResourceLocation, JsonElement> balanceFiles, Path vdata) {
        Map<ResourceLocation, JsonElement> definitions = new LinkedHashMap<>();
        for (String id : CsmcMod.FIREARM_IDS) {
            definitions.put(CsmcMod.id(id), WeaponPlaceholders.create(id));
        }
        definitions.putAll(files);
        Map<ResourceLocation, WeaponData> parsed = new LinkedHashMap<>();
        Map<ResourceLocation, JsonObject> sources = new LinkedHashMap<>();
        List<String> errors = new ArrayList<>();
        for (Map.Entry<ResourceLocation, JsonElement> file : definitions.entrySet()) {
            try {
                parsed.put(file.getKey(), WeaponData.fromJson(file.getKey(), file.getValue()));
                sources.put(file.getKey(), file.getValue().getAsJsonObject());
            } catch (RuntimeException e) {
                errors.add(file.getKey() + ": " + e.getMessage());
            }
        }
        if (!errors.isEmpty()) {
            return new Build(null, Set.of(), List.copyOf(errors), List.of());
        }
        // Only real datapack files count as authored; generated placeholders are the importer's own base.
        importCachedWeapons(files, vdata, parsed, sources);
        List<String> balanceErrors = new ArrayList<>();
        Set<ResourceLocation> balanced = applyBalance(balanceFiles, parsed, sources, balanceErrors);
        return new Build(Map.copyOf(parsed), Set.copyOf(balanced), List.of(), List.copyOf(balanceErrors));
    }

    /** The last layer: exported vdata never overrides authored balance. Returns the applied ids. */
    private static Set<ResourceLocation> applyBalance(Map<ResourceLocation, JsonElement> balanceFiles,
            Map<ResourceLocation, WeaponData> parsed, Map<ResourceLocation, JsonObject> sources, List<String> errors) {
        Set<ResourceLocation> applied = new LinkedHashSet<>();
        for (Map.Entry<ResourceLocation, JsonObject> entry : WeaponBalance.parse(balanceFiles, errors).entrySet()) {
            ResourceLocation id = entry.getKey();
            JsonObject source = sources.get(id);
            if (source == null) {
                errors.add(id + ": no weapon definition with this id");
                continue;
            }
            try {
                parsed.put(id, WeaponData.fromJson(id, WeaponBalance.apply(source, entry.getValue())));
                applied.add(id);
            } catch (RuntimeException e) {
                errors.add(id + ": " + e.getMessage());
            }
        }
        for (String error : errors) {
            LOGGER.warn("[csmc] Ignoring weapon balance override {}", error);
        }
        return applied;
    }

    private static void importCachedWeapons(Map<ResourceLocation, JsonElement> files, Path file,
            Map<ResourceLocation, WeaponData> parsed, Map<ResourceLocation, JsonObject> sources) {
        if (!Files.isRegularFile(file)) {
            LOGGER.info("[csmc] No local CS2 weapons export at {}; using self-authored datapack defaults", file);
            return;
        }
        Map<String, JsonObject> authored = new LinkedHashMap<>();
        files.forEach((id, json) -> {
            if (id.getNamespace().equals("csmc") && json.isJsonObject()) {
                authored.put(id.getPath(), json.getAsJsonObject());
            }
        });
        List<String> imported = new ArrayList<>();
        try {
            for (Map.Entry<String, JsonObject> entry : Cs2WeaponImporter.load(file, authored).entrySet()) {
                try {
                    ResourceLocation id = CsmcMod.id(entry.getKey());
                    parsed.put(id, WeaponData.fromJson(id, entry.getValue()));
                    sources.put(id, entry.getValue());
                    imported.add(entry.getKey());
                } catch (RuntimeException e) {
                    LOGGER.warn("[csmc] Invalid imported weapon {}: {}; keeping datapack fallback if present",
                            entry.getKey(), e.getMessage());
                }
            }
            LOGGER.info("[csmc] Imported {} CS2 weapons from {}: {}", imported.size(), file, imported);
        } catch (java.io.IOException | RuntimeException e) {
            LOGGER.warn("[csmc] Cannot import local CS2 weapons from {}; using datapack defaults: {}",
                    file, e.getMessage());
        }
    }

    private record Prepared(Map<ResourceLocation, JsonElement> weapons, Map<ResourceLocation, JsonElement> balance) {}

    private static final class Listener extends SimplePreparableReloadListener<Prepared>
            implements IdentifiableResourceReloadListener {
        @Override
        public ResourceLocation getFabricId() {
            return LISTENER_ID;
        }

        @Override
        protected Prepared prepare(ResourceManager manager, ProfilerFiller profiler) {
            Map<ResourceLocation, JsonElement> weapons = new HashMap<>();
            Map<ResourceLocation, JsonElement> balance = new HashMap<>();
            SimpleJsonResourceReloadListener.scanDirectory(manager, DIRECTORY, GSON, weapons);
            SimpleJsonResourceReloadListener.scanDirectory(manager, WeaponBalance.DIRECTORY, GSON, balance);
            return new Prepared(weapons, balance);
        }

        @Override
        protected void apply(Prepared prepared, ResourceManager manager, ProfilerFiller profiler) {
            WeaponRegistry.apply(prepared.weapons(), prepared.balance());
        }
    }
}
