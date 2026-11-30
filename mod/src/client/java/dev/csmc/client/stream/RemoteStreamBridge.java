package dev.csmc.client.stream;

import com.mojang.blaze3d.platform.Window;
import net.minecraft.client.Minecraft;
import org.lwjgl.BufferUtils;
import org.lwjgl.openal.SOFTLoopback;
import org.lwjgl.opengl.GL11;
import org.lwjgl.opengl.GL12;
import org.lwjgl.opengl.GL15;
import org.lwjgl.opengl.GL21;
import org.lwjgl.opengl.GL30;
import org.lwjgl.opengl.GL31;
import org.lwjgl.opengl.GL32;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.EOFException;
import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.MappedByteBuffer;
import java.nio.ShortBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * High-efficiency in-process multi-seat browser streaming bridge for CSMC Fabric 1.21.1 clients.
 * Completely dormant unless launched with -Dcsmc.streamPort=<port>.
 *
 * Optimizations:
 * - Zero-allocation triple-buffered OpenGL PBOs -> POSIX mmap shared memory -> Apple VideoToolbox H.264
 * - 5 FPS ultra-low-CPU warm standby mode + instant in-process PKT_CONNECT / PKT_DISCONNECT recycling
 * - 48 kHz stereo OpenAL Soft loopback audio (zero host bleed, zero inter-player bleed)
 * - Direct MouseHandler / KeyboardHandler / InputConstants injection (zero global cursor stealing)
 */
public final class RemoteStreamBridge {
    private static final Logger LOGGER = LoggerFactory.getLogger("csmc-stream");

    // Client -> Orchestrator packet types
    private static final byte PKT_VIDEO_H264 = 0x01;
    private static final byte PKT_AUDIO_PCM  = 0x02;
    private static final byte PKT_CURSOR     = 0x03;
    private static final byte PKT_READY      = 0x04;

    // Orchestrator -> Client packet types
    private static final byte PKT_MOUSE_DELTA   = 0x10;
    private static final byte PKT_MOUSE_ABS     = 0x11;
    private static final byte PKT_MOUSE_BTN     = 0x12;
    private static final byte PKT_MOUSE_SCROLL  = 0x13;
    private static final byte PKT_KEY           = 0x14;
    private static final byte PKT_CHAR          = 0x15;
    private static final byte PKT_KEYFRAME      = 0x16;
    private static final byte PKT_RELEASE_ALL   = 0x17;
    private static final byte PKT_GRAB_MOUSE    = 0x18;
    private static final byte PKT_CONNECT       = 0x19;
    private static final byte PKT_DISCONNECT    = 0x1A;
    private static final byte PKT_SET_ACTIVE    = 0x1B;
    private static final byte PKT_INPUT_PROBE   = 0x1C;
    private static final byte PKT_SET_CODEC     = 0x1D;
    private static final byte PKT_SET_BITRATE   = 0x1E;

    private static final int STREAM_PORT = Integer.getInteger("csmc.streamPort", 0);
    private static final String ENCODER_BIN = System.getProperty("csmc.encoderBin", "");
    private static final String IOSURFACE_LIB = System.getProperty("csmc.ioSurfaceLib", "");
    private static final String VIDEO_SOCK_PATH = System.getProperty("csmc.videoSock", "");
    private static final String AUDIO_ENCODER_BIN = System.getProperty("csmc.audioEncoderBin", "");
    private static final int AUDIO_BITRATE = Math.max(24_000, Integer.getInteger("csmc.audioBitrate", 64_000));
    private static final int TARGET_FPS = Math.max(15, Math.min(120, Integer.getInteger("csmc.streamFps", 60)));
    private static final int TARGET_BITRATE = Math.max(1_000_000, Integer.getInteger("csmc.streamBitrate", 4_500_000));
    private static final long TARGET_FRAME_INTERVAL_NS = 1_000_000_000L / TARGET_FPS;
    private static long nextFrameDeadlineNs = 0L;
    private static boolean swapIntervalCleared = false;

    private static final AtomicBoolean STARTED = new AtomicBoolean(false);
    private static final ThreadLocal<Boolean> INJECTING = ThreadLocal.withInitial(() -> Boolean.FALSE);
    private static final Set<Integer> REMOTE_KEYS_DOWN = ConcurrentHashMap.newKeySet();
    private static final ConcurrentLinkedQueue<Runnable> INPUT_QUEUE = new ConcurrentLinkedQueue<>();

    private static final Object WRITE_LOCK = new Object();
    private static volatile DataOutputStream clientOut;
    private static volatile boolean sessionActive = false;
    private static volatile int codecMode = 0; // 0 = H.264, 1 = HEVC 8-bit, 2 = HEVC 10-bit (Main10)
    private static volatile int dynamicBitrateBps = TARGET_BITRATE;
    private static volatile boolean cursorLockedState = false;
    private static final AtomicBoolean FORCE_KEYFRAME = new AtomicBoolean(true);

