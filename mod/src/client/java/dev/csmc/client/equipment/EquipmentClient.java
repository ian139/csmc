package dev.csmc.client.equipment;

import dev.csmc.client.hud.EquipmentHud;
import dev.csmc.client.render.CachedGunRendering;
import dev.csmc.client.sound.CachedEquipmentSounds;
import dev.csmc.equipment.EquipmentRegistry;
import dev.csmc.equipment.PlantedC4Entity;
import dev.csmc.item.C4Item;
import dev.csmc.item.HealthshotItem;
import dev.csmc.network.EquipmentActionPayload;
import dev.csmc.network.EquipmentEventPayload;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientTickEvents;
import net.fabricmc.fabric.api.client.networking.v1.ClientPlayConnectionEvents;
import net.fabricmc.fabric.api.client.networking.v1.ClientPlayNetworking;
import net.minecraft.client.Minecraft;
import net.minecraft.client.model.HumanoidModel;
import net.minecraft.client.multiplayer.ClientLevel;
import net.minecraft.client.player.AbstractClientPlayer;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.network.protocol.game.ServerboundSetCarriedItemPacket;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.phys.EntityHitResult;

/**
 * Client side of the healthshot, C4 and defuse kit. Presentation only: the server owns every clock, plant, heal and
 * defuse. Held use goes through vanilla {@code Item.use}/release; {@link EquipmentEventPayload} then drives the
 * viewmodel clip ({@link CachedGunRendering#playEquipment}), the clip-marker sounds, the HUD and bomb sounds. While
 * use is held on a planted C4 this client renews the server's defuse lease with a {@code start} heartbeat every
 * {@value #HEARTBEAT_TICKS} ticks and sends {@code cancel} on release, aim loss, slot change, screen or death; a
 * disconnect simply drops the state (the server lease expires).
 */
public final class EquipmentClient {
    private static final int HEARTBEAT_TICKS = 5;
    private static ClientLevel trackedLevel;
    private static int sequence;
    private static int lastSlot = -1;
    private static Item lastItem;
    /** Bomb entity id this client is holding use on, or -1. */
    private static int defuseTarget = -1;
    /** The server confirmed a defuse on {@link #defuseTarget}. */
    private static boolean defusing;
    private static int heartbeatIn;

    private EquipmentClient() {}

    public static void initialize() {
        PlantedC4Renderer.register();
        CachedEquipmentSounds.initialize();
        EquipmentHud.initialize();
        ClientPlayNetworking.registerGlobalReceiver(EquipmentEventPayload.TYPE,
                (payload, context) -> context.client().execute(() -> event(context.client(), payload)));
        ClientTickEvents.END_CLIENT_TICK.register(EquipmentClient::tick);
        // The server forgets action sequences on join; start again from zero.
        ClientPlayConnectionEvents.JOIN.register((handler, sender, client) -> client.execute(EquipmentClient::reset));
        ClientPlayConnectionEvents.DISCONNECT.register((handler, client) -> client.execute(EquipmentClient::reset));
    }

    /** The bomb the local player is defusing (server-confirmed), or null. */
    public static PlantedC4Entity defusingBomb() {
        ClientLevel level = Minecraft.getInstance().level;
        if (!defusing || level == null) return null;
        return level.getEntity(defuseTarget) instanceof PlantedC4Entity bomb && !bomb.isDefused() ? bomb : null;
    }

    /** Simple third-person pose while holding or using a healthshot or C4; null keeps vanilla's. */
    public static HumanoidModel.ArmPose armPose(AbstractClientPlayer player, InteractionHand hand) {
        Item item = player.getItemInHand(hand).getItem();
        if (item != EquipmentRegistry.HEALTHSHOT && item != EquipmentRegistry.C4) return null;
        if (player.isUsingItem() && player.getUsedItemHand() == hand) return HumanoidModel.ArmPose.CROSSBOW_CHARGE;
        return item == EquipmentRegistry.C4 ? HumanoidModel.ArmPose.CROSSBOW_HOLD : null;
    }

    private static void reset() {
        CachedEquipmentSounds.clear();
        EquipmentHud.clearUse();
        sequence = 0;
        lastSlot = -1;
        lastItem = null;
        defuseTarget = -1;
        defusing = false;
        trackedLevel = null;
    }

    private static void tick(Minecraft client) {
        LocalPlayer player = client.player;
        if (player == null || client.level == null || client.getConnection() == null) {
            if (trackedLevel != null) reset();
            return;
        }
        if (client.level != trackedLevel) {
            // Entity ids and positions belong to one level; the action sequence spans the connection.
            CachedEquipmentSounds.clear();
            EquipmentHud.clearUse();
            defuseTarget = -1;
            defusing = false;
            trackedLevel = client.level;
        }
        CachedEquipmentSounds.tick();

        ItemStack held = player.getMainHandItem();
        int slot = player.getInventory().selected;
        boolean switched = slot != lastSlot || held.getItem() != lastItem;
        if (switched) {
            CachedEquipmentSounds.stopTimeline(player.getId());
            EquipmentHud.clearUse();
            String id = CachedGunRendering.equipmentId(held.getItem());
            if ("defuse_kit".equals(id)) {
                CachedEquipmentSounds.play(player.getId(), id, "equip", player.getX(), player.getEyeY(),
                        player.getZ(), CachedEquipmentSounds.HANDLING_RANGE);
            } else if (id != null) {
                CachedEquipmentSounds.timeline(player.getId(), id, "draw", 0, 0);
            }
            lastSlot = slot;
            lastItem = held.getItem();
        }

        PlantedC4Entity aimed = null;
        if (client.screen == null && player.isAlive() && !player.isSpectator() && client.options.keyUse.isDown()
                && client.hitResult instanceof EntityHitResult hit && hit.getEntity() instanceof PlantedC4Entity bomb
                && !bomb.isDefused() && !bomb.isRemoved()) {
            aimed = bomb;
        }
        if (defuseTarget != -1 && (switched || aimed == null || aimed.getId() != defuseTarget)) {
            ClientPlayNetworking.send(new EquipmentActionPayload("cancel", defuseTarget, sequence++));
            defuseTarget = -1;
            defusing = false;
        }
        if (aimed != null && defuseTarget == -1) {
            defuseTarget = aimed.getId();
            heartbeatIn = 0;
            // Number-key selection is only synced by vanilla next tick; the server records the defuser's slot.
            client.getConnection().send(new ServerboundSetCarriedItemPacket(slot));
        }
        if (defuseTarget != -1 && --heartbeatIn <= 0) {
            ClientPlayNetworking.send(new EquipmentActionPayload("start", defuseTarget, sequence++));
            heartbeatIn = HEARTBEAT_TICKS;
        }
    }

