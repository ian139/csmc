import Foundation
import CoreVideo
import CoreMedia
import VideoToolbox
import Accelerate
import IOSurface

// Ultra-low-latency Zero-Copy GPU IOSurface + Dual/10-bit Codec (HEVC Main10 / HEVC Main / H.264 Main)
// Apple Silicon VideoToolbox encoder with live Adaptive Bitrate (ABR).
// - Primary: Zero-copy IOSurface GPU-to-GPU input (zero glReadPixels, zero CPU copies, hardware-flipped)
// - Fallback: POSIX mmap shared-memory BGRA input + Accelerate SIMD vertical flip
// - Direct Unix Domain Socket single-syscall output straight to Node.js
// - Infinite GOP (zero periodic keyframe bursts; on-demand IDR on connect/error)
// - Fast 256-sample static-frame skip (~2us)
// - Dynamic live bitrate updates without resetting the encoder session
//
// Usage: vt-h264-enc <width> <height> <fps> <bitrate> <iosurface:id0,id1 | shmPath> [unixSockPath]
// Stdin:  20B trigger: [4B slot][4B flags (bit0=key, bit1=hevc, bit2=hevc10)][4B echoSeq][2B capUs][2B waitUs][4B bitrateBps]
// Output: framed [4B wsFrameLen][1B type=0x01][1B flags (bit0=key, bit1=hevc, bit2=hevc10)][4B echoSeq][2B capUs][2B encUs][2B waitUs][Annex-B NALs]

let args = CommandLine.arguments
guard args.count >= 6,
      let width = Int(args[1]),
      let height = Int(args[2]),
      let fps = Int(args[3]),
      let initialBitrate = Int(args[4]),
      width > 0, height > 0 else {
    FileHandle.standardError.write("Usage: vt-h264-enc <width> <height> <fps> <bitrate> <iosurface:id0,id1|shmPath> [unixSockPath]\n".data(using: .utf8)!)
    exit(1)
}
let sourceArg = args[5]
let unixSockPath = args.count >= 7 && !args[6].isEmpty ? args[6] : nil
let frameBytes = width * height * 4

var useIoSurface = false
var ioSurfaces: [IOSurfaceRef] = []
var ioPixelBuffers: [CVPixelBuffer] = []
var shmBaseOpt: UnsafeMutableRawPointer? = nil
var shmBytes = frameBytes * 2

if sourceArg.hasPrefix("iosurface:") {
    let idParts = sourceArg.dropFirst("iosurface:".count).split(separator: ",")
    guard idParts.count == 2,
          let id0 = UInt32(idParts[0]),
          let id1 = UInt32(idParts[1]),
          let s0 = IOSurfaceLookup(id0),
          let s1 = IOSurfaceLookup(id1) else {
        FileHandle.standardError.write("Failed to lookup IOSurfaces from \(sourceArg)\n".data(using: .utf8)!)
        exit(2)
    }
    for s in [s0, s1] {
        var pbUnmanaged: Unmanaged<CVPixelBuffer>?
        let st = CVPixelBufferCreateWithIOSurface(kCFAllocatorDefault, s, nil, &pbUnmanaged)
        guard st == kCVReturnSuccess, let pb = pbUnmanaged?.takeRetainedValue() else {
            FileHandle.standardError.write("CVPixelBufferCreateWithIOSurface failed: \(st)\n".data(using: .utf8)!)
            exit(3)
        }
        ioSurfaces.append(s)
        ioPixelBuffers.append(pb)
    }
    useIoSurface = true
} else {
    let shmFD = open(sourceArg, O_RDONLY)
    guard shmFD >= 0 else {
        FileHandle.standardError.write("Failed to open shm file \(sourceArg)\n".data(using: .utf8)!)
        exit(2)
    }
    let shmRaw = mmap(nil, shmBytes, PROT_READ, MAP_SHARED, shmFD, 0)
    close(shmFD)
    guard shmRaw != MAP_FAILED, let base = shmRaw else {
        FileHandle.standardError.write("Failed to mmap shm file \(sourceArg)\n".data(using: .utf8)!)
        exit(3)
    }
    shmBaseOpt = base
}
defer {
    if let base = shmBaseOpt { munmap(base, shmBytes) }
}

