package dev.csmc.data;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonPrimitive;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import net.minecraft.resources.ResourceLocation;

/**
 * Authored per-weapon balance overrides from {@code data/<namespace>/weapon_balance/<path>.json}, applied as the
 * LAST layer, after placeholders, datapack weapon definitions and the local CS2 export
 * ({@link Cs2WeaponImporter}). Exported vdata therefore never overrides authored balance.
 *
 * <p>A file targets the weapon with the same id ({@code data/csmc/weapon_balance/ssg08.json} → {@code csmc:ssg08})
 * and may only contain the members in {@link #NUMBERS} plus the objects {@code inaccuracy} ({@link #INACCURACY}),
 * {@code recoil} ({@link #RECOIL}) and {@code scoped} ({@link #SCOPED}); every value must be a JSON number.
 * Keys starting with {@code _} are comments. A file with any other member, a non-numeric value, or no
 * matching weapon is logged and ignored as a whole; an override whose result fails {@link WeaponData}
 * validation is likewise ignored and the weapon keeps its pre-override definition.
 */
public final class WeaponBalance {
    public static final String DIRECTORY = "weapon_balance";

    /** Numeric top-level members, named as in the weapon JSON contract. */
    public static final Set<String> NUMBERS = Set.of(
            "damage", "headshot_multiplier", "armor_ratio", "armor_bonus", "range", "range_modifier",
            "penetration_power", "penetration_count", "penetration_distance", "cycle_time_s", "spread_base",
            "magazine_size", "reload_time_s", "max_speed");
    public static final Set<String> INACCURACY = Set.of("stand", "crouch", "move", "jump", "land", "ladder", "fire");
    public static final Set<String> RECOIL = Set.of("angle", "angle_variance", "magnitude", "magnitude_variance");
    public static final Set<String> SCOPED = Set.of("spread_base", "max_speed", "cycle_time_s", "inaccuracy");
    private static final Set<String> INTEGERS = Set.of("penetration_count", "magazine_size");

    private WeaponBalance() {}

    /**
     * Validates override files. Valid ones are returned keyed by weapon id with comment keys removed; each
     * rejected file adds one message to {@code errors}.
     */
    public static Map<ResourceLocation, JsonObject> parse(Map<ResourceLocation, JsonElement> files, List<String> errors) {
        Map<ResourceLocation, JsonObject> valid = new LinkedHashMap<>();
        for (Map.Entry<ResourceLocation, JsonElement> file : files.entrySet()) {
            List<String> problems = new ArrayList<>();
            JsonObject override = file.getValue() != null && file.getValue().isJsonObject()
                    ? validate(file.getValue().getAsJsonObject(), "", problems)
                    : null;
            if (override == null) {
                problems.add("must be a JSON object");
            }
            if (problems.isEmpty() && override.size() == 0) {
                problems.add("contains no balance fields");
            }
            if (problems.isEmpty()) {
                valid.put(file.getKey(), override);
            } else {
                errors.add(file.getKey() + ": " + String.join("; ", problems));
            }
        }
        return valid;
    }

    /** Overlays a validated override onto a complete weapon definition (nested objects merge member-wise). */
    public static JsonObject apply(JsonObject definition, JsonObject override) {
        return Cs2WeaponImporter.overlay(definition, override);
    }

    private static JsonObject validate(JsonObject json, String path, List<String> problems) {
        JsonObject result = new JsonObject();
        for (Map.Entry<String, JsonElement> entry : json.entrySet()) {
            String key = entry.getKey();
            if (key.startsWith("_")) {
                continue;
            }
            String name = path + key;
            JsonElement value = entry.getValue();
            Set<String> nested = switch (path) {
                case "" -> key.equals("inaccuracy") ? INACCURACY : key.equals("recoil") ? RECOIL
                        : key.equals("scoped") ? SCOPED : null;
                case "scoped." -> key.equals("inaccuracy") ? INACCURACY : null;
                default -> null;
            };
            Set<String> allowed = switch (path) {
                case "" -> NUMBERS;
                case "inaccuracy.", "scoped.inaccuracy." -> INACCURACY;
                case "recoil." -> RECOIL;
                case "scoped." -> SCOPED;
                default -> Set.of();
            };
            if (nested != null) {
                if (!value.isJsonObject()) {
                    problems.add(name + " must be an object");
                } else {
                    result.add(key, validate(value.getAsJsonObject(), name + ".", problems));
                }
            } else if (!allowed.contains(key)) {
                problems.add("field '" + name + "' is not a balance field");
            } else if (!(value instanceof JsonPrimitive primitive) || !primitive.isNumber()
                    || !Double.isFinite(primitive.getAsDouble())) {
                problems.add(name + " must be a finite number");
            } else if (INTEGERS.contains(key) && primitive.getAsDouble() != Math.rint(primitive.getAsDouble())) {
                problems.add(name + " must be an integer");
            } else {
                result.add(key, value.deepCopy());
            }
        }
        return result;
    }
}