    private static void event(Minecraft client, EquipmentEventPayload payload) {
        ClientLevel level = client.level;
        String id = payload.id();
        if (level == null || !("healthshot".equals(id) || "c4".equals(id))) return;
        int owner = payload.entityId();
        Entity entity = level.getEntity(owner);
        boolean bomb = switch (payload.event()) {
            case "beep", "disarm_start", "disarm_finish", "explode" -> true;
            case "start", "complete" -> false;
            default -> entity instanceof PlantedC4Entity;
        };
        if (bomb) {
            bombEvent(payload, owner);
            return;
        }
        boolean self = client.player != null && owner == client.player.getId();
        float seconds = ("healthshot".equals(id) ? HealthshotItem.USE_TICKS : C4Item.PLANT_TICKS) / 20f;
        int kind = "healthshot".equals(id) ? EquipmentHud.INJECT : EquipmentHud.PLANT;
        switch (payload.event()) {
            case "start" -> {
                CachedEquipmentSounds.stopTimeline(owner);
                CachedEquipmentSounds.timeline(owner, id, "use", seconds, 0);
                animate(entity, id, seconds, 0);
                if (self) EquipmentHud.use(kind, 0, seconds);
            }
            case "progress" -> {
                animate(entity, id, seconds, payload.progress());
                if (self) EquipmentHud.use(kind, payload.progress(), seconds);
            }
            case "cancel" -> {
                CachedEquipmentSounds.stopTimeline(owner);
                stopAnimation(entity, id);
                if (self) EquipmentHud.clearUse();
            }
            case "complete" -> {
                CachedEquipmentSounds.play(owner, id, "healthshot".equals(id) ? "success" : "plant",
                        payload.x(), payload.y(), payload.z(), CachedEquipmentSounds.HANDLING_RANGE);
                stopAnimation(entity, id);
                if (self) EquipmentHud.clearUse();
            }
            default -> { }
        }
    }

    private static void bombEvent(EquipmentEventPayload payload, int bomb) {
        double x = payload.x(), y = payload.y(), z = payload.z();
        boolean target = bomb == defuseTarget;
        switch (payload.event()) {
            case "beep" -> {
                PlantedC4Renderer.beep(bomb);
                CachedEquipmentSounds.play(bomb, "c4", "beep", x, y, z, CachedEquipmentSounds.BEEP_RANGE);
            }
            case "disarm_start" -> {
                CachedEquipmentSounds.play(bomb, "c4", "disarm_start", x, y, z, CachedEquipmentSounds.HANDLING_RANGE);
                if (target) defusing = true;
            }
            case "progress" -> {
                if (target) defusing = true;
            }
            case "cancel" -> {
                CachedEquipmentSounds.stop(bomb);
                if (target) defusing = false;
            }
            case "disarm_finish" -> {
                CachedEquipmentSounds.stop(bomb);
                CachedEquipmentSounds.play(bomb, "c4", "disarm_finish", x, y, z, CachedEquipmentSounds.HANDLING_RANGE);
                if (target) {
                    defuseTarget = -1;
                    defusing = false;
                }
            }
            case "explode" -> {
                CachedEquipmentSounds.stop(bomb);
                CachedEquipmentSounds.play(bomb, "c4", "explode", x, y, z, CachedEquipmentSounds.EXPLODE_RANGE);
                if (target) {
                    defuseTarget = -1;
                    defusing = false;
                }
            }
            default -> { }
        }
    }

    /** Rebases the actor's held clip to the server's progress (local and remote players alike). */
    private static void animate(Entity entity, String id, float seconds, float progress) {
        if (!(entity instanceof Player player)) return;
        ItemStack stack = equipment(player, id);
        if (stack != null) CachedGunRendering.playEquipment(stack, "use", seconds, progress);
    }

    private static void stopAnimation(Entity entity, String id) {
        if (!(entity instanceof Player player)) return;
        ItemStack stack = equipment(player, id);
        if (stack != null) CachedGunRendering.cancelEquipment(stack);
    }

    private static ItemStack equipment(Player player, String id) {
        for (InteractionHand hand : InteractionHand.values()) {
            ItemStack stack = player.getItemInHand(hand);
            if (id.equals(CachedGunRendering.equipmentId(stack.getItem()))) return stack;
        }
        return null;
    }
}
