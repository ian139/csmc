import Foundation
import CoreVideo
import CoreMedia
import VideoToolbox
import Accelerate

// Ultra-low-latency Dual-Codec (HEVC H.265 + H.264 Main) Apple Silicon VideoToolbox encoder.
// - Zero-copy POSIX mmap shared-memory BGRA input + Accelerate SIMD vertical flip
// - Direct Unix Domain Socket output straight to Node.js (bypasses Java pipe/TCP double-hop!)
// - Infinite GOP (zero periodic keyframe bursts; on-demand IDR on connect/error)
// - Fast 256-sample static-frame skip (~2us)
//
// Usage: vt-h264-enc <width> <height> <fps> <bitrate> <shmPath> [unixSockPath]
// Stdin:  16B trigger: [4B slot][4B flags (bit0=forceKey, bit1=useHevc)][4B echoSeq][2B captureUs][2B inputWaitUs]
// Output: framed [1B type=0x01][4B payloadLen][1B flags (bit0=isKey, bit1=isHevc)][4B echoSeq][2B capUs][2B encUs][2B waitUs][Annex-B NALs]

let args = CommandLine.arguments
guard args.count >= 6,
      let width = Int(args[1]),
      let height = Int(args[2]),
      let fps = Int(args[3]),
      let baseBitrate = Int(args[4]),
      width > 0, height > 0 else {
    FileHandle.standardError.write("Usage: vt-h264-enc <width> <height> <fps> <bitrate> <shmPath> [unixSockPath]\n".data(using: .utf8)!)
    exit(1)
}
let shmPath = args[5]
let unixSockPath = args.count >= 7 && !args[6].isEmpty ? args[6] : nil
let frameBytes = width * height * 4
let shmBytes = frameBytes * 2

let shmFD = open(shmPath, O_RDONLY)
guard shmFD >= 0 else {
    FileHandle.standardError.write("Failed to open shm file \(shmPath)\n".data(using: .utf8)!)
    exit(2)
}
let shmRaw = mmap(nil, shmBytes, PROT_READ, MAP_SHARED, shmFD, 0)
close(shmFD)
guard shmRaw != MAP_FAILED, let shmBase = shmRaw else {
    FileHandle.standardError.write("Failed to mmap shm file \(shmPath)\n".data(using: .utf8)!)
    exit(3)
}
defer { munmap(shmBase, shmBytes) }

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
            var sndBuf: Int32 = 256 * 1024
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
var curIsHevc: Bool = false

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
    annexB.reserveCapacity(32768)

    if isKeyframe, let fmtDesc = CMSampleBufferGetFormatDescription(sbuf) {
        var paramCount = 0
        if curIsHevc {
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
    let pktFlags: UInt8 = (isKeyframe ? 1 : 0) | (curIsHevc ? 2 : 0)

    if useUnixSock {
        // Zero-copy single-write Node framing: [4B wsFrameLen][1B type=0x01][11B telemetry][annexB]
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
        var hdr = [UInt8](repeating: 0, count: 15)
        hdr[0] = pktFlags
        hdr[1] = UInt8((curEchoSeq >> 24) & 0xFF)
        hdr[2] = UInt8((curEchoSeq >> 16) & 0xFF)
        hdr[3] = UInt8((curEchoSeq >> 8) & 0xFF)
        hdr[4] = UInt8(curEchoSeq & 0xFF)
        hdr[5] = UInt8((curCaptureUs >> 8) & 0xFF)
        hdr[6] = UInt8(curCaptureUs & 0xFF)
        hdr[7] = UInt8((encUs >> 8) & 0xFF)
        hdr[8] = UInt8(encUs & 0xFF)
        hdr[9] = UInt8((curInputWaitUs >> 8) & 0xFF)
        hdr[10] = UInt8(curInputWaitUs & 0xFF)
        let len = UInt32(annexB.count)
        hdr[11] = UInt8((len >> 24) & 0xFF)
        hdr[12] = UInt8((len >> 16) & 0xFF)
        hdr[13] = UInt8((len >> 8) & 0xFF)
        hdr[14] = UInt8(len & 0xFF)

        writeLock.lock()
        let ok1 = hdr.withUnsafeBytes { writeAll(outFD, $0.baseAddress!, 15) }
        let ok2 = ok1 && annexB.withUnsafeBytes { writeAll(outFD, $0.baseAddress!, annexB.count) }
        writeLock.unlock()
        if !ok2 { exit(0) }
    }
}

func createSession(hevc: Bool) -> VTCompressionSession? {
    var s: VTCompressionSession?
    let codec: CMVideoCodecType = hevc ? kCMVideoCodecType_HEVC : kCMVideoCodecType_H264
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
    // HEVC achieves equal/better Minecraft sharpness at ~25% lower bitrate than H.264
    let bitrate = hevc ? max(1_400_000, Int(Double(baseBitrate) * 0.78)) : baseBitrate
    VTSessionSetProperty(sess, key: kVTCompressionPropertyKey_RealTime, value: kCFBooleanTrue)
    if #available(macOS 11.0, *) {
        VTSessionSetProperty(sess, key: kVTCompressionPropertyKey_PrioritizeEncodingSpeedOverQuality, value: kCFBooleanTrue)
    }
    VTSessionSetProperty(
        sess,
        key: kVTCompressionPropertyKey_ProfileLevel,
        value: hevc ? kVTProfileLevel_HEVC_Main_AutoLevel : kVTProfileLevel_H264_Main_AutoLevel
    )
    VTSessionSetProperty(sess, key: kVTCompressionPropertyKey_AllowFrameReordering, value: kCFBooleanFalse)
    VTSessionSetProperty(sess, key: kVTCompressionPropertyKey_MaxFrameDelayCount, value: NSNumber(value: 0))
    VTSessionSetProperty(sess, key: kVTCompressionPropertyKey_AverageBitRate, value: NSNumber(value: bitrate))
    VTSessionSetProperty(sess, key: kVTCompressionPropertyKey_ExpectedFrameRate, value: NSNumber(value: fps))
    // Infinite GOP: zero periodic keyframe burst spikes over reliable WSS (IDR sent on demand via forceKey)
    VTSessionSetProperty(sess, key: kVTCompressionPropertyKey_MaxKeyFrameInterval, value: NSNumber(value: 0))
    VTSessionSetProperty(sess, key: kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration, value: NSNumber(value: 0))
    // Tight 1.35x burst ceiling eliminates Wi-Fi bufferbloat spikes
    VTSessionSetProperty(sess, key: kVTCompressionPropertyKey_DataRateLimits, value: [NSNumber(value: Int(Double(bitrate) * 1.35 / 8.0)), NSNumber(value: 1)] as CFArray)
    VTCompressionSessionPrepareToEncodeFrames(sess)
    return sess
}