    // Zero-copy macOS IOSurface double-buffered FBOs (primary) + POSIX mmap fallback
    private static boolean useIoSurface = false;
    private static final long[] ioSurfacePtrs = new long[2];
    private static final int[] ioSurfaceIds = new int[2];
    private static final int[] ioTextures = new int[2];
    private static final int[] ioFbos = new int[2];
    private static int shmWriteSlot = 0;

    private static File shmFile = null;
    private static RandomAccessFile shmRaf = null;
    private static MappedByteBuffer shmMap = null;
    private static ByteBuffer[] shmSlots = null;

    // Encoder subprocess state + per-frame latency telemetry
    private static final Object FRAME_SIGNAL = new Object();
    private static volatile int pendingSlot = -1;
    private static volatile int pendingSeq = 0;
    private static volatile int pendingCaptureUs = 0;
    private static volatile int pendingInputWaitUs = 0;
    private static volatile int drainedInputSeq = 0;
    private static volatile long drainedInputRecvNs = 0L;
    private static volatile int lastEchoedSeq = 0;
    private static final AtomicInteger ENC_WIDTH = new AtomicInteger(0);
    private static final AtomicInteger ENC_HEIGHT = new AtomicInteger(0);
    private static volatile Process encoderProcess;
    private static volatile Thread encoderFeedThread;
    private static volatile Thread encoderReadThread;
    private static volatile boolean titleReadySent = false;

    // Audio loopback thread + Opus encoder subprocess state
    private static volatile boolean audioRunning = false;
    private static volatile Thread audioThread;
    private static volatile Process opusProcess;
    private static volatile Thread opusReadThread;

    private RemoteStreamBridge() {}

    public static boolean isEnabled() {
        return STREAM_PORT > 0;
    }

    public static boolean isInjecting() {
        return Boolean.TRUE.equals(INJECTING.get());
    }

    public static boolean isRemoteKeyDown(int key) {
        return REMOTE_KEYS_DOWN.contains(key);
    }

    /** Returns 260 (unlimited, bypassing Minecraft's jittery Thread.sleep pacer in favor of our precision nanosecond pacer) when active, 5 FPS in standby. */
    public static int desiredRenderFps() {
        if (!titleReadySent) return 120;
        return (clientOut != null && sessionActive) ? 260 : 5;
    }

    public static void ensureStarted() {
        if (!isEnabled()) return;
        if (!STARTED.compareAndSet(false, true)) return;

        Runtime.getRuntime().addShutdownHook(new Thread(RemoteStreamBridge::cleanupResources, "csmc-stream-cleanup"));

        Thread serverThread = new Thread(RemoteStreamBridge::runTcpServer, "csmc-stream-tcp");
        serverThread.setDaemon(true);
        serverThread.start();
        LOGGER.info("CSMC remote stream bridge listening on 127.0.0.1:{}", STREAM_PORT);
    }

    private static void cleanupResources() {
        Process p = encoderProcess;
        if (p != null) p.destroyForcibly();
        Process ap = opusProcess;
        if (ap != null) ap.destroyForcibly();
        if (shmRaf != null) {
            try { shmRaf.close(); } catch (IOException ignored) {}
        }
        if (shmFile != null) {
            //noinspection ResultOfMethodCallIgnored
            shmFile.delete();
        }
    }

    private static void runTcpServer() {
        try (ServerSocket ss = new ServerSocket(STREAM_PORT, 2, InetAddress.getByName("127.0.0.1"))) {
            while (!ss.isClosed()) {
                Socket sock = ss.accept();
                sock.setTcpNoDelay(true);
                sock.setSendBufferSize(256 * 1024);
                LOGGER.info("Stream orchestrator connected from {}", sock.getRemoteSocketAddress());
                handleConnection(sock);
            }
        } catch (IOException e) {
            LOGGER.error("CSMC stream TCP server failed on port {}", STREAM_PORT, e);
        }
    }

    private static void handleConnection(Socket sock) {
        try (sock) {
            DataInputStream in = new DataInputStream(new BufferedInputStream(sock.getInputStream(), 65536));
            DataOutputStream out = new DataOutputStream(new BufferedOutputStream(sock.getOutputStream(), 256 * 1024));
            clientOut = out;
            FORCE_KEYFRAME.set(true);

            int w = ENC_WIDTH.get();
            int h = ENC_HEIGHT.get();
            if (w > 0 && h > 0 && titleReadySent) sendReady(w, h);
            sendCursorState(cursorLockedState);

            while (true) {
                byte type;
                try {
                    type = in.readByte();
                } catch (EOFException eof) {
                    break;
                }
                int len = in.readInt();
                if (len < 0 || len > 1024 * 1024) break;
                byte[] payload = len > 0 ? new byte[len] : new byte[0];
                if (len > 0) in.readFully(payload);
                dispatchInbound(type, payload);
            }
        } catch (IOException e) {
            LOGGER.info("Stream orchestrator disconnected: {}", e.getMessage());
        } finally {
            clientOut = null;
            sessionActive = false;
            INPUT_QUEUE.add(RemoteStreamBridge::releaseAllInputsNow);
        }
    }

