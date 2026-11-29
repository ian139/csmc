package dev.csmc.client.stream.mixin;

import dev.csmc.client.stream.RemoteStreamBridge;
import dev.csmc.client.stream.StreamKeyboardAccess;
import net.minecraft.client.KeyboardHandler;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(KeyboardHandler.class)
public abstract class StreamKeyboardMixin implements StreamKeyboardAccess {
    @Shadow public abstract void keyPress(long window, int key, int scanCode, int action, int modifiers);
    @Shadow protected abstract void charTyped(long window, int codePoint, int modifiers);

    @Inject(method = "keyPress", at = @At("HEAD"), cancellable = true)
    private void csmc$blockHostKey(long window, int key, int scanCode, int action, int modifiers, CallbackInfo ci) {
        if (RemoteStreamBridge.isEnabled() && !RemoteStreamBridge.isInjecting()) {
            ci.cancel();
        }
    }

    @Inject(method = "charTyped", at = @At("HEAD"), cancellable = true)
    private void csmc$blockHostChar(long window, int codePoint, int modifiers, CallbackInfo ci) {
        if (RemoteStreamBridge.isEnabled() && !RemoteStreamBridge.isInjecting()) {
            ci.cancel();
        }
    }

    @Override
    public void csmc$injectKey(long window, int key, int scancode, int action, int mods) {
        this.keyPress(window, key, scancode, action, mods);
    }

    @Override
    public void csmc$injectChar(long window, int codepoint, int mods) {
        this.charTyped(window, codepoint, mods);
    }
}
