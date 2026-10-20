package dev.csmc.client.movement.mixin;

import com.llamalad7.mixinextras.injector.ModifyReturnValue;
import dev.csmc.client.movement.LocalMovement;
import dev.csmc.movement.geometry.AnalyticCollision;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.world.entity.Pose;
import net.minecraft.world.entity.player.Player;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;

/**
 * Pose changes check room with vanilla shapes, which omit movement geometry for analytic players; the local player
 * must not stand up into a surf ramp it ducked under.
 */
@Mixin(Player.class)
abstract class PlayerPoseFitMixin {
    @ModifyReturnValue(method = "canPlayerFitWithinBlocksAndEntitiesWhen", at = @At("RETURN"))
    private boolean csmc$fitsMovementGeometry(boolean fits, Pose pose) {
        Player self = (Player) (Object) this;
        if (!fits || !(self instanceof LocalPlayer player) || !AnalyticCollision.appliesTo(player)) return fits;
        return LocalMovement.clearOfGeometry(player,
                player.getDimensions(pose).makeBoundingBox(player.position()).deflate(1.0E-7));
    }
}