    private static void dispatchInbound(byte type, byte[] payload) {
        ByteBuffer buf = ByteBuffer.wrap(payload).order(ByteOrder.BIG_ENDIAN);
        switch (type) {
            case PKT_MOUSE_DELTA -> {
                double dx, dy;
                if (payload.length == 4) {
                    dx = buf.getShort() / 16.0;
                    dy = buf.getShort() / 16.0;
                } else if (payload.length >= 16) {
                    dx = buf.getDouble();
                    dy = buf.getDouble();
                } else {
                    return;
                }
                INPUT_QUEUE.add(() -> {
                    Minecraft mc = Minecraft.getInstance();
                    if (mc == null || mc.mouseHandler == null) return;
                    INJECTING.set(Boolean.TRUE);
                    try {
                        ((StreamMouseAccess) mc.mouseHandler).csmc$injectDelta(dx, dy);
                    } finally {
                        INJECTING.set(Boolean.FALSE);
                    }
                });
            }
            case PKT_MOUSE_ABS -> {
                double nx, ny;
                if (payload.length == 4) {
                    nx = (buf.getShort() & 0xFFFF) / 65535.0;
                    ny = (buf.getShort() & 0xFFFF) / 65535.0;
                } else if (payload.length >= 16) {
                    nx = buf.getDouble();
                    ny = buf.getDouble();
                } else {
                    return;
                }
                INPUT_QUEUE.add(() -> {
                    Minecraft mc = Minecraft.getInstance();
                    if (mc == null || mc.mouseHandler == null || mc.getWindow() == null) return;
                    Window win = mc.getWindow();
                    double x = nx * win.getScreenWidth();
                    double y = ny * win.getScreenHeight();
                    INJECTING.set(Boolean.TRUE);
                    try {
                        ((StreamMouseAccess) mc.mouseHandler).csmc$injectMoveAbs(win.getWindow(), x, y);
                    } finally {
                        INJECTING.set(Boolean.FALSE);
                    }
                });
            }
            case PKT_MOUSE_BTN -> {
                int btn, action, mods;
                if (payload.length == 1) {
                    int packed = buf.get() & 0xFF;
                    btn = packed & 7;
                    action = (packed >>> 3) & 1;
                    mods = (packed >>> 4) & 15;
                } else if (payload.length >= 9) {
                    btn = buf.getInt();
                    action = buf.get() & 0xFF;
                    mods = buf.getInt();
                } else {
                    return;
                }
                INPUT_QUEUE.add(() -> {
                    Minecraft mc = Minecraft.getInstance();
                    if (mc == null || mc.mouseHandler == null || mc.getWindow() == null) return;
                    INJECTING.set(Boolean.TRUE);
                    try {
                        ((StreamMouseAccess) mc.mouseHandler).csmc$injectButton(mc.getWindow().getWindow(), btn, action, mods);
                    } finally {
                        INJECTING.set(Boolean.FALSE);
                    }
                });
            }
            case PKT_MOUSE_SCROLL -> {
                double dx, dy;
                if (payload.length == 4) {
                    dx = buf.getShort() / 16.0;
                    dy = buf.getShort() / 16.0;
                } else if (payload.length >= 16) {
                    dx = buf.getDouble();
                    dy = buf.getDouble();
                } else {
                    return;
                }
                INPUT_QUEUE.add(() -> {
                    Minecraft mc = Minecraft.getInstance();
                    if (mc == null || mc.mouseHandler == null || mc.getWindow() == null) return;
                    INJECTING.set(Boolean.TRUE);
                    try {
                        ((StreamMouseAccess) mc.mouseHandler).csmc$injectScroll(mc.getWindow().getWindow(), dx, dy);
                    } finally {
                        INJECTING.set(Boolean.FALSE);
                    }
                });
            }
            case PKT_KEY -> {
                int key, scancode, action, mods;
                if (payload.length == 3) {
                    key = buf.getShort() & 0xFFFF;
                    int packed = buf.get() & 0xFF;
                    scancode = 0;
                    action = packed & 3;
                    mods = (packed >>> 2) & 15;
                } else if (payload.length >= 13) {
                    key = buf.getInt();
                    scancode = buf.getInt();
                    action = buf.get() & 0xFF;
                    mods = buf.getInt();
                } else {
                    return;
                }
                if (action == 1 || action == 2) {
                    REMOTE_KEYS_DOWN.add(key);
                } else {
                    REMOTE_KEYS_DOWN.remove(key);
                }
                INPUT_QUEUE.add(() -> {
                    Minecraft mc = Minecraft.getInstance();
                    if (mc == null || mc.keyboardHandler == null || mc.getWindow() == null) return;
                    INJECTING.set(Boolean.TRUE);
                    try {
                        ((StreamKeyboardAccess) mc.keyboardHandler).csmc$injectKey(mc.getWindow().getWindow(), key, scancode, action, mods);
                    } finally {
                        INJECTING.set(Boolean.FALSE);
                    }
                });
            }
            case PKT_CHAR -> {
                int codepoint, mods;
                if (payload.length == 4) {
                    codepoint = buf.getInt();
                    mods = 0;
                } else if (payload.length >= 8) {
                    codepoint = buf.getInt();
                    mods = buf.getInt();
                } else {
                    return;
                }
                INPUT_QUEUE.add(() -> {
                    Minecraft mc = Minecraft.getInstance();
                    if (mc == null || mc.keyboardHandler == null || mc.getWindow() == null) return;
                    INJECTING.set(Boolean.TRUE);
                    try {
                        ((StreamKeyboardAccess) mc.keyboardHandler).csmc$injectChar(mc.getWindow().getWindow(), codepoint, mods);
                    } finally {
                        INJECTING.set(Boolean.FALSE);
                    }
                });
            }
            case PKT_KEYFRAME -> FORCE_KEYFRAME.set(true);
            case PKT_RELEASE_ALL -> INPUT_QUEUE.add(RemoteStreamBridge::releaseAllInputsNow);
            case PKT_GRAB_MOUSE -> INPUT_QUEUE.add(() -> {
                Minecraft mc = Minecraft.getInstance();
                if (mc != null && mc.mouseHandler != null && mc.screen == null && mc.level != null) {
                    mc.mouseHandler.grabMouse();
                }
            });
            case PKT_SET_ACTIVE -> {
                boolean active = payload.length > 0 && payload[0] != 0;
                sessionActive = active;
                if (active) FORCE_KEYFRAME.set(true);
            }
            case PKT_CONNECT -> {
                // UTF-8 payload: "username\nUUID\nhost:port"
                String[] parts = new String(payload, StandardCharsets.UTF_8).split("\n");
                if (parts.length < 3) return;
                String username = parts[0];
                UUID uuid = UUID.fromString(parts[1]);
                String serverAddr = parts[2];
                sessionActive = true;
                FORCE_KEYFRAME.set(true);
                INPUT_QUEUE.add(() -> {
                    releaseAllInputsNow();
                    Minecraft mc = Minecraft.getInstance();
                    if (mc != null) {
                        ((StreamMinecraftAccess) mc).csmc$connectAs(username, uuid, serverAddr);
                    }
                });
            }
            case PKT_DISCONNECT -> {
                sessionActive = false;
                INPUT_QUEUE.add(() -> {
                    releaseAllInputsNow();
                    Minecraft mc = Minecraft.getInstance();
                    if (mc != null) {
                        ((StreamMinecraftAccess) mc).csmc$disconnectToStandby();
                    }
                });
            }
            case PKT_INPUT_PROBE -> {
                if (payload.length < 4) return;
                final int seq = buf.getInt();
                final long recvNs = System.nanoTime();
                INPUT_QUEUE.add(() -> {
                    drainedInputSeq = seq;
                    drainedInputRecvNs = recvNs;
                });
            }
            case PKT_SET_CODEC -> {
                int m = payload.length > 0 ? (payload[0] & 0xFF) : 0;
                codecMode = (m >= 0 && m <= 2) ? m : 0;
                FORCE_KEYFRAME.set(true);
            }
            case PKT_SET_BITRATE -> {
                if (payload.length >= 4) {
                    int br = buf.getInt();
                    dynamicBitrateBps = Math.max(1_000_000, Math.min(20_000_000, br));
                }
            }
            default -> {}
        }
    }

