package dev.csmc.data;

import com.google.gson.Gson;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.mojang.logging.LogUtils;
import dev.csmc.CsmcMod;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import net.fabricmc.fabric.api.resource.IdentifiableResourceReloadListener;
import net.fabricmc.fabric.api.resource.ResourceManagerHelper;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.server.packs.PackType;
import net.minecraft.server.packs.resources.ResourceManager;
import net.minecraft.server.packs.resources.SimpleJsonResourceReloadListener;
import net.minecraft.util.profiling.ProfilerFiller;
import org.slf4j.Logger;

/**
 * Server-side weapon definitions from {@code data/<namespace>/weapons/**.json}, overlaid with
 * the user's local {@code ~/.csmc/cache/data/weapons.vdata} on startup and every datapack reload.
 *
 * <p>Bundled definitions are self-authored approximations. Invalid datapack definitions retain the
 * previous snapshot. An absent or unreadable local export keeps the datapack definitions; malformed
 * imported weapons are logged and individually retain their datapack fallback when available.
 */
public final class WeaponRegistry {
    private static final Logger LOGGER = LogUtils.getLogger();
    private static final Gson GSON = new Gson();

    public static final String DIRECTORY = "weapons";
    public static final ResourceLocation LISTENER_ID = CsmcMod.id("weapons");

    private static volatile Map<ResourceLocation, WeaponData> weapons = Map.of();
    private static volatile List<String> lastErrors = List.of();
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
     * Validates every entry and installs them atomically.
     *
     * @return true if the registry was replaced; false if any entry failed (previous registry kept)
     */
    static boolean apply(Map<ResourceLocation, JsonElement> files) {
        Map<ResourceLocation, JsonElement> definitions = new LinkedHashMap<>();
        for (String id : CsmcMod.FIREARM_IDS) {
            definitions.put(CsmcMod.id(id), WeaponPlaceholders.create(id));
        }
        definitions.putAll(files);
        Map<ResourceLocation, WeaponData> parsed = new LinkedHashMap<>();
        List<String> errors = new ArrayList<>();
        for (Map.Entry<ResourceLocation, JsonElement> file : definitions.entrySet()) {
            try {
                parsed.put(file.getKey(), WeaponData.fromJson(file.getKey(), file.getValue()));
            } catch (RuntimeException e) {
                errors.add(file.getKey() + ": " + e.getMessage());
            }
        }
        if (!errors.isEmpty()) {
            lastErrors = List.copyOf(errors);
            for (String error : errors) {
                LOGGER.error("[csmc] Invalid weapon definition {}", error);
            }
            LOGGER.error("[csmc] Rejected weapon reload ({} invalid of {} files); keeping previous {} weapons{}",
                    errors.size(), definitions.size(), weapons.size(),
                    weapons.isEmpty() ? " — WEAPON REGISTRY IS EMPTY, guns will not fire" : "");
            return false;
        }
        // Only real datapack files count as authored; generated placeholders are the importer's own base.
        importCachedWeapons(files, parsed);
        weapons = Map.copyOf(parsed);
        lastErrors = List.of();
        if (parsed.isEmpty()) {
            LOGGER.error("[csmc] No weapon definitions found under data/*/{}/ — weapon registry is empty", DIRECTORY);
        } else {
            LOGGER.info("[csmc] Loaded {} weapons: {}", parsed.size(), parsed.keySet());
        }
        return true;
    }

    private static void importCachedWeapons(
            Map<ResourceLocation, JsonElement> files, Map<ResourceLocation, WeaponData> parsed) {
        Path file = CachePaths.root().resolve("data/weapons.vdata");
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

    private static final class Listener extends SimpleJsonResourceReloadListener implements IdentifiableResourceReloadListener {
        Listener() {
            super(GSON, DIRECTORY);
        }

        @Override
        public ResourceLocation getFabricId() {
            return LISTENER_ID;
        }

        @Override
        protected void apply(Map<ResourceLocation, JsonElement> files, ResourceManager manager, ProfilerFiller profiler) {
            WeaponRegistry.apply(files);
        }
    }
}