func connectUnixSocket(_ path: String) -> Int32 {
    for _ in 0..<50 {
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        if fd < 0 { usleep(50_000); continue }
        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let bytes = Array(path.utf8)
        if bytes.count >= MemoryLayout.size(ofValue: addr.sun_path) {
            close(fd)
            return -1
        }
        withUnsafeMutablePointer(to: &addr.sun_path) { ptr in
            ptr.withMemoryRebound(to: UInt8.self, capacity: bytes.count + 1) { dst in
                for i in 0..<bytes.count { dst[i] = bytes[i] }
                dst[bytes.count] = 0
            }
        }
        let len = socklen_t(MemoryLayout<sockaddr_un>.size)
        let res = withUnsafePointer(to: &addr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in
                Darwin.connect(fd, sa, len)
            }
        }
        if res == 0 {
            var sndBuf: Int32 = 512 * 1024
            setsockopt(fd, SOL_SOCKET, SO_SNDBUF, &sndBuf, socklen_t(MemoryLayout<Int32>.size))
            return fd
        }
        close(fd)
        usleep(40_000)
    }
    return -1
}

let useUnixSock = unixSockPath != nil
var outFD: Int32 = STDOUT_FILENO
if let sockPath = unixSockPath {
    let fd = connectUnixSocket(sockPath)
    if fd >= 0 {
        outFD = fd
    } else {
        FileHandle.standardError.write("Failed to connect unix socket \(sockPath)\n".data(using: .utf8)!)
        exit(6)
    }
}

let stdinFD = STDIN_FILENO
let writeLock = NSLock()
let startCode: [UInt8] = [0x00, 0x00, 0x00, 0x01]

var curEchoSeq: UInt32 = 0
var curCaptureUs: UInt16 = 0
var curInputWaitUs: UInt16 = 0
var curEncStartNs: UInt64 = 0
var curCodecMode: Int = 0 // 0=H.264, 1=HEVC8, 2=HEVC10

func writeAll(_ fd: Int32, _ ptr: UnsafeRawPointer, _ count: Int) -> Bool {
    var written = 0
    while written < count {
        let n = Darwin.write(fd, ptr.advanced(by: written), count - written)
        if n <= 0 {
            if errno == EINTR { continue }
            return false
        }
        written += n
    }
    return true
}

func readAll(_ fd: Int32, _ ptr: UnsafeMutableRawPointer, _ count: Int) -> Bool {
    var got = 0
    while got < count {
        let n = Darwin.read(fd, ptr.advanced(by: got), count - got)
        if n == 0 { return false }
        if n < 0 {
            if errno == EINTR { continue }
            return false
        }
        got += n
    }
    return true
}