    private static void releaseAllInputsNow() {
        Minecraft mc = Minecraft.getInstance();
        if (mc == null || mc.getWindow() == null) {
            REMOTE_KEYS_DOWN.clear();
            return;
        }
        long handle = mc.getWindow().getWindow();
        INJECTING.set(Boolean.TRUE);
        try {
            if (mc.keyboardHandler != null) {
                for (Integer key : REMOTE_KEYS_DOWN.toArray(new Integer[0])) {
                    REMOTE_KEYS_DOWN.remove(key);
                    ((StreamKeyboardAccess) mc.keyboardHandler).csmc$injectKey(handle, key, 0, 0, 0);
                }
            }
            if (mc.mouseHandler != null) {
                if (mc.mouseHandler.isLeftPressed()) ((StreamMouseAccess) mc.mouseHandler).csmc$injectButton(handle, 0, 0, 0);
                if (mc.mouseHandler.isRightPressed()) ((StreamMouseAccess) mc.mouseHandler).csmc$injectButton(handle, 1, 0, 0);
                if (mc.mouseHandler.isMiddlePressed()) ((StreamMouseAccess) mc.mouseHandler).csmc$injectButton(handle, 2, 0, 0);
            }
        } finally {
            INJECTING.set(Boolean.FALSE);
        }
    }

    public static void drainInputs() {
        if (!isEnabled()) return;
        Runnable r;
        int guard = 0;
        while (guard++ < 256 && (r = INPUT_QUEUE.poll()) != null) {
            try {
                r.run();
            } catch (Throwable t) {
                LOGGER.warn("Error applying remote input", t);
            }
        }
    }

    public static void notifyCursorLock(boolean locked) {
        cursorLockedState = locked;
        sendCursorState(locked);
    }

