package dev.csmc.client.thirdperson.blend;

import dev.csmc.client.thirdperson.PlayerPose;
import dev.csmc.client.thirdperson.PoseContext;
import it.unimi.dsi.fastutil.ints.Int2ObjectOpenHashMap;

/** Subtle procedural CS-like upper-body movement; never writes the model's legs or body tilt. */
public final class MovementLayer {
    private static final Int2ObjectOpenHashMap<Landing> LANDINGS = new Int2ObjectOpenHashMap<>();
    private static final double SETTLE_SECONDS = 0.18;

    private MovementLayer() {}

    public static void apply(PoseContext context, PlayerPose pose) {
        int id = context.player().getId();
        Landing landing = LANDINGS.get(id);
        if (landing == null) {
            landing = new Landing(context.airborne());
            LANDINGS.put(id, landing);
        }
        if (landing.airborne && !context.airborne()) landing.landedAt = context.nowSeconds();
        landing.airborne = context.airborne();
        // Remote entity delta movement is not authoritative; interpolate received positions instead.
        double verticalSpeed = context.player().getY() - context.player().yOld;
        applyOffsets(pose, context.airborne(), context.crouching(), verticalSpeed,
                context.limbSwing(), context.limbSwingAmount(), context.nowSeconds() - landing.landedAt);
    }

    /** Pure movement curve, also usable by preview tools without a live player. Angles are radians. */
    public static void applyOffsets(PlayerPose pose, boolean airborne, boolean crouching, double verticalSpeed,
            float limbSwing, float limbSwingAmount, double secondsSinceLanding) {
        float x = crouching ? 0.28F : 0F;
        if (airborne) {
            x -= 0.08F + (float) Math.min(Math.abs(verticalSpeed) * 0.12, 0.10);
        } else if (secondsSinceLanding >= 0.0 && secondsSinceLanding < SETTLE_SECONDS) {
            double phase = secondsSinceLanding / SETTLE_SECONDS;
            x += (float) (0.10 * Math.sin(Math.PI * phase) * (1.0 - phase));
        }
        pose.rightArmX += x;
        pose.leftArmX += x;
        if (!airborne) {
            float amount = Math.max(0F, Math.min(1F, limbSwingAmount));
            float bob = (float) Math.cos(limbSwing * 0.6662F) * amount;
            pose.rightArmX += bob * 0.07F;
            pose.leftArmX -= bob * 0.07F;
            pose.rightArmZ += bob * 0.025F;
            pose.leftArmZ -= bob * 0.025F;
        }
    }

    public static void forget(int entityId) { LANDINGS.remove(entityId); }
    public static void clear() { LANDINGS.clear(); }

    private static final class Landing {
        private boolean airborne;
        private double landedAt = Double.NEGATIVE_INFINITY;

        private Landing(boolean airborne) { this.airborne = airborne; }
    }
}
