package dev.csmc.movement.geometry;

import java.util.Objects;
import java.util.function.Predicate;
import net.minecraft.world.entity.Entity;

/**
 * Whether an entity collides with {@link MovementGeometry} solids analytically (CS movement) instead of through
 * vanilla block shapes. Blocks that contribute analytic solids return an empty vanilla collision shape for such
 * entities and an inscribed approximation for every other entity. The movement module installs the predicate;
 * until then no entity is analytic.
 */
public final class AnalyticCollision {
    private static volatile Predicate<Entity> predicate = entity -> false;

    private AnalyticCollision() {}

    public static void setPredicate(Predicate<Entity> value) {
        predicate = Objects.requireNonNull(value, "predicate");
    }

    public static boolean appliesTo(Entity entity) {
        return entity != null && predicate.test(entity);
    }
}