    private static void sendCursorState(boolean locked) {
        sendPacket(PKT_CURSOR, new byte[]{(byte) (locked ? 1 : 0)});
    }

    private static void sendReady(int width, int height) {
        ByteBuffer b = ByteBuffer.allocate(8).order(ByteOrder.BIG_ENDIAN);
        b.putInt(width).putInt(height);
        sendPacket(PKT_READY, b.array());
    }

    private static void sendPacket(byte type, byte[] data) {
        DataOutputStream out = clientOut;
        if (out == null) return;
        synchronized (WRITE_LOCK) {
            if (clientOut != out) return;
            try {
                out.writeByte(type);
                out.writeInt(data.length);
                out.write(data);
                out.flush();
            } catch (IOException ignored) {
                clientOut = null;
            }
        }
    }

    private static void sendPacketSlice(byte type, byte[] data, int len) {
        DataOutputStream out = clientOut;
        if (out == null) return;
        synchronized (WRITE_LOCK) {
            if (clientOut != out) return;
            try {
                out.writeByte(type);
                out.writeInt(len);
                out.write(data, 0, len);
                out.flush();
            } catch (IOException ignored) {
                clientOut = null;
            }
        }
    }

    // ---- Zero-Copy Triple-PBO Capture -> POSIX mmap Shared Memory -> Apple VideoToolbox H.264 -

    public static void onEndFrame(int width, int height) {
        if (!isEnabled()) return;
        ensureStarted();

        if (width <= 0 || height <= 0) return;

        if (ENC_WIDTH.get() != width || ENC_HEIGHT.get() != height) {
            ENC_WIDTH.set(width);
            ENC_HEIGHT.set(height);
            initSharedMemoryAndEncoder(width, height);
        }

        if (!titleReadySent) {
            Minecraft mc = Minecraft.getInstance();
            if (mc != null && mc.getOverlay() == null) {
                titleReadySent = true;
                sendReady(width, height);
            }
        }

        // Skip GPU readback & VideoToolbox encoding completely while sitting warm in standby!
        if (clientOut == null || !sessionActive || (!useIoSurface && shmSlots == null)) {
            nextFrameDeadlineNs = 0L;
            return;
        }

        if (!swapIntervalCleared) {
            swapIntervalCleared = true;
            org.lwjgl.glfw.GLFW.glfwSwapInterval(0);
        }

        int slot = shmWriteSlot;
        shmWriteSlot = 1 - slot;
        long t0 = System.nanoTime();
        if (useIoSurface) {
            // Zero-copy GPU-to-GPU blit + hardware vertical flip directly into shared IOSurface!
            int prevReadFbo = GL11.glGetInteger(GL30.GL_READ_FRAMEBUFFER_BINDING);
            int prevDrawFbo = GL11.glGetInteger(GL30.GL_DRAW_FRAMEBUFFER_BINDING);
            GL30.glBindFramebuffer(GL30.GL_READ_FRAMEBUFFER, 0);
            GL30.glBindFramebuffer(GL30.GL_DRAW_FRAMEBUFFER, ioFbos[slot]);
            GL11.glReadBuffer(GL11.GL_BACK);
            GL30.glBlitFramebuffer(0, 0, width, height, 0, height, width, 0, GL11.GL_COLOR_BUFFER_BIT, GL11.GL_NEAREST);
            GL30.glBindFramebuffer(GL30.GL_READ_FRAMEBUFFER, prevReadFbo);
            GL30.glBindFramebuffer(GL30.GL_DRAW_FRAMEBUFFER, prevDrawFbo);
            long fence = GL32.glFenceSync(GL32.GL_SYNC_GPU_COMMANDS_COMPLETE, 0);
            if (fence != 0L) {
                GL32.glClientWaitSync(fence, GL32.GL_SYNC_FLUSH_COMMANDS_BIT, 5_000_000L);
                GL32.glDeleteSync(fence);
            } else {
                GL11.glFlush();
            }
        } else {
            // POSIX mmap fallback
            ByteBuffer dst = shmSlots[slot];
            dst.clear();
            GL11.glReadBuffer(GL11.GL_BACK);
            GL11.glReadPixels(0, 0, width, height, GL12.GL_BGRA, GL12.GL_UNSIGNED_INT_8_8_8_8_REV, dst);
        }
        long t1 = System.nanoTime();

        int captureUs = (int) Math.min(65535L, Math.max(0L, (t1 - t0) / 1000L));
        int echoSeq = drainedInputSeq;
        int inputWaitUs = 0;
        if (echoSeq != 0 && echoSeq != lastEchoedSeq) {
            lastEchoedSeq = echoSeq;
            inputWaitUs = (int) Math.min(65535L, Math.max(0L, (t0 - drainedInputRecvNs) / 1000L));
        } else {
            echoSeq = 0;
        }
        pendingSeq = echoSeq;
        pendingCaptureUs = captureUs;
        pendingInputWaitUs = inputWaitUs;
        pendingSlot = slot;
        synchronized (FRAME_SIGNAL) {
            FRAME_SIGNAL.notify();
        }

        // Precision nanosecond frame pacer AFTER notifying VideoToolbox (encode overlaps sleep!):
        // Eliminates macOS Thread.sleep(1) 25% FPS undershoot and multi-ms frame-pacing jitter.
        long nowEnd = System.nanoTime();
        if (nextFrameDeadlineNs == 0L || nowEnd - nextFrameDeadlineNs > TARGET_FRAME_INTERVAL_NS * 3L) {
            nextFrameDeadlineNs = nowEnd + TARGET_FRAME_INTERVAL_NS;
        } else {
            nextFrameDeadlineNs += TARGET_FRAME_INTERVAL_NS;
        }
        long rem = nextFrameDeadlineNs - nowEnd;
        if (rem > 1_200_000L) {
            java.util.concurrent.locks.LockSupport.parkNanos(rem - 700_000L);
        }
        while (System.nanoTime() < nextFrameDeadlineNs) {
            Thread.onSpinWait();
        }
    }

