package dev.csmc.client.stream.mixin;

import com.mojang.blaze3d.audio.Library;
import dev.csmc.client.stream.RemoteStreamBridge;
import org.lwjgl.openal.ALC10;
import org.lwjgl.openal.SOFTLoopback;
import org.lwjgl.system.MemoryStack;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.Redirect;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

import java.nio.IntBuffer;

@Mixin(Library.class)
public abstract class StreamAudioLibraryMixin {
    @Shadow private long currentDevice;
    @Shadow private static long openDeviceOrFallback(String deviceName) { throw new AssertionError(); }

    @Redirect(method = "init", at = @At(value = "INVOKE",
            target = "Lcom/mojang/blaze3d/audio/Library;openDeviceOrFallback(Ljava/lang/String;)J"))
    private long csmc$openLoopbackDevice(String deviceName) {
        if (!RemoteStreamBridge.isEnabled()) {
            return openDeviceOrFallback(deviceName);
        }
        long dev = SOFTLoopback.alcLoopbackOpenDeviceSOFT((CharSequence) null);
        if (dev != 0L) {
            return dev;
        }
        return openDeviceOrFallback(deviceName);
    }

    @Redirect(method = "init", at = @At(value = "INVOKE",
            target = "Lorg/lwjgl/openal/ALC10;alcCreateContext(JLjava/nio/IntBuffer;)J", remap = false))
    private long csmc$createLoopbackContext(long device, IntBuffer attrList) {
        if (!RemoteStreamBridge.isEnabled()) {
            return ALC10.alcCreateContext(device, attrList);
        }
        try (MemoryStack stack = MemoryStack.stackPush()) {
            IntBuffer attrs = stack.mallocInt(9);
            attrs.put(ALC10.ALC_FREQUENCY).put(48000);
            attrs.put(SOFTLoopback.ALC_FORMAT_CHANNELS_SOFT).put(SOFTLoopback.ALC_STEREO_SOFT);
            attrs.put(SOFTLoopback.ALC_FORMAT_TYPE_SOFT).put(SOFTLoopback.ALC_SHORT_SOFT);
            attrs.put(0);
            attrs.flip();
            long ctx = ALC10.alcCreateContext(device, attrs);
            if (ctx != 0L) {
                RemoteStreamBridge.startAudioLoopback(device);
                return ctx;
            }
        }
        return ALC10.alcCreateContext(device, attrList);
    }

    @Inject(method = "cleanup", at = @At("HEAD"))
    private void csmc$stopAudioLoopback(CallbackInfo ci) {
        if (RemoteStreamBridge.isEnabled()) {
            RemoteStreamBridge.stopAudioLoopback();
        }
    }

    @Inject(method = "hasDefaultDeviceChanged", at = @At("HEAD"), cancellable = true)
    private void csmc$ignoreDeviceChanges(CallbackInfoReturnable<Boolean> cir) {
        if (RemoteStreamBridge.isEnabled()) {
            cir.setReturnValue(false);
        }
    }
}
