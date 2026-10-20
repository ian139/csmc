package dev.csmc.ballistics;

import dev.csmc.item.KevlarArmor;
import net.minecraft.util.Mth;
import net.minecraft.world.entity.EquipmentSlot;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.item.ArmorItem;
import net.minecraft.world.item.ArmorMaterials;
import net.minecraft.world.item.ItemStack;

/** Pure CS-style coverage/absorption. Vanilla enchantments and durability processing happen after this step. */
public final class ArmorModel {
    private ArmorModel() {}

    /** Damage is in CS units, before conversion to Minecraft health. Wear is unenchanted durability. */
    public record Absorption(double healthDamage, int armorWear, EquipmentSlot slot, boolean protectedHit) {}

    public static Absorption absorb(LivingEntity target, TraceResult.HitGroup group, double csDamage,
                                     double weaponArmorRatio, double armorBonus) {
        EquipmentSlot slot = switch (group) {
            case HEAD -> EquipmentSlot.HEAD;
            case GENERIC, CHEST, STOMACH -> EquipmentSlot.CHEST;
            case LEGS -> null;
        };
        ItemStack stack = slot == null ? ItemStack.EMPTY : target.getItemBySlot(slot);
        if (stack.isEmpty() || !(stack.getItem() instanceof ArmorItem armor) || armor.getDefense() <= 0
                || armor.getEquipmentSlot() != slot
                || (stack.getMaxDamage() > 0 && stack.getDamageValue() >= stack.getMaxDamage())) {
            return new Absorption(csDamage, 0, slot, false);
        }
        double protection = protection(armor);
        double ratio = Mth.clamp(weaponArmorRatio * 0.5, 0.0, 1.0);
        double health = csDamage * (1.0 - protection * (1.0 - ratio));
        int wear = (int) Math.max(0.0, (csDamage - health) * armorBonus);
        return new Absorption(health, wear, slot, true);
    }

    private static double protection(ArmorItem armor) {
        var material = armor.getMaterial();
        if (material.equals(KevlarArmor.MATERIAL)) return 1.0;
        if (material.equals(ArmorMaterials.NETHERITE)) return 0.8;
        if (material.equals(ArmorMaterials.DIAMOND)) return 0.65;
        if (material.equals(ArmorMaterials.IRON)) return 0.5;
        if (material.equals(ArmorMaterials.CHAIN) || material.equals(ArmorMaterials.GOLD)
                || material.equals(ArmorMaterials.TURTLE)) return 0.35;
        // Leather and unrecognized modded materials get the conservative lowest real-armor tier.
        return 0.2;
    }
}