    private static void releaseIoSurfaces() {
        useIoSurface = false;
        for (int i = 0; i < 2; i++) {
            if (ioFbos[i] != 0) {
                try { GL30.glDeleteFramebuffers(ioFbos[i]); } catch (Throwable ignored) {}
                ioFbos[i] = 0;
            }
            if (ioTextures[i] != 0) {
                try { GL11.glDeleteTextures(ioTextures[i]); } catch (Throwable ignored) {}
                ioTextures[i] = 0;
            }
            if (ioSurfacePtrs[i] != 0L) {
                try { IOSurfaceNative.destroy(ioSurfacePtrs[i]); } catch (Throwable ignored) {}
                ioSurfacePtrs[i] = 0L;
                ioSurfaceIds[i] = 0;
            }
        }
    }

    private static synchronized void initSharedMemoryAndEncoder(int width, int height) {
        if (ENCODER_BIN.isEmpty()) {
            LOGGER.warn("csmc.encoderBin not set; video capture disabled");
            return;
        }
        Process old = encoderProcess;
        if (old != null) old.destroyForcibly();
        releaseIoSurfaces();
        if (shmRaf != null) {
            try { shmRaf.close(); } catch (IOException ignored) {}
        }
        if (shmFile != null) {
            //noinspection ResultOfMethodCallIgnored
            shmFile.delete();
        }
        shmSlots = null;

        try {
            String inputSourceArg = null;

            // Primary path: zero-copy GPU IOSurface double-buffered FBOs (zero glReadPixels, zero CPU copies!)
            if (IOSurfaceNative.ensureLoaded(IOSURFACE_LIB)) {
                int prevDrawFbo = GL11.glGetInteger(GL30.GL_DRAW_FRAMEBUFFER_BINDING);
                boolean ok = true;
                for (int i = 0; i < 2; i++) {
                    int tex = GL11.glGenTextures();
                    long surf = IOSurfaceNative.createAndBind(width, height, tex);
                    int sid = surf != 0L ? IOSurfaceNative.getSurfaceId(surf) : 0;
                    int fbo = GL30.glGenFramebuffers();
                    GL30.glBindFramebuffer(GL30.GL_DRAW_FRAMEBUFFER, fbo);
                    GL30.glFramebufferTexture2D(GL30.GL_DRAW_FRAMEBUFFER, GL30.GL_COLOR_ATTACHMENT0, GL31.GL_TEXTURE_RECTANGLE, tex, 0);
                    int status = GL30.glCheckFramebufferStatus(GL30.GL_DRAW_FRAMEBUFFER);
                    ioTextures[i] = tex;
                    ioSurfacePtrs[i] = surf;
                    ioSurfaceIds[i] = sid;
                    ioFbos[i] = fbo;
                    if (surf == 0L || sid == 0 || status != GL30.GL_FRAMEBUFFER_COMPLETE) {
                        LOGGER.warn("IOSurface FBO slot {} incomplete (surf={}, sid={}, status=0x{})", i, surf, sid, Integer.toHexString(status));
                        ok = false;
                        break;
                    }
                }
                GL30.glBindFramebuffer(GL30.GL_DRAW_FRAMEBUFFER, prevDrawFbo);
                if (ok) {
                    useIoSurface = true;
                    inputSourceArg = "iosurface:" + ioSurfaceIds[0] + "," + ioSurfaceIds[1];
                } else {
                    releaseIoSurfaces();
                }
            }

            // Fallback path: POSIX mmap shared memory
            if (inputSourceArg == null) {
                int frameBytes = width * height * 4;
                shmFile = new File(System.getProperty("java.io.tmpdir", "/tmp"),
                        "csmc-shm-" + STREAM_PORT + "-" + width + "x" + height + ".raw");
                shmRaf = new RandomAccessFile(shmFile, "rw");
                shmRaf.setLength(2L * frameBytes);
                shmMap = shmRaf.getChannel().map(FileChannel.MapMode.READ_WRITE, 0, 2L * frameBytes);
                shmMap.position(0).limit(frameBytes);
                ByteBuffer slot0 = shmMap.slice();
                shmMap.position(frameBytes).limit(2 * frameBytes);
                ByteBuffer slot1 = shmMap.slice();
                shmSlots = new ByteBuffer[]{slot0, slot1};
                inputSourceArg = shmFile.getAbsolutePath();
            }
            shmWriteSlot = 0;

            ProcessBuilder pb = VIDEO_SOCK_PATH.isEmpty()
                    ? new ProcessBuilder(
                            ENCODER_BIN,
                            String.valueOf(width),
                            String.valueOf(height),
                            String.valueOf(TARGET_FPS),
                            String.valueOf(TARGET_BITRATE),
                            inputSourceArg
                    )
                    : new ProcessBuilder(
                            ENCODER_BIN,
                            String.valueOf(width),
                            String.valueOf(height),
                            String.valueOf(TARGET_FPS),
                            String.valueOf(TARGET_BITRATE),
                            inputSourceArg,
                            VIDEO_SOCK_PATH
                    );
            pb.redirectError(ProcessBuilder.Redirect.INHERIT);
            Process proc = pb.start();
            encoderProcess = proc;
            LOGGER.info("Started zero-copy VideoToolbox encoder {}x{}@{}fps ({} bps, src={}, directSock={})",
                    width, height, TARGET_FPS, TARGET_BITRATE, inputSourceArg, !VIDEO_SOCK_PATH.isEmpty());

            // 20-byte trigger writer thread:
            // [4B slot][4B flags (bit0=key, bit1=hevc, bit2=hevc10)][4B echoSeq][2B capUs][2B waitUs][4B bitrateBps]
            encoderFeedThread = new Thread(() -> {
                try (OutputStream os = new BufferedOutputStream(proc.getOutputStream(), 4096)) {
                    byte[] trigger = new byte[20];
                    ByteBuffer tb = ByteBuffer.wrap(trigger).order(ByteOrder.BIG_ENDIAN);
                    while (encoderProcess == proc && proc.isAlive()) {
                        int slot = pendingSlot;
                        if (slot < 0) {
                            synchronized (FRAME_SIGNAL) {
                                FRAME_SIGNAL.wait(50);
                            }
                            continue;
                        }
                        int seq = pendingSeq;
                        int capUs = pendingCaptureUs;
                        int waitUs = pendingInputWaitUs;
                        pendingSlot = -1;
                        int cm = codecMode;
                        int flags = (FORCE_KEYFRAME.getAndSet(false) ? 1 : 0)
                                | (cm >= 1 ? 2 : 0)
                                | (cm == 2 ? 4 : 0);
                        tb.clear();
                        tb.putInt(slot);
                        tb.putInt(flags);
                        tb.putInt(seq);
                        tb.putShort((short) (capUs & 0xFFFF));
                        tb.putShort((short) (waitUs & 0xFFFF));
                        tb.putInt(dynamicBitrateBps);
                        os.write(trigger);
                        os.flush();
                    }
                } catch (Throwable ignored) {
                }
            }, "csmc-vt-feed");
            encoderFeedThread.setDaemon(true);
            encoderFeedThread.start();

            // Only run stdout reader if NOT bypassing Java via direct Unix domain socket
            if (VIDEO_SOCK_PATH.isEmpty()) {
                encoderReadThread = new Thread(() -> {
                    byte[] pktBuf = new byte[128 * 1024];
                    try (DataInputStream dis = new DataInputStream(new BufferedInputStream(proc.getInputStream(), 256 * 1024))) {
                        while (encoderProcess == proc) {
                            byte flags = dis.readByte();
                            int echoSeq = dis.readInt();
                            short capUs = dis.readShort();
                            short encUs = dis.readShort();
                            short waitUs = dis.readShort();
                            int len = dis.readInt();
                            if (len <= 0 || len > 8 * 1024 * 1024) break;
                            int total = len + 11;
                            if (pktBuf.length < total) {
                                pktBuf = new byte[total + 32768];
                            }
                            ByteBuffer hb = ByteBuffer.wrap(pktBuf, 0, 11).order(ByteOrder.BIG_ENDIAN);
                            hb.put(flags).putInt(echoSeq).putShort(capUs).putShort(encUs).putShort(waitUs);
                            dis.readFully(pktBuf, 11, len);
                            if (sessionActive) {
                                sendPacketSlice(PKT_VIDEO_H264, pktBuf, total);
                            }
                        }
                    } catch (Throwable ignored) {
                    }
                }, "csmc-vt-read");
                encoderReadThread.setDaemon(true);
                encoderReadThread.start();
            }
        } catch (IOException e) {
            LOGGER.error("Failed to launch zero-copy VideoToolbox encoder {}", ENCODER_BIN, e);
        }
    }

