# CSMC Native Cloud Stream

Multi-player low-latency browser streaming for real **Fabric 1.21.1 + Sodium + CSMC** clients on Apple Silicon macOS.

## Architecture
- **In-Process Mod Bridge (`mod/src/client/java/dev/csmc/client/stream/`)**: Dormant unless launched with `-Dcsmc.streamPort=<port>`.
  - Direct OpenGL framebuffer capture (`glReadPixels`) into a 2-slot POSIX `mmap` shared-memory buffer (zero heap allocation, zero Screen Recording TCC permission).
  - Isolated per-player 48 kHz stereo audio via LWJGL `ALC_SOFT_loopback` (zero bleed to host speakers or other players).
  - Isolated per-player mouse/keyboard injection directly into `MouseHandler`, `KeyboardHandler`, and `InputConstants` (zero global cursor stealing across concurrent players).
  - 5 FPS idle warm standby mode with instant `PKT_CONNECT` / `PKT_DISCONNECT` recycling.
- **Hardware VideoToolbox Encoder (`native/vt-h264-enc.swift`)**: Zero-copy `mmap` → Accelerate SIMD vertical flip → real-time Main Profile H.264 (CABAC, zero B-frames, immediate per-frame flush).
- **Multi-Session Orchestrator (`server.mjs`)**: Maintains a pre-warmed standby pool (`MAX_SESSIONS=5`, `WARM_POOL_SIZE=5`), runs both HTTP (`:3000`) and HTTPS (`:3443`, unlocking zero-buffer browser WebCodecs + AudioWorklet).

## Setup (Apple Silicon macOS)
```bash
# 1. Build the CSMC Fabric mod JAR (includes the in-process stream bridge)
cd ../mod && ./gradlew remapJar

# 2. Compile the hardware VideoToolbox H.264 encoder & install Node deps
cd ../stream
swiftc -O native/vt-h264-enc.swift -o vt-h264-enc \
  -framework VideoToolbox -framework CoreMedia -framework CoreVideo -framework Accelerate
npm install

# 3. Bootstrap standalone Fabric 1.21.1 client runtime (libraries + assets)
npm run bootstrap
# Copy csmc-0.1.0.jar, fabric-api, and sodium into ~/csmc-server/client-runtime/mods/

# 4. (Recommended) Provision a Tailscale TLS cert for WebCodecs low-latency HTTPS
tailscale cert --cert-file ~/csmc-server/certs/studio.crt \
  --key-file ~/csmc-server/certs/studio.key <your-host>.ts.net

# 5. Start the streaming server
npm start
```

## Benchmark
```bash
node scripts/bench.mjs 127.0.0.1:3000 5 15
```
