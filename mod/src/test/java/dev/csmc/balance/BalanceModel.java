package dev.csmc.balance;

import dev.csmc.ballistics.ArmorModel;
import dev.csmc.ballistics.Ballistics;
import dev.csmc.data.WeaponData;
import dev.csmc.data.WeaponRole;

/**
 * Pure expected time-to-kill model for the balance harness (docs/balance.md, "Model").
 *
 * <p>Per hit it reproduces the server pipeline: range falloff {@code rangeModifier^(units/500)}, hit-group
 * multiplier (head = weapon multiplier, body = chest 1.0), {@link ArmorModel#healthDamage} for a covering
 * unbroken piece, then {@link Ballistics#CS_TO_MC_HEALTH}. Accuracy is the expected share of pellets inside
 * an aim circle, from the same two-disc spread as {@code Ballistics.applySpread} with standing stance
 * inaccuracy plus the fire penalty that decays over the weapon's recovery time. Recoil is assumed to be
 * compensated by the player. Shots are fired every 1..{@link #CADENCE_STEPS} cycle times, whichever kills
 * fastest; an empty magazine adds its reload. The kill time is when the cumulative expected hits reach the
 * hits needed.
 */
public final class BalanceModel {
    private BalanceModel() {}

    /** Engagement distances in blocks. */
    public enum Band {
        CLOSE(4.0), MEDIUM(16.0), LONG(48.0);

        public final double blocks;

        Band(double blocks) {
            this.blocks = blocks;
        }
    }

    public enum Zone { BODY, HEAD }

    /** Target health in Minecraft points and the bullet protection of its helmet and chest piece (0 = none). */
    public enum Target {
        ZOMBIE("Zombie", 20, 0, 0),
        SKELETON("Skeleton", 20, 0, 0),
        CREEPER("Creeper", 20, 0, 0),
        ENDERMAN("Enderman*", 40, 0, 0),
        IRON_GOLEM("Iron golem", 100, 0, 0),
        WARDEN("Warden", 500, 0, 0),
        PLAYER("Player", 20, 0, 0),
        PLAYER_IRON("Player, iron", 20, ArmorModel.IRON_PROTECTION, ArmorModel.IRON_PROTECTION),
        PLAYER_DIAMOND("Player, diamond", 20, ArmorModel.DIAMOND_PROTECTION, ArmorModel.DIAMOND_PROTECTION),
        PLAYER_NETHERITE("Player, netherite", 20, ArmorModel.NETHERITE_PROTECTION, ArmorModel.NETHERITE_PROTECTION),
        PLAYER_KEVLAR("Player, kevlar+helmet", 20, ArmorModel.KEVLAR_PROTECTION, ArmorModel.KEVLAR_PROTECTION);

        public final String label;
        public final double health;
        final double helmet;
        final double vest;

        Target(String label, double health, double helmet, double vest) {
            this.label = label;
            this.health = health;
            this.helmet = helmet;
            this.vest = vest;
        }
    }

    /** Aim-circle radii in blocks: a torso (0.6 × 0.68 box) and the head group of a 1.8-block humanoid. */
    public static final double BODY_RADIUS = 0.3;
    public static final double HEAD_RADIUS = 0.25;
    /** Slowest tap cadence considered, in cycle times. */
    public static final int CADENCE_STEPS = 8;
    /** Netherite sword: 8 damage at 1.6 attacks per second, no criticals or sweep. */
    public static final double NETHERITE_SWORD_DAMAGE = 8.0;
    public static final double NETHERITE_SWORD_INTERVAL_S = 1.0 / 1.6;
    /** Give up after this many shots (≈ a full stack of ammunition per kill). */
    public static final int MAX_SHOTS = 300;

    /** Expected outcome of one weapon against one target. */
    public record Result(double hitsNeeded, int shots, double ttkS, double healthPerHit) {
        public boolean killable() {
            return Double.isFinite(ttkS);
        }
    }

    /** Seconds for a netherite sword to kill {@code health} (first swing at t = 0). */
    public static double swordTtk(double health) {
        return (Math.ceil(health / NETHERITE_SWORD_DAMAGE) - 1.0) * NETHERITE_SWORD_INTERVAL_S;
    }