    // ---- OpenAL Soft Loopback Per-Player Isolated Audio (Apple AudioToolbox Opus + DTX) -------

    public static void startAudioLoopback(long device) {
        if (!isEnabled() || device == 0L) return;
        stopAudioLoopback();
        audioRunning = true;

        // Spawn Apple AudioToolbox Opus encoder if configured (cuts 188 KB/s PCM -> ~8 KB/s Opus, 0 KB/s silent!)
        OutputStream opusInTmp = null;
        if (!AUDIO_ENCODER_BIN.isEmpty() && new File(AUDIO_ENCODER_BIN).canExecute()) {
            try {
                ProcessBuilder pb = new ProcessBuilder(AUDIO_ENCODER_BIN, String.valueOf(AUDIO_BITRATE));
                pb.redirectError(ProcessBuilder.Redirect.INHERIT);
                Process ap = pb.start();
                opusProcess = ap;
                opusInTmp = new BufferedOutputStream(ap.getOutputStream(), 16384);

                opusReadThread = new Thread(() -> {
                    byte[] pktBuf = new byte[4096];
                    try (DataInputStream dis = new DataInputStream(new BufferedInputStream(ap.getInputStream(), 16384))) {
                        while (audioRunning && opusProcess == ap) {
                            int len = dis.readUnsignedShort();
                            if (len <= 0 || len > 4000) break;
                            pktBuf[0] = 0x01; // codec 0x01 = Opus 48kHz stereo 20ms
                            dis.readFully(pktBuf, 1, len);
                            if (clientOut != null && sessionActive) {
                                sendPacketSlice(PKT_AUDIO_PCM, pktBuf, len + 1);
                            }
                        }
                    } catch (Throwable ignored) {}
                }, "csmc-opus-read");
                opusReadThread.setDaemon(true);
                opusReadThread.start();
                LOGGER.info("Started native Apple AudioToolbox Opus encoder ({} bps + DTX)", AUDIO_BITRATE);
            } catch (IOException e) {
                LOGGER.warn("Failed to start Opus encoder, falling back to PCM: {}", e.getMessage());
            }
        }
        final OutputStream opusOut = opusInTmp;

        audioThread = new Thread(() -> {
            final int sampleRate = 48000;
            final int framesPerChunk = 480; // 10ms @ 48kHz (cuts audio framing latency in half!)
            final int samplesPerChunk = framesPerChunk * 2; // stereo
            ShortBuffer shortBuf = BufferUtils.createShortBuffer(samplesPerChunk);
            byte[] rawPcm = new byte[samplesPerChunk * 2];
            byte[] fallbackPacket = new byte[7 + samplesPerChunk * 2];
            ByteBuffer hdr = ByteBuffer.wrap(fallbackPacket).order(ByteOrder.BIG_ENDIAN);
            hdr.put((byte) 0x00); // codec 0x00 = raw PCM fallback
            hdr.putInt(sampleRate);
            hdr.putShort((short) 2);

            int silentStreak = 100; // Start suppressed until audio plays (DTX)
            long nextTickNs = System.nanoTime();
            while (audioRunning) {
                nextTickNs += 10_000_000L;
                try {
                    shortBuf.clear();
                    SOFTLoopback.alcRenderSamplesSOFT(device, shortBuf, framesPerChunk);
                    if (clientOut != null && sessionActive) {
                        int maxAbs = 0;
                        int pOff = 0;
                        for (int i = 0; i < samplesPerChunk; i++) {
                            short s = shortBuf.get(i);
                            int a = s < 0 ? -s : s;
                            if (a > maxAbs) maxAbs = a;
                            rawPcm[pOff++] = (byte) (s & 0xFF);
                            rawPcm[pOff++] = (byte) ((s >>> 8) & 0xFF);
                        }
                        if (maxAbs >= 24) {
                            silentStreak = 0;
                        } else {
                            silentStreak++;
                        }
                        // DTX silence suppression: allow 20 frames (200ms) tail decay, then transmit 0 bytes!
                        if (silentStreak <= 20) {
                            if (opusOut != null) {
                                opusOut.write(rawPcm);
                                opusOut.flush();
                            } else {
                                System.arraycopy(rawPcm, 0, fallbackPacket, 7, rawPcm.length);
                                sendPacket(PKT_AUDIO_PCM, fallbackPacket);
                            }
                        }
                    }
                } catch (Throwable t) {
                    LOGGER.warn("OpenAL loopback pump stopped: {}", t.getMessage());
                    break;
                }
                long sleepNs = nextTickNs - System.nanoTime();
                if (sleepNs > 500_000L) {
                    java.util.concurrent.locks.LockSupport.parkNanos(sleepNs);
                } else if (sleepNs < -100_000_000L) {
                    nextTickNs = System.nanoTime();
                }
            }
        }, "csmc-al-loopback");
        audioThread.setDaemon(true);
        audioThread.start();
        LOGGER.info("Started isolated OpenAL Soft loopback audio (48kHz stereo, opus={})", opusOut != null);
    }

    public static void stopAudioLoopback() {
        audioRunning = false;
        Process ap = opusProcess;
        opusProcess = null;
        if (ap != null) ap.destroyForcibly();
        Thread t = audioThread;
        audioThread = null;
        if (t != null) {
            t.interrupt();
            try {
                t.join(250);
            } catch (InterruptedException ignored) {}
        }
    }
}
