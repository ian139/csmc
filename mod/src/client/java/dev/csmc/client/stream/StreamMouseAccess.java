package dev.csmc.client.stream;

public interface StreamMouseAccess {
    void csmc$injectDelta(double dx, double dy);
    void csmc$injectMoveAbs(long window, double x, double y);
    void csmc$injectButton(long window, int button, int action, int mods);
    void csmc$injectScroll(long window, double dx, double dy);
}
