package dev.csmc.client.thirdperson.mixin;

import com.mojang.blaze3d.vertex.PoseStack;
import com.mojang.math.Axis;
import dev.csmc.client.thirdperson.blend.HeldItemPoseCorrection;
import dev.csmc.item.GunItem;
import dev.csmc.thirdperson.guns.GunPoseMath;
import net.minecraft.client.player.AbstractClientPlayer;
import net.minecraft.client.renderer.MultiBufferSource;
import net.minecraft.client.renderer.entity.layers.ItemInHandLayer;
import net.minecraft.world.entity.HumanoidArm;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.item.ItemDisplayContext;
import net.minecraft.world.item.ItemStack;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/** Corrects the old hanging-arm item basis only for a main-hand gun whose player pose was actually applied. */
@Mixin(ItemInHandLayer.class)
abstract class GunHeldItemPoseMixin {
    @Inject(method = "renderArmWithItem", at = @At(value = "INVOKE", target =
            "Lnet/minecraft/client/renderer/ItemInHandRenderer;renderItem(Lnet/minecraft/world/entity/LivingEntity;Lnet/minecraft/world/item/ItemStack;Lnet/minecraft/world/item/ItemDisplayContext;ZLcom/mojang/blaze3d/vertex/PoseStack;Lnet/minecraft/client/renderer/MultiBufferSource;I)V"))
    private void csmc$alignRaisedGun(LivingEntity entity, ItemStack stack, ItemDisplayContext context,
                                   HumanoidArm arm, PoseStack poses, MultiBufferSource buffers, int light,
                                   CallbackInfo ci) {
        if (!(entity instanceof AbstractClientPlayer player) || !(stack.getItem() instanceof GunItem)
                || arm != entity.getMainArm() || stack != entity.getMainHandItem() || context.firstPerson()) return;
        float correction = GunPoseMath.heldItemCorrection(HeldItemPoseCorrection.mainArmX(player),
                HeldItemPoseCorrection.headPitch(player), HeldItemPoseCorrection.weight(player));
        if (correction != 0) poses.mulPose(Axis.XP.rotation(correction));
    }
}
