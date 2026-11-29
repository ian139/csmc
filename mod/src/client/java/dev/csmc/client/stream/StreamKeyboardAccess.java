package dev.csmc.client.stream;

public interface StreamKeyboardAccess {
    void csmc$injectKey(long window, int key, int scancode, int action, int mods);
    void csmc$injectChar(long window, int codepoint, int mods);
}
