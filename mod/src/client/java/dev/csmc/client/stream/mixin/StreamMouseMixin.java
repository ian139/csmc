package dev.csmc.client.stream.mixin;

import com.mojang.blaze3d.platform.InputConstants;
import dev.csmc.client.stream.RemoteStreamBridge;
import dev.csmc.client.stream.StreamMouseAccess;
import net.minecraft.client.Minecraft;
import net.minecraft.client.MouseHandler;
import org.spongepowered.asm.mixin.Final;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.Redirect;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(MouseHandler.class)
public abstract class StreamMouseMixin implements StreamMouseAccess {
    @Shadow @Final private Minecraft minecraft;
    @Shadow private boolean mouseGrabbed;
    @Shadow private double xpos;
    @Shadow private double ypos;
    @Shadow private double accumulatedDX;
    @Shadow private double accumulatedDY;
    @Shadow private boolean ignoreFirstMove;

    @Shadow protected abstract void onMove(long window, double xpos, double ypos);
    @Shadow protected abstract void onPress(long window, int button, int action, int modifiers);
    @Shadow protected abstract void onScroll(long window, double xoffset, double yoffset);

    @Redirect(method = "grabMouse", at = @At(value = "INVOKE",
            target = "Lcom/mojang/blaze3d/platform/InputConstants;grabOrReleaseMouse(JIDD)V"))
    private void csmc$virtualGrabMouse(long window, int cursorValue, double xpos, double ypos) {
        if (RemoteStreamBridge.isEnabled()) {
            RemoteStreamBridge.notifyCursorLock(true);
            return;
        }
        InputConstants.grabOrReleaseMouse(window, cursorValue, xpos, ypos);
    }

    @Redirect(method = "releaseMouse", at = @At(value = "INVOKE",
            target = "Lcom/mojang/blaze3d/platform/InputConstants;grabOrReleaseMouse(JIDD)V"))
    private void csmc$virtualReleaseMouse(long window, int cursorValue, double xpos, double ypos) {
        if (RemoteStreamBridge.isEnabled()) {
            RemoteStreamBridge.notifyCursorLock(false);
            return;
        }
        InputConstants.grabOrReleaseMouse(window, cursorValue, xpos, ypos);
    }

    @Inject(method = "onMove", at = @At("HEAD"), cancellable = true)
    private void csmc$blockHostMove(long window, double x, double y, CallbackInfo ci) {
        if (RemoteStreamBridge.isEnabled() && !RemoteStreamBridge.isInjecting()) {
            ci.cancel();
        }
    }

    @Inject(method = "onPress", at = @At("HEAD"), cancellable = true)
    private void csmc$blockHostPress(long window, int button, int action, int modifiers, CallbackInfo ci) {
        if (RemoteStreamBridge.isEnabled() && !RemoteStreamBridge.isInjecting()) {
            ci.cancel();
        }
    }

    @Inject(method = "onScroll", at = @At("HEAD"), cancellable = true)
    private void csmc$blockHostScroll(long window, double xoffset, double yoffset, CallbackInfo ci) {
        if (RemoteStreamBridge.isEnabled() && !RemoteStreamBridge.isInjecting()) {
            ci.cancel();
        }
    }

    @Override
    public void csmc$injectDelta(double dx, double dy) {
        if (this.mouseGrabbed && this.minecraft.screen == null) {
            this.ignoreFirstMove = false;
            this.accumulatedDX += dx;
            this.accumulatedDY += dy;
        }
    }

    @Override
    public void csmc$injectMoveAbs(long window, double x, double y) {
        this.ignoreFirstMove = false;
        this.onMove(window, x, y);
    }

    @Override
    public void csmc$injectButton(long window, int button, int action, int mods) {
        this.onPress(window, button, action, mods);
    }

    @Override
    public void csmc$injectScroll(long window, double dx, double dy) {
        this.onScroll(window, dx, dy);
    }
}
