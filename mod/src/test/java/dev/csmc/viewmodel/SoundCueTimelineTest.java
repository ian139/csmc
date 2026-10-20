package dev.csmc.viewmodel;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.List;
import org.junit.Test;

public class SoundCueTimelineTest {
    private static List<String> payloads(List<SoundCueTimeline.Cue<String>> cues) {
        return cues.stream().map(SoundCueTimeline.Cue::payload).toList();
    }

    @Test
    public void cuesFireWhenTheirTickArrives() {
        SoundCueTimeline<String> timeline = new SoundCueTimeline<>();
        timeline.schedule(1, true, 0, "now");
        timeline.schedule(1, true, 2, "later");
        assertEquals(List.of("now"), payloads(timeline.drain(false)));
        assertEquals(List.of(), payloads(timeline.advance(false)));
        assertEquals(List.of("later"), payloads(timeline.advance(false)));
        assertEquals(List.of(), payloads(timeline.advance(false)));
    }

    @Test
    public void pauseFreezesTheClockAndDispatch() {
        SoundCueTimeline<String> timeline = new SoundCueTimeline<>();
        timeline.schedule(1, true, 0, "now");
        timeline.schedule(1, true, 1, "next");
        assertEquals(List.of(), payloads(timeline.drain(true)));
        for (int i = 0; i < 10; i++) assertEquals(List.of(), payloads(timeline.advance(true)));
        assertEquals(0, timeline.tick());
        assertEquals(List.of("now"), payloads(timeline.drain(false)));
        assertEquals(List.of("next"), payloads(timeline.advance(false)));
        assertEquals(1, timeline.tick());
    }

    @Test
    public void cancelDropsPendingAndInvalidatesInFlightCues() {
        SoundCueTimeline<String> timeline = new SoundCueTimeline<>();
        timeline.schedule(1, true, 0, "decoding");
        timeline.schedule(1, true, 5, "scheduled");
        timeline.schedule(2, true, 0, "other");
        SoundCueTimeline.Cue<String> inFlight = timeline.drain(false).get(0);
        assertTrue(timeline.current(inFlight));
        timeline.cancel(1, false);
        assertFalse(timeline.current(inFlight));
        timeline.requeue(inFlight);
        for (int i = 0; i < 10; i++) assertEquals(List.of(), payloads(timeline.advance(false)));
    }

    @Test
    public void newCuesAfterCancelAreCurrent() {
        SoundCueTimeline<String> timeline = new SoundCueTimeline<>();
        timeline.schedule(1, true, 0, "old");
        SoundCueTimeline.Cue<String> old = timeline.drain(false).get(0);
        timeline.cancel(1, false);
        timeline.schedule(1, true, 0, "new");
        SoundCueTimeline.Cue<String> fresh = timeline.drain(false).get(0);
        assertTrue(timeline.current(fresh));
        assertFalse(timeline.current(old));
    }

    @Test
    public void timelineOnlyCancelKeepsEventCues() {
        SoundCueTimeline<String> timeline = new SoundCueTimeline<>();
        timeline.schedule(1, false, 0, "event");
        timeline.schedule(1, true, 0, "marker");
        List<SoundCueTimeline.Cue<String>> inFlight = timeline.drain(false);
        timeline.schedule(1, true, 3, "pending marker");
        timeline.cancel(1, true);
        assertTrue(timeline.current(inFlight.get(0)));
        assertFalse(timeline.current(inFlight.get(1)));
        for (int i = 0; i < 5; i++) assertEquals(List.of(), payloads(timeline.advance(false)));
    }

    @Test
    public void otherOwnersAreUntouched() {
        SoundCueTimeline<String> timeline = new SoundCueTimeline<>();
        timeline.schedule(2, true, 1, "other");
        timeline.cancel(1, false);
        assertEquals(List.of("other"), payloads(timeline.advance(false)));
    }

    @Test
    public void requeuedCurrentCueWaitsForUnpause() {
        SoundCueTimeline<String> timeline = new SoundCueTimeline<>();
        timeline.schedule(1, true, 0, "decoded");
        SoundCueTimeline.Cue<String> inFlight = timeline.drain(false).get(0);
        timeline.requeue(inFlight);
        assertEquals(List.of(), payloads(timeline.drain(true)));
        assertEquals(List.of("decoded"), payloads(timeline.drain(false)));
    }

    @Test
    public void clearInvalidatesEverything() {
        SoundCueTimeline<String> timeline = new SoundCueTimeline<>();
        timeline.schedule(1, false, 0, "event");
        SoundCueTimeline.Cue<String> inFlight = timeline.drain(false).get(0);
        timeline.schedule(1, true, 1, "pending");
        timeline.clear();
        assertFalse(timeline.current(inFlight));
        assertEquals(List.of(), payloads(timeline.advance(false)));
        timeline.schedule(1, false, 0, "fresh");
        assertTrue(timeline.current(timeline.drain(false).get(0)));
    }
}