let outputCallback: VTCompressionOutputCallback = { _, _, status, _, sampleBuffer in
    guard status == noErr, let sbuf = sampleBuffer else { return }

    var isKeyframe = true
    if let attachments = CMSampleBufferGetSampleAttachmentsArray(sbuf, createIfNecessary: false) as? [[CFString: Any]],
       let first = attachments.first,
       let notSync = first[kCMSampleAttachmentKey_NotSync] as? Bool {
        isKeyframe = !notSync
    }

    var annexB = Data()
    annexB.reserveCapacity(65536)

    let isHevc = curCodecMode >= 1
    if isKeyframe, let fmtDesc = CMSampleBufferGetFormatDescription(sbuf) {
        var paramCount = 0
        if isHevc {
            CMVideoFormatDescriptionGetHEVCParameterSetAtIndex(fmtDesc, parameterSetIndex: 0, parameterSetPointerOut: nil, parameterSetSizeOut: nil, parameterSetCountOut: &paramCount, nalUnitHeaderLengthOut: nil)
            for i in 0..<paramCount {
                var pPtr: UnsafePointer<UInt8>?
                var pSize: Int = 0
                if CMVideoFormatDescriptionGetHEVCParameterSetAtIndex(fmtDesc, parameterSetIndex: i, parameterSetPointerOut: &pPtr, parameterSetSizeOut: &pSize, parameterSetCountOut: nil, nalUnitHeaderLengthOut: nil) == noErr,
                   let ptr = pPtr, pSize > 0 {
                    annexB.append(contentsOf: startCode)
                    annexB.append(ptr, count: pSize)
                }
            }
        } else {
            CMVideoFormatDescriptionGetH264ParameterSetAtIndex(fmtDesc, parameterSetIndex: 0, parameterSetPointerOut: nil, parameterSetSizeOut: nil, parameterSetCountOut: &paramCount, nalUnitHeaderLengthOut: nil)
            for i in 0..<paramCount {
                var pPtr: UnsafePointer<UInt8>?
                var pSize: Int = 0
                if CMVideoFormatDescriptionGetH264ParameterSetAtIndex(fmtDesc, parameterSetIndex: i, parameterSetPointerOut: &pPtr, parameterSetSizeOut: &pSize, parameterSetCountOut: nil, nalUnitHeaderLengthOut: nil) == noErr,
                   let ptr = pPtr, pSize > 0 {
                    annexB.append(contentsOf: startCode)
                    annexB.append(ptr, count: pSize)
                }
            }
        }
    }

    guard let blockBuf = CMSampleBufferGetDataBuffer(sbuf) else { return }
    var totalLen = 0
    var dataPtr: UnsafeMutablePointer<Int8>?
    guard CMBlockBufferGetDataPointer(blockBuf, atOffset: 0, lengthAtOffsetOut: nil, totalLengthOut: &totalLen, dataPointerOut: &dataPtr) == kCMBlockBufferNoErr,
          let raw = dataPtr else { return }

    var offset = 0
    let bytes = UnsafeRawPointer(raw).assumingMemoryBound(to: UInt8.self)
    while offset + 4 <= totalLen {
        let nalLen = (Int(bytes[offset]) << 24) |
                     (Int(bytes[offset + 1]) << 16) |
                     (Int(bytes[offset + 2]) << 8) |
                     Int(bytes[offset + 3])
        offset += 4
        if nalLen <= 0 || offset + nalLen > totalLen { break }
        annexB.append(contentsOf: startCode)
        annexB.append(bytes.advanced(by: offset), count: nalLen)
        offset += nalLen
    }

    if annexB.isEmpty { return }

    let encUs = UInt16(min(65535, (DispatchTime.now().uptimeNanoseconds &- curEncStartNs) / 1000))
    let pktFlags: UInt8 = (isKeyframe ? 1 : 0) | (isHevc ? 2 : 0) | (curCodecMode == 2 ? 4 : 0)

    if useUnixSock {
        let wsFrameLen = UInt32(12 + annexB.count)
        var pkt = Data(capacity: 16 + annexB.count)
        let hdr: [UInt8] = [
            UInt8((wsFrameLen >> 24) & 0xFF),
            UInt8((wsFrameLen >> 16) & 0xFF),
            UInt8((wsFrameLen >> 8) & 0xFF),
            UInt8(wsFrameLen & 0xFF),
            0x01,
            pktFlags,
            UInt8((curEchoSeq >> 24) & 0xFF),
            UInt8((curEchoSeq >> 16) & 0xFF),
            UInt8((curEchoSeq >> 8) & 0xFF),
            UInt8(curEchoSeq & 0xFF),
            UInt8((curCaptureUs >> 8) & 0xFF),
            UInt8(curCaptureUs & 0xFF),
            UInt8((encUs >> 8) & 0xFF),
            UInt8(encUs & 0xFF),
            UInt8((curInputWaitUs >> 8) & 0xFF),
            UInt8(curInputWaitUs & 0xFF),
        ]
        pkt.append(contentsOf: hdr)
        pkt.append(annexB)

        writeLock.lock()
        let ok = pkt.withUnsafeBytes { writeAll(outFD, $0.baseAddress!, pkt.count) }
        writeLock.unlock()
        if !ok { exit(0) }
    } else {
        let len = UInt32(annexB.count)
        var pkt = Data(capacity: 15 + annexB.count)
        let hdr: [UInt8] = [
            pktFlags,
            UInt8((curEchoSeq >> 24) & 0xFF),
            UInt8((curEchoSeq >> 16) & 0xFF),
            UInt8((curEchoSeq >> 8) & 0xFF),
            UInt8(curEchoSeq & 0xFF),
            UInt8((curCaptureUs >> 8) & 0xFF),
            UInt8(curCaptureUs & 0xFF),
            UInt8((encUs >> 8) & 0xFF),
            UInt8(encUs & 0xFF),
            UInt8((curInputWaitUs >> 8) & 0xFF),
            UInt8(curInputWaitUs & 0xFF),
            UInt8((len >> 24) & 0xFF),
            UInt8((len >> 16) & 0xFF),
            UInt8((len >> 8) & 0xFF),
            UInt8(len & 0xFF),
        ]
        pkt.append(contentsOf: hdr)
        pkt.append(annexB)

        writeLock.lock()
        let ok = pkt.withUnsafeBytes { writeAll(outFD, $0.baseAddress!, pkt.count) }
        writeLock.unlock()
        if !ok { exit(0) }
    }
}

func applyBitrate(_ sess: VTCompressionSession, bps: Int, codecMode: Int) {
    // HEVC achieves superior visual sharpness at ~80% of equivalent H.264 bitrate
    let target = codecMode >= 1 ? max(1_400_000, Int(Double(bps) * 0.82)) : max(1_500_000, bps)
    VTSessionSetProperty(sess, key: kVTCompressionPropertyKey_AverageBitRate, value: NSNumber(value: target))
    VTSessionSetProperty(sess, key: kVTCompressionPropertyKey_DataRateLimits, value: [NSNumber(value: Int(Double(target) * 1.40 / 8.0)), NSNumber(value: 1)] as CFArray)
}

