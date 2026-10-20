package dev.csmc.client.thirdperson;

import net.minecraft.client.Minecraft;
import net.minecraft.client.model.HumanoidModel;
import net.minecraft.client.player.AbstractClientPlayer;
import net.minecraft.util.Mth;
import net.minecraft.world.entity.LivingEntity;

/** Builds the {@link PoseContext}, resolves a provider and blends its pose onto the vanilla-posed model. */
public final class ThirdPersonPoseApplier {
    private static final PlayerPose POSE = new PlayerPose();

    private ThirdPersonPoseApplier() {}

    public static void apply(HumanoidModel<?> model, LivingEntity entity, float limbSwing, float limbSwingAmount,
            float ageInTicks) {
        if (!(entity instanceof AbstractClientPlayer player) || player.isSpectator() || player.isSleeping()) return;
        Minecraft client = Minecraft.getInstance();
        boolean owner = player == client.getCameraEntity() && client.options.getCameraType().isFirstPerson();
        float partial = ageInTicks - player.tickCount;
        double dx = player.getX() - player.xOld;
        double dz = player.getZ() - player.zOld;
        PoseContext context = new PoseContext(player, player.getMainHandItem(), owner, partial, ActionTimeline.now(),
                model.head.xRot, !player.onGround() && !player.isPassenger(), player.isCrouching(),
                Math.sqrt(dx * dx + dz * dz), limbSwing, limbSwingAmount);
        if (!ThirdPersonPoses.resolve(context, POSE)) return;
        boolean rightHanded = player.getMainArm() == net.minecraft.world.entity.HumanoidArm.RIGHT;
        blend(rightHanded ? model.rightArm : model.leftArm, POSE.rightArmX, rightHanded ? POSE.rightArmY : -POSE.rightArmY,
                rightHanded ? POSE.rightArmZ : -POSE.rightArmZ, POSE.rightArmWeight);
        blend(rightHanded ? model.leftArm : model.rightArm, POSE.leftArmX, rightHanded ? POSE.leftArmY : -POSE.leftArmY,
                rightHanded ? POSE.leftArmZ : -POSE.leftArmZ, POSE.leftArmWeight);
        model.body.yRot += POSE.bodyYOffset;
        model.head.xRot += POSE.headXOffset;
    }

    private static void blend(net.minecraft.client.model.geom.ModelPart arm, float x, float y, float z, float weight) {
        if (weight <= 0F) return;
        float w = Mth.clamp(weight, 0F, 1F);
        arm.xRot = Mth.lerp(w, arm.xRot, x);
        arm.yRot = Mth.lerp(w, arm.yRot, y);
        arm.zRot = Mth.lerp(w, arm.zRot, z);
    }
}
