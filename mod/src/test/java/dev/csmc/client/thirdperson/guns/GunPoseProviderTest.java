package dev.csmc.client.thirdperson.guns;

import dev.csmc.client.thirdperson.ActionTimeline;
import dev.csmc.client.thirdperson.PlayerPose;
import dev.csmc.viewmodel.ViewmodelCue;
import org.junit.After;
import org.junit.Test;
import static org.junit.Assert.*;

public class GunPoseProviderTest {
    @After public void clear() { ActionTimeline.clear(); }

    private PlayerPose pose(GunPoseProvider.Grip grip, float pitch, boolean scope,
                            ActionTimeline.Action action, double t) {
        PlayerPose out = new PlayerPose();
        GunPoseProvider.sample(grip, pitch, scope,
                action == null ? null : new ActionTimeline.Entry(action, 10, 2, 0), 10 + t * 2, out);
        return out;
    }

    @Test public void choosesPistolAndLongGunFamilies() {
        assertEquals(GunPoseProvider.Grip.PISTOL, GunPoseProvider.grip("revolver"));
        assertEquals(GunPoseProvider.Grip.SMG, GunPoseProvider.grip("mp9"));
        assertEquals(GunPoseProvider.Grip.SNIPER, GunPoseProvider.grip("awp"));
        assertEquals(GunPoseProvider.Grip.SHOTGUN, GunPoseProvider.grip("nova"));
        assertEquals(GunPoseProvider.Grip.RIFLE, GunPoseProvider.grip("ak47"));
    }

    @Test public void bothArmsFollowAimAndSupportHandCrossesInward() {
        for (var grip : GunPoseProvider.Grip.values()) {
            PlayerPose level = pose(grip, 0, false, null, 0);
            PlayerPose up = pose(grip, -.65f, false, null, 0);
            assertEquals(-.65f, up.rightArmX - level.rightArmX, .00001f);
            assertEquals(-.65f, up.leftArmX - level.leftArmX, .00001f);
            assertTrue(level.leftArmY > .4f);
            assertEquals(1, level.leftArmWeight, 0);
        }
    }

    @Test public void scopeShouldersRifleTighterButDoesNotChangePistol() {
        PlayerPose base = pose(GunPoseProvider.Grip.SNIPER, 0, false, null, 0);
        PlayerPose scope = pose(GunPoseProvider.Grip.SNIPER, 0, true, null, 0);
        assertTrue(scope.rightArmX < base.rightArmX);
        assertTrue(scope.rightArmY < base.rightArmY);
        assertEquals(pose(GunPoseProvider.Grip.PISTOL, 0, false, null, 0).rightArmX,
                pose(GunPoseProvider.Grip.PISTOL, 0, true, null, 0).rightArmX, 0);
    }

    @Test public void recoilKicksImmediatelyThenRecoversExactlyAtCycleEnd() {
        float idle = pose(GunPoseProvider.Grip.RIFLE, 0, false, null, 0).rightArmX;
        float peak = pose(GunPoseProvider.Grip.RIFLE, 0, false, ActionTimeline.Action.FIRE, .12).rightArmX;
        float recovered = pose(GunPoseProvider.Grip.RIFLE, 0, false, ActionTimeline.Action.FIRE, .8).rightArmX;
        assertTrue(peak < idle);
        assertTrue(recovered > peak && recovered < idle);
        assertEquals(idle, pose(GunPoseProvider.Grip.RIFLE, 0, false, ActionTimeline.Action.FIRE, 1).rightArmX, 0);
        assertTrue(GunPoseProvider.recoil(.03f) > 0);
        float sniperKick = idle - pose(GunPoseProvider.Grip.SNIPER, 0, false, ActionTimeline.Action.FIRE, .12).rightArmX;
        assertTrue(sniperKick > idle - peak);
    }

    @Test public void reloadDropsMagazineHandThenPullsBoltAndReturns() {
        PlayerPose idle = pose(GunPoseProvider.Grip.RIFLE, 0, false, null, 0);
        PlayerPose mag = pose(GunPoseProvider.Grip.RIFLE, 0, false, ActionTimeline.Action.RELOAD, .4);
        PlayerPose bolt = pose(GunPoseProvider.Grip.RIFLE, 0, false, ActionTimeline.Action.RELOAD, .82);
        PlayerPose end = pose(GunPoseProvider.Grip.RIFLE, 0, false, ActionTimeline.Action.RELOAD, 1);
        assertTrue(mag.leftArmX > idle.leftArmX + .5);
        assertTrue(bolt.leftArmY > mag.leftArmY);
        assertTrue(bolt.leftArmX < mag.leftArmX);
        assertEquals(idle.leftArmX, end.leftArmX, 0);
        assertEquals(idle.rightArmX, end.rightArmX, 0);
    }

    @Test public void drawRaisesAndInspectTiltsThenReturns() {
        float idle = pose(GunPoseProvider.Grip.PISTOL, 0, false, null, 0).rightArmX;
        assertTrue(pose(GunPoseProvider.Grip.PISTOL, 0, false, ActionTimeline.Action.DRAW, 0).rightArmX > idle);
        assertEquals(idle, pose(GunPoseProvider.Grip.PISTOL, 0, false, ActionTimeline.Action.DRAW, 1).rightArmX, 0);
        assertTrue(pose(GunPoseProvider.Grip.PISTOL, 0, false, ActionTimeline.Action.INSPECT, .5).rightArmZ < -.2f);
        assertEquals(.035f, pose(GunPoseProvider.Grip.PISTOL, 0, false, ActionTimeline.Action.INSPECT, 1).rightArmZ, 0);
    }

    @Test public void serverDurationAndCancellationDriveTimeline() {
        GunPoses.update(7, ViewmodelCue.of("reload", 3.7f, 0, 30), 10, .1, 1);
        assertEquals(ActionTimeline.Action.RELOAD, ActionTimeline.current(7).action());
        assertEquals(3.7, ActionTimeline.current(7).durationSeconds(), .00001);
        GunPoses.update(7, null, 11, .1, 1);
        assertNull(ActionTimeline.current(7));
        GunPoses.update(7, ViewmodelCue.of("fire", 0, 29, 0), 12, .1, 1);
        assertEquals(.1, ActionTimeline.current(7).durationSeconds(), 0);
        GunPoses.update(7, ViewmodelCue.of("draw", 0, -1, 0), 12.1, .1, .8);
        assertEquals(ActionTimeline.Action.DRAW, ActionTimeline.current(7).action());
        assertEquals(.8, ActionTimeline.current(7).durationSeconds(), 0);
    }
}
