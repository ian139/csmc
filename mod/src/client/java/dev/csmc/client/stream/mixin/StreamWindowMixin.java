package dev.csmc.client.stream.mixin;

import com.mojang.blaze3d.platform.Window;
import dev.csmc.client.stream.RemoteStreamBridge;
import org.lwjgl.glfw.GLFW;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(Window.class)
public abstract class StreamWindowMixin {
    @Shadow private int framebufferWidth;
    @Shadow private int framebufferHeight;

    @Inject(method = "<init>", at = @At(value = "INVOKE",
            target = "Lorg/lwjgl/glfw/GLFW;glfwCreateWindow(IILjava/lang/CharSequence;JJ)J", remap = false))
    private void csmc$streamWindowHints(CallbackInfo ci) {
        if (!RemoteStreamBridge.isEnabled()) return;
        RemoteStreamBridge.ensureStarted();
        // Keep exact 1x framebuffer size and never steal OS focus on the host Mac
        GLFW.glfwWindowHint(GLFW.GLFW_COCOA_RETINA_FRAMEBUFFER, GLFW.GLFW_FALSE);
        GLFW.glfwWindowHint(GLFW.GLFW_FOCUS_ON_SHOW, GLFW.GLFW_FALSE);
        GLFW.glfwWindowHint(GLFW.GLFW_FOCUSED, GLFW.GLFW_FALSE);
        GLFW.glfwWindowHint(GLFW.GLFW_RESIZABLE, GLFW.GLFW_FALSE);
    }

    @Inject(method = "updateDisplay", at = @At("HEAD"))
    private void csmc$captureEndOfFrame(CallbackInfo ci) {
        if (!RemoteStreamBridge.isEnabled()) return;
        RemoteStreamBridge.onEndFrame(this.framebufferWidth, this.framebufferHeight);
    }

    @Inject(method = "onFocus", at = @At("HEAD"), cancellable = true)
    private void csmc$ignoreHostFocusChanges(long window, boolean focused, CallbackInfo ci) {
        if (RemoteStreamBridge.isEnabled()) {
            ci.cancel();
        }
    }
}
