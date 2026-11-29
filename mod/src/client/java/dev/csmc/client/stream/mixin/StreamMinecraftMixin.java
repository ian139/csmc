package dev.csmc.client.stream.mixin;

import dev.csmc.client.stream.RemoteStreamBridge;
import dev.csmc.client.stream.StreamMinecraftAccess;
import net.minecraft.client.Minecraft;
import net.minecraft.client.User;
import net.minecraft.client.gui.screens.ConnectScreen;
import net.minecraft.client.gui.screens.Screen;
import net.minecraft.client.gui.screens.TitleScreen;
import net.minecraft.client.multiplayer.ServerData;
import net.minecraft.client.multiplayer.resolver.ServerAddress;
import org.spongepowered.asm.mixin.Final;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Mutable;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

import java.util.Optional;
import java.util.UUID;

@Mixin(Minecraft.class)
public abstract class StreamMinecraftMixin implements StreamMinecraftAccess {
    @Shadow @Final @Mutable private User user;
    @Shadow public abstract void disconnect(Screen nextScreen);
    @Shadow public abstract void setScreen(Screen screen);

    @Inject(method = "isWindowActive", at = @At("HEAD"), cancellable = true)
    private void csmc$alwaysActiveInStreamMode(CallbackInfoReturnable<Boolean> cir) {
        if (RemoteStreamBridge.isEnabled()) {
            cir.setReturnValue(true);
        }
    }

    @Inject(method = "getFramerateLimit", at = @At("HEAD"), cancellable = true)
    private void csmc$dynamicStreamFramerate(CallbackInfoReturnable<Integer> cir) {
        if (RemoteStreamBridge.isEnabled()) {
            // 5 FPS when sitting warm in standby pool (~1% CPU), exact target FPS when player is active
            cir.setReturnValue(RemoteStreamBridge.desiredRenderFps());
        }
    }

    @Inject(method = "runTick", at = @At("HEAD"))
    private void csmc$drainRemoteInputOnTick(boolean renderLevel, CallbackInfo ci) {
        if (RemoteStreamBridge.isEnabled()) {
            RemoteStreamBridge.drainInputs();
        }
    }

    @Override
    public void csmc$connectAs(String username, UUID uuid, String serverAddr) {
        Minecraft mc = (Minecraft) (Object) this;
        this.user = new User(username, uuid, "0", Optional.empty(), Optional.empty(), User.Type.LEGACY);
        if (mc.level != null) {
            this.disconnect(new TitleScreen());
        }
        ServerAddress addr = ServerAddress.parseString(serverAddr);
        ServerData data = new ServerData("CSMC", serverAddr, ServerData.Type.OTHER);
        ConnectScreen.startConnecting(new TitleScreen(), mc, addr, data, false, null);
    }

    @Override
    public void csmc$disconnectToStandby() {
        Minecraft mc = (Minecraft) (Object) this;
        if (mc.mouseHandler != null) {
            mc.mouseHandler.releaseMouse();
        }
        if (mc.level != null) {
            this.disconnect(new TitleScreen());
        } else {
            this.setScreen(new TitleScreen());
        }
    }
}