func createSession(codecMode: Int, bitrateBps: Int) -> VTCompressionSession? {
    var s: VTCompressionSession?
    let codec: CMVideoCodecType = codecMode >= 1 ? kCMVideoCodecType_HEVC : kCMVideoCodecType_H264
    let st = VTCompressionSessionCreate(
        allocator: kCFAllocatorDefault,
        width: Int32(width),
        height: Int32(height),
        codecType: codec,
        encoderSpecification: nil,
        imageBufferAttributes: nil,
        compressedDataAllocator: nil,
        outputCallback: outputCallback,
        refcon: nil,
        compressionSessionOut: &s
    )
    guard st == noErr, let sess = s else { return nil }
    VTSessionSetProperty(sess, key: kVTCompressionPropertyKey_RealTime, value: kCFBooleanTrue)
    if #available(macOS 11.0, *) {
        VTSessionSetProperty(sess, key: kVTCompressionPropertyKey_PrioritizeEncodingSpeedOverQuality, value: kCFBooleanTrue)
    }
    let profile: CFString
    if codecMode == 2 {
        profile = kVTProfileLevel_HEVC_Main10_AutoLevel
    } else if codecMode == 1 {
        profile = kVTProfileLevel_HEVC_Main_AutoLevel
    } else {
        profile = kVTProfileLevel_H264_Main_AutoLevel
    }
    VTSessionSetProperty(sess, key: kVTCompressionPropertyKey_ProfileLevel, value: profile)
    VTSessionSetProperty(sess, key: kVTCompressionPropertyKey_AllowFrameReordering, value: kCFBooleanFalse)
    VTSessionSetProperty(sess, key: kVTCompressionPropertyKey_MaxFrameDelayCount, value: NSNumber(value: 0))
    VTSessionSetProperty(sess, key: kVTCompressionPropertyKey_ExpectedFrameRate, value: NSNumber(value: fps))
    // Infinite GOP: zero periodic keyframe burst spikes (IDR sent on demand via forceKey)
    VTSessionSetProperty(sess, key: kVTCompressionPropertyKey_MaxKeyFrameInterval, value: NSNumber(value: 0))
    VTSessionSetProperty(sess, key: kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration, value: NSNumber(value: 0))
    applyBitrate(sess, bps: bitrateBps, codecMode: codecMode)
    VTCompressionSessionPrepareToEncodeFrames(sess)
    return sess
}

var activeSession: VTCompressionSession? = nil
var activeCodecMode: Int = -1
var activeBitrateBps: Int = initialBitrate

var pixelBufferPool: CVPixelBufferPool? = nil
if !useIoSurface {
    let poolAttrs: [CFString: Any] = [kCVPixelBufferPoolMinimumBufferCountKey: 3]
    let pbAttrs: [CFString: Any] = [
        kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_32BGRA,
        kCVPixelBufferWidthKey: width,
        kCVPixelBufferHeightKey: height,
        kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary
    ]
    CVPixelBufferPoolCreate(kCFAllocatorDefault, poolAttrs as CFDictionary, pbAttrs as CFDictionary, &pixelBufferPool)
}

@inline(__always)
func fastFrameHash(_ base: UnsafeRawPointer, byteCount: Int) -> UInt64 {
    let words = base.assumingMemoryBound(to: UInt64.self)
    let wordCount = byteCount >> 3
    let stride = max(1, wordCount >> 8) // ~256 64-bit samples (~2 microseconds)
    var h: UInt64 = 14695981039346656037
    var i = 0
    while i < wordCount {
        h ^= words[i]
        h = h &* 1099511628211
        i += stride
    }
    return h
}

var trigger = [UInt8](repeating: 0, count: 20)
let startUptimeNs = DispatchTime.now().uptimeNanoseconds
let frameDuration = CMTime(value: 1, timescale: CMTimeScale(fps))
var lastFrameHash: UInt64 = 0
var lastSentNs: UInt64 = 0

