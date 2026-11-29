package dev.csmc.client.stream.mixin;

import com.mojang.blaze3d.platform.InputConstants;
import dev.csmc.client.stream.RemoteStreamBridge;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

@Mixin(InputConstants.class)
public abstract class StreamInputConstantsMixin {
    @Inject(method = "isKeyDown", at = @At("HEAD"), cancellable = true)
    private static void csmc$remoteIsKeyDown(long window, int key, CallbackInfoReturnable<Boolean> cir) {
        if (RemoteStreamBridge.isEnabled()) {
            cir.setReturnValue(RemoteStreamBridge.isRemoteKeyDown(key));
        }
    }
}
