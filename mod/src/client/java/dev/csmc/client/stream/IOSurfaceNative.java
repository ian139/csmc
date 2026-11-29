package dev.csmc.client.stream;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.File;

/**
 * Optional macOS native JNI bridge for zero-copy GPU IOSurface capture.
 * Loaded only when -Dcsmc.ioSurfaceLib points to libcsmc-iosurface.dylib.
 */
public final class IOSurfaceNative {
    private static final Logger LOGGER = LoggerFactory.getLogger("csmc-stream");
    private static volatile boolean loaded = false;
    private static volatile boolean attempted = false;

    private IOSurfaceNative() {}

    public static synchronized boolean ensureLoaded(String libPath) {
        if (attempted) return loaded;
        attempted = true;
        if (libPath == null || libPath.isEmpty()) return false;
        File f = new File(libPath);
        if (!f.isFile()) return false;
        try {
            System.load(f.getAbsolutePath());
            loaded = true;
            LOGGER.info("Loaded zero-copy macOS IOSurface native bridge: {}", f.getAbsolutePath());
        } catch (Throwable t) {
            LOGGER.warn("Failed to load IOSurface native bridge ({}): {}", libPath, t.getMessage());
            loaded = false;
        }
        return loaded;
    }

    public static boolean isLoaded() {
        return loaded;
    }

    public static native long createAndBind(int width, int height, int glTexRectId);

    public static native int getSurfaceId(long surfPtr);

    public static native void destroy(long surfPtr);
}
