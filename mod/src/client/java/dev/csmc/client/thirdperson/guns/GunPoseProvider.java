package dev.csmc.client.thirdperson.guns;

import dev.csmc.client.thirdperson.ActionTimeline;
import dev.csmc.client.thirdperson.PlayerPose;
import dev.csmc.client.thirdperson.PoseContext;
import dev.csmc.client.thirdperson.PoseProvider;
import dev.csmc.item.GunItem;

/** Procedural CS-like player silhouettes, not exported first-person arm animations. */
public final class GunPoseProvider implements PoseProvider {
    public enum Grip {
        PISTOL(.22f, .15), RIFLE(.12f, .10), SMG(.09f, .08), SNIPER(.24f, 1.2), SHOTGUN(.28f, .9);
        final float kick;
        final double cycle;
        Grip(float kick, double cycle) { this.kick = kick; this.cycle = cycle; }
    }

    public static Grip grip(String id) {
        return switch (id) {
            case "glock", "hkp2000", "usp_silencer", "p250", "fiveseven", "tec9", "cz75a", "deagle", "elite", "revolver", "taser" -> Grip.PISTOL;
            case "mac10", "mp9", "mp7", "mp5sd", "ump45", "p90", "bizon" -> Grip.SMG;
            case "awp", "ssg08", "scar20", "g3sg1", "m14" -> Grip.SNIPER;
            case "nova", "xm1014", "mag7", "sawedoff" -> Grip.SHOTGUN;
            default -> Grip.RIFLE;
        };
    }

    @Override public boolean applies(PoseContext context) {
        return !context.firstPersonOwner() && context.mainHand().getItem() instanceof GunItem;
    }

    @Override public void pose(PoseContext context, PlayerPose out) {
        GunItem gun = (GunItem) context.mainHand().getItem();
        GunPoses.synchronize(context.player());
        sample(grip(gun.weaponId().getPath()), context.headPitch(),
                ActionTimeline.scopeLevel(context.player().getId()) > 0,
                ActionTimeline.current(context.player().getId()), context.nowSeconds(), out);
    }

    /** Both arms track aim pitch; the support hand crosses inwards onto the foregrip/pistol hand. */
    public static void sample(Grip grip, float pitch, boolean scoped, ActionTimeline.Entry action,
                              double now, PlayerPose out) {
        boolean pistol = grip == Grip.PISTOL;
        out.rightArmWeight = out.leftArmWeight = 1;
        out.rightArmX = -1.46f + pitch;
        out.rightArmY = -.10f;
        out.rightArmZ = .035f;
        out.leftArmX = (pistol ? -1.48f : -1.60f) + pitch;
        out.leftArmY = pistol ? .53f : .63f;
        out.leftArmZ = -.10f;
        if (scoped && !pistol) {
            out.rightArmX -= .09f;
            out.leftArmX -= .06f;
            out.rightArmY -= .08f;
            out.leftArmY += .04f;
        }
        if (action == null || action.durationSeconds() <= 0) return;
        double progress = (now - action.startSeconds()) / action.durationSeconds();
        if (progress < 0 || progress >= 1) return;
        float t = (float) progress;
        switch (action.action()) {
            case FIRE -> {
                // Fast rise, then smooth recovery over the weapon's cycle, with no fabricated prime delay.
                float kick = recoil(t) * grip.kick;
                out.rightArmX -= kick;
                out.leftArmX -= kick * .85f;
            }
            case RELOAD -> {
                // Down to magazine well, mag out, fresh mag in, then bolt/slide pull and foregrip return.
                float mag = window(t, 0, .20f, .53f, .70f);
                float bolt = window(t, .70f, .79f, .86f, 1);
                out.rightArmX += .22f * window(t, 0, .12f, .86f, 1);
                out.rightArmZ += .12f * mag;
                out.leftArmX += (pistol ? .68f : .90f) * mag + .10f * bolt;
                out.leftArmY += .28f * mag + .42f * bolt;
                out.leftArmZ -= .22f * mag;
                out.leftArmX -= .30f * bolt;
            }
            case DRAW -> {
                float lower = 1 - smooth(t);
                out.rightArmX += .95f * lower;
                out.leftArmX += 1.2f * lower;
                out.leftArmY *= 1 - lower;
            }
            case INSPECT -> {
                float tilt = window(t, 0, .18f, .77f, 1);
                out.rightArmY -= .35f * tilt;
                out.rightArmZ -= .46f * tilt;
                out.rightArmX -= .13f * tilt;
                out.leftArmX += .38f * tilt;
                out.leftArmY -= .15f * tilt;
                out.leftArmZ -= .28f * tilt;
            }
            default -> { }
        }
    }

    static float recoil(float t) {
        return t < .12f ? smooth(t / .12f) : 1 - smooth((t - .12f) / .88f);
    }

    private static float window(float t, float start, float peak, float hold, float end) {
        if (t <= start || t >= end) return 0;
        return t < peak ? smooth((t - start) / (peak - start))
                : t <= hold ? 1 : 1 - smooth((t - hold) / (end - hold));
    }

    private static float smooth(float x) { return x * x * (3 - 2 * x); }
}
