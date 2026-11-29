package dev.csmc.client.stream;

import java.util.UUID;

public interface StreamMinecraftAccess {
    void csmc$connectAs(String username, UUID uuid, String serverAddr);
    void csmc$disconnectToStandby();
}
