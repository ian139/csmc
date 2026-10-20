package dev.csmc.data;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.util.Set;

/** Self-authored, deliberately approximate class defaults when no local CS2 export exists. */
final class WeaponPlaceholders {
    private static final Set<String> PISTOLS = Set.of(
            "glock", "hkp2000", "usp_silencer", "p250", "fiveseven", "tec9", "cz75a", "deagle", "elite", "revolver");
    private static final Set<String> SMGS = Set.of("mac10", "mp9", "mp7", "mp5sd", "ump45", "p90", "bizon");
    private static final Set<String> SNIPERS = Set.of("ssg08", "awp", "m14", "scar20", "g3sg1");
    private static final Set<String> SHOTGUNS = Set.of("nova", "xm1014", "mag7", "sawedoff");
    private static final Set<String> MACHINE_GUNS = Set.of("m249", "negev");

    private WeaponPlaceholders() {}

    static JsonObject create(String id) {
        boolean pistol = PISTOLS.contains(id);
        boolean smg = SMGS.contains(id);
        boolean sniper = SNIPERS.contains(id);
        boolean shotgun = SHOTGUNS.contains(id);
        boolean machineGun = MACHINE_GUNS.contains(id);
        boolean autoSniper = id.equals("scar20") || id.equals("g3sg1");
        boolean boltSniper = id.equals("awp") || id.equals("ssg08");
        boolean taser = id.equals("taser");
        boolean automatic = (!pistol && !sniper && !shotgun && !taser)
                || id.equals("cz75a") || id.equals("xm1014") || autoSniper;
        int clip = taser ? 1 : machineGun ? 100 : shotgun ? 7 : autoSniper ? 20 : sniper ? 10 : pistol ? 16 : 30;
        double cycle = taser || pistol ? 0.15 : autoSniper ? 0.25 : sniper ? 1.2
                : id.equals("xm1014") ? 0.35 : shotgun ? 0.9 : smg || machineGun ? 0.08 : 0.1;
        JsonObject json = new JsonObject();
        json.addProperty("id", "csmc:" + id);
        json.addProperty("display_name", id.replace('_', ' '));
        json.addProperty("damage", taser ? 300 : sniper ? 90 : shotgun ? 20 : pistol ? 28 : smg ? 24 : 32);
        json.addProperty("magazine_size", clip);
        json.addProperty("cycle_time_s", cycle);
        json.addProperty("reserve_ammo", taser ? 0 : clip * 3);
        json.addProperty("reload_time_s", taser ? 0 : shotgun ? 4.0 : machineGun ? 5.5 : 2.5);
        json.addProperty("deploy_time_s", 1.0);
        json.addProperty("range", taser ? 128 : shotgun ? 2400 : pistol || smg ? 4000 : 8000);
        json.addProperty("range_modifier", shotgun ? 0.75 : pistol || smg ? 0.9 : 0.98);
        json.addProperty("penetration_power", taser ? 0 : sniper ? 2.5 : pistol || smg || shotgun ? 1 : 2);
        json.addProperty("armor_ratio", 1.2);
        json.addProperty("headshot_multiplier", 4.0);
        json.addProperty("pellets", shotgun ? 8 : 1);
        json.addProperty("max_speed", sniper ? 200 : 230);
        json.addProperty("spread_base", shotgun ? 0.04 : boltSniper ? 0.0003 : 0.002);
        json.addProperty("automatic", automatic);
        json.addProperty("ammo_type", AmmoType.forPlaceholder(id).key());
        JsonObject inaccuracy = new JsonObject();
        inaccuracy.addProperty("stand", boltSniper ? 0.08 : sniper ? 0.06 : 0.008);
        inaccuracy.addProperty("crouch", boltSniper ? 0.06 : sniper ? 0.04 : 0.005);
        inaccuracy.addProperty("move", smg ? 0.03 : 0.12);
        inaccuracy.addProperty("jump", 0.15);
        inaccuracy.addProperty("land", 0.02);
        inaccuracy.addProperty("ladder", 0.15);
        inaccuracy.addProperty("fire", pistol ? 0.04 : 0.008);
        json.add("inaccuracy", inaccuracy);
        if (boltSniper) {
            JsonObject zoom = new JsonObject();
            JsonArray levels = new JsonArray();
            levels.add(40.0);
            levels.add(id.equals("awp") ? 10.0 : 15.0);
            zoom.add("levels", levels);
            zoom.addProperty("time_s", 0.05);
            JsonArray times = new JsonArray();
            for (int level = 0; level <= 2; level++) {
                times.add(0.05);
            }
            zoom.add("times_s", times);
            zoom.addProperty("unzoom_after_shot", true);
            json.add("zoom", zoom);
            JsonObject scoped = new JsonObject();
            scoped.addProperty("spread_base", 0.0003);
            scoped.addProperty("max_speed", id.equals("awp") ? 100.0 : 200.0);
            JsonObject scopedInaccuracy = inaccuracy.deepCopy();
            scopedInaccuracy.addProperty("stand", 0.002);
            scopedInaccuracy.addProperty("crouch", 0.0015);
            scopedInaccuracy.addProperty("land", 0.0001);
            scoped.add("inaccuracy", scopedInaccuracy);
            json.add("scoped", scoped);
        }
        JsonObject recovery = new JsonObject();
        recovery.addProperty("stand", 0.35);
        recovery.addProperty("crouch", 0.3);
        recovery.addProperty("stand_final", 0.5);
        recovery.addProperty("crouch_final", 0.4);
        recovery.addProperty("start_bullet", 3);
        recovery.addProperty("end_bullet", 10);
        json.add("recovery", recovery);
        JsonObject recoil = new JsonObject();
        recoil.addProperty("angle", 0);
        recoil.addProperty("angle_variance", 45);
        recoil.addProperty("magnitude", taser ? 0 : sniper || shotgun ? 60 : 25);
        recoil.addProperty("magnitude_variance", 3);
        recoil.addProperty("seed", id.hashCode());
        json.add("recoil", recoil);
        return json;
    }
}