    /** CS damage of one pellet at {@code blocks}, before hit group and armor; 0 beyond maximum range. */
    public static double damageAt(WeaponData weapon, double blocks) {
        if (blocks > weapon.rangeBlocks()) {
            return 0.0;
        }
        return weapon.damage() * Math.pow(weapon.rangeModifier(), blocks * WeaponData.UNITS_PER_BLOCK / 500.0);
    }

    /** Minecraft health removed by one pellet hit. */
    public static double healthPerHit(WeaponData weapon, Target target, Zone zone, double blocks) {
        double cs = damageAt(weapon, blocks) * (zone == Zone.HEAD ? weapon.headshotMultiplier() : 1.0);
        double protection = zone == Zone.HEAD ? target.helmet : target.vest;
        if (protection > 0.0) {
            cs = ArmorModel.healthDamage(cs, protection, weapon.armorRatio());
        }
        return cs * Ballistics.CS_TO_MC_HEALTH;
    }

    /** Scoped weapons use the scope beyond close range; hip fire up close. */
    public static boolean scoped(WeaponData weapon, Band band) {
        return weapon.zoom().enabled() && band != Band.CLOSE;
    }

    /**
     * Best expected result over firing cadences of 1..{@link #CADENCE_STEPS} cycle times: a skilled player
     * sprays up close and taps at range so the fire penalty can recover.
     */
    public static Result evaluate(WeaponData weapon, Target target, Zone zone, Band band) {
        Result best = null;
        for (int step = 1; step <= CADENCE_STEPS; step++) {
            Result result = evaluate(weapon, target, zone, band, step);
            if (best == null || result.ttkS() < best.ttkS()) {
                best = result;
            }
        }
        return best;
    }

    /** Expected result when firing every {@code cadenceSteps} cycle times. */
    static Result evaluate(WeaponData weapon, Target target, Zone zone, Band band, int cadenceSteps) {
        double perHit = healthPerHit(weapon, target, zone, band.blocks);
        if (!(perHit > 0.0)) {
            return new Result(Double.POSITIVE_INFINITY, 0, Double.POSITIVE_INFINITY, 0.0);
        }
        double hitsNeeded = Math.ceil(target.health / perHit - 1e-9);
        boolean scoped = scoped(weapon, band);
        double interval = weapon.activeCycleTimeS(scoped) * cadenceSteps;
        double stand = weapon.activeInaccuracy(scoped).stand();
        double fire = weapon.activeInaccuracy(scoped).fire();
        double spread = weapon.activeSpreadBase(scoped);
        double radius = (zone == Zone.HEAD ? HEAD_RADIUS : BODY_RADIUS) / band.blocks;
        double penalty = 0.0;
        double expectedHits = 0.0;
        double time = 0.0;
        int inMagazine = weapon.magazineSize();
        for (int shot = 1; shot <= MAX_SHOTS; shot++) {
            if (inMagazine == 0) {
                time += weapon.reloadTimeS();
                inMagazine = weapon.magazineSize();
                penalty = 0.0;
            }
            expectedHits += weapon.pellets() * HitProbability.of(stand + penalty, spread, radius);
            inMagazine--;
            if (expectedHits >= hitsNeeded - 1e-9) {
                return new Result(hitsNeeded, shot, time, perHit);
            }
            double recovery = weapon.recovery().timeS(false, shot);
            penalty = (penalty + fire) * (recovery > 0.0 ? Math.exp(-interval * Math.log(10.0) / recovery) : 0.0);
            time += interval;
        }
        return new Result(hitsNeeded, MAX_SHOTS, Double.POSITIVE_INFINITY, perHit);
    }

    /** Expected rounds (shells for shotguns) per kill divided by the recipe yield: crafts per kill. */
    public static double craftsPerKill(Result result, int recipeYield) {
        return result.killable() ? result.shots() / (double) recipeYield : Double.POSITIVE_INFINITY;
    }

    /** Role band where the weapon is meant to win. */
    public static Band roleBand(WeaponRole role) {
        return switch (role) {
            case PISTOL, SMG, SHOTGUN, ZEUS -> Band.CLOSE;
            case RIFLE, MACHINE_GUN -> Band.MEDIUM;
            case SNIPER, MARKSMAN -> Band.LONG;
        };
    }
}