var activeSession: VTCompressionSession? = nil
var activeCodecHevc: Bool = false

var pixelBufferPool: CVPixelBufferPool?
let poolAttrs: [CFString: Any] = [kCVPixelBufferPoolMinimumBufferCountKey: 3]
let pbAttrs: [CFString: Any] = [
    kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_32BGRA,
    kCVPixelBufferWidthKey: width,
    kCVPixelBufferHeightKey: height,
    kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary
]
CVPixelBufferPoolCreate(kCFAllocatorDefault, poolAttrs as CFDictionary, pbAttrs as CFDictionary, &pixelBufferPool)
guard let pool = pixelBufferPool else {
    FileHandle.standardError.write("Failed to create CVPixelBufferPool\n".data(using: .utf8)!)
    exit(5)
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

var trigger = [UInt8](repeating: 0, count: 16)
let startUptimeNs = DispatchTime.now().uptimeNanoseconds
let frameDuration = CMTime(value: 1, timescale: CMTimeScale(fps))
var lastFrameHash: UInt64 = 0
var lastSentNs: UInt64 = 0

while true {
    if !trigger.withUnsafeMutableBytes({ readAll(stdinFD, $0.baseAddress!, 16) }) { break }

    let slot = Int((UInt32(trigger[0]) << 24) | (UInt32(trigger[1]) << 16) | (UInt32(trigger[2]) << 8) | UInt32(trigger[3]))
    let flags = (UInt32(trigger[4]) << 24) | (UInt32(trigger[5]) << 16) | (UInt32(trigger[6]) << 8) | UInt32(trigger[7])
    curEchoSeq = (UInt32(trigger[8]) << 24) | (UInt32(trigger[9]) << 16) | (UInt32(trigger[10]) << 8) | UInt32(trigger[11])
    curCaptureUs = (UInt16(trigger[12]) << 8) | UInt16(trigger[13])
    curInputWaitUs = (UInt16(trigger[14]) << 8) | UInt16(trigger[15])
    guard slot == 0 || slot == 1 else { continue }

    let wantHevc = (flags & 2) != 0
    var forceKey = (flags & 1) != 0

    if activeSession == nil || activeCodecHevc != wantHevc {
        if let old = activeSession {
            VTCompressionSessionInvalidate(old)
        }
        activeCodecHevc = wantHevc
        activeSession = createSession(hevc: wantHevc)
        forceKey = true
        lastFrameHash = 0
    }
    guard let session = activeSession else { continue }
    curIsHevc = activeCodecHevc

    let srcPtr = shmBase.advanced(by: slot * frameBytes)
    let nowNs = DispatchTime.now().uptimeNanoseconds

    // Static-frame skip: if pixel hash unchanged, no keyframe forced, no input probe, and sent <250ms ago, skip!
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
    guard let pb = pbOpt else { continue }

    CVPixelBufferLockBaseAddress(pb, [])
    if let dstBase = CVPixelBufferGetBaseAddress(pb) {
        let dstStride = CVPixelBufferGetBytesPerRow(pb)
        var srcImg = vImage_Buffer(data: srcPtr, height: vImagePixelCount(height), width: vImagePixelCount(width), rowBytes: width * 4)
        var dstImg = vImage_Buffer(data: dstBase, height: vImagePixelCount(height), width: vImagePixelCount(width), rowBytes: dstStride)
        vImageVerticalReflect_ARGB8888(&srcImg, &dstImg, 0)
    }
    CVPixelBufferUnlockBaseAddress(pb, [])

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