while true {
    if !trigger.withUnsafeMutableBytes({ readAll(stdinFD, $0.baseAddress!, 20) }) { break }

    let slot = Int((UInt32(trigger[0]) << 24) | (UInt32(trigger[1]) << 16) | (UInt32(trigger[2]) << 8) | UInt32(trigger[3]))
    let flags = (UInt32(trigger[4]) << 24) | (UInt32(trigger[5]) << 16) | (UInt32(trigger[6]) << 8) | UInt32(trigger[7])
    curEchoSeq = (UInt32(trigger[8]) << 24) | (UInt32(trigger[9]) << 16) | (UInt32(trigger[10]) << 8) | UInt32(trigger[11])
    curCaptureUs = (UInt16(trigger[12]) << 8) | UInt16(trigger[13])
    curInputWaitUs = (UInt16(trigger[14]) << 8) | UInt16(trigger[15])
    let reqBitrate = Int((UInt32(trigger[16]) << 24) | (UInt32(trigger[17]) << 16) | (UInt32(trigger[18]) << 8) | UInt32(trigger[19]))
    guard slot == 0 || slot == 1 else { continue }

    let wantCodecMode: Int = (flags & 4) != 0 ? 2 : ((flags & 2) != 0 ? 1 : 0)
    var forceKey = (flags & 1) != 0
    let desiredBps = reqBitrate >= 1_000_000 ? reqBitrate : initialBitrate

    if activeSession == nil || activeCodecMode != wantCodecMode {
        if let old = activeSession {
            VTCompressionSessionInvalidate(old)
        }
        activeCodecMode = wantCodecMode
        activeBitrateBps = desiredBps
        activeSession = createSession(codecMode: wantCodecMode, bitrateBps: desiredBps)
        forceKey = true
        lastFrameHash = 0
    } else if let sess = activeSession, abs(desiredBps - activeBitrateBps) >= 100_000 {
        activeBitrateBps = desiredBps
        applyBitrate(sess, bps: desiredBps, codecMode: activeCodecMode)
    }
    guard let session = activeSession else { continue }
    curCodecMode = activeCodecMode

    let nowNs = DispatchTime.now().uptimeNanoseconds
    let pb: CVPixelBuffer

    if useIoSurface {
        let surf = ioSurfaces[slot]
        IOSurfaceLock(surf, .readOnly, nil)
        let h = fastFrameHash(IOSurfaceGetBaseAddress(surf), byteCount: IOSurfaceGetAllocSize(surf))
        IOSurfaceUnlock(surf, .readOnly, nil)
        if !forceKey && curEchoSeq == 0 && h == lastFrameHash && (nowNs &- lastSentNs) < 250_000_000 {
            continue
        }
        lastFrameHash = h
        lastSentNs = nowNs
        curEncStartNs = nowNs
        pb = ioPixelBuffers[slot]
    } else {
        guard let shmBase = shmBaseOpt, let pool = pixelBufferPool else { continue }
        let srcPtr = shmBase.advanced(by: slot * frameBytes)
        let h = fastFrameHash(srcPtr, byteCount: frameBytes)
        if !forceKey && curEchoSeq == 0 && h == lastFrameHash && (nowNs &- lastSentNs) < 250_000_000 {
            continue
        }
        lastFrameHash = h
        lastSentNs = nowNs
        curEncStartNs = nowNs

        var pbOpt: CVPixelBuffer?
        if CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, pool, &pbOpt) != kCVReturnSuccess || pbOpt == nil {
            continue
        }
        pb = pbOpt!
        CVPixelBufferLockBaseAddress(pb, [])
        if let dstBase = CVPixelBufferGetBaseAddress(pb) {
            let dstStride = CVPixelBufferGetBytesPerRow(pb)
            var srcImg = vImage_Buffer(data: srcPtr, height: vImagePixelCount(height), width: vImagePixelCount(width), rowBytes: width * 4)
            var dstImg = vImage_Buffer(data: dstBase, height: vImagePixelCount(height), width: vImagePixelCount(width), rowBytes: dstStride)
            vImageVerticalReflect_ARGB8888(&srcImg, &dstImg, 0)
        }
        CVPixelBufferUnlockBaseAddress(pb, [])
    }

    let elapsedNs = Int64(nowNs &- startUptimeNs)
    let pts = CMTime(value: elapsedNs, timescale: 1_000_000_000)

    let frameProps: CFDictionary? = forceKey
        ? ([kVTEncodeFrameOptionKey_ForceKeyFrame: kCFBooleanTrue] as CFDictionary)
        : nil

    VTCompressionSessionEncodeFrame(
        session,
        imageBuffer: pb,
        presentationTimeStamp: pts,
        duration: frameDuration,
        frameProperties: frameProps,
        sourceFrameRefcon: nil,
        infoFlagsOut: nil
    )
    VTCompressionSessionCompleteFrames(session, untilPresentationTimeStamp: pts)
}

if let s = activeSession {
    VTCompressionSessionCompleteFrames(s, untilPresentationTimeStamp: .invalid)
    VTCompressionSessionInvalidate(s)
}
if useUnixSock { close(outFD) }
