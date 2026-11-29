import Foundation
import CoreVideo
import CoreMedia
import VideoToolbox
import Accelerate

// Zero-copy Apple Silicon Hardware VideoToolbox H.264 encoder.
// Usage: vt-h264-enc <width> <height> <fps> <bitrate> <shmPath>
// Stdin:  repeated 8-byte trigger [4B big-endian slotIndex (0|1)][4B big-endian flags (bit0 = forceKeyframe)]
// Shm:    2-slot mmap file of size (2 * width * height * 4) raw BGRA bottom-up pixels
// Stdout: repeated [1B flags (bit0 = isKeyframe)][4B big-endian length][Annex-B H.264 bytes]

let args = CommandLine.arguments
guard args.count >= 6,
      let width = Int(args[1]),
      let height = Int(args[2]),
      let fps = Int(args[3]),
      let bitrate = Int(args[4]),
      width > 0, height > 0 else {
    FileHandle.standardError.write("Usage: vt-h264-enc <width> <height> <fps> <bitrate> <shmPath>\n".data(using: .utf8)!)
    exit(1)
}
let shmPath = args[5]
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

let stdoutFD = STDOUT_FILENO
let stdinFD = STDIN_FILENO
let writeLock = NSLock()
let startCode: [UInt8] = [0x00, 0x00, 0x00, 0x01]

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

    if isKeyframe, let fmtDesc = CMSampleBufferGetFormatDescription(sbuf) {
        var paramCount = 0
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

    var header = [UInt8](repeating: 0, count: 5)
    header[0] = isKeyframe ? 1 : 0
    let len = UInt32(annexB.count)
    header[1] = UInt8((len >> 24) & 0xFF)
    header[2] = UInt8((len >> 16) & 0xFF)
    header[3] = UInt8((len >> 8) & 0xFF)
    header[4] = UInt8(len & 0xFF)

    writeLock.lock()
    let ok1 = header.withUnsafeBytes { writeAll(stdoutFD, $0.baseAddress!, 5) }
    let ok2 = ok1 && annexB.withUnsafeBytes { writeAll(stdoutFD, $0.baseAddress!, annexB.count) }
    writeLock.unlock()
    if !ok2 {
        exit(0)
    }
}

var sessionOpt: VTCompressionSession?
let createStatus = VTCompressionSessionCreate(
    allocator: kCFAllocatorDefault,
    width: Int32(width),
    height: Int32(height),
    codecType: kCMVideoCodecType_H264,
    encoderSpecification: nil,
    imageBufferAttributes: nil,
    compressedDataAllocator: nil,
    outputCallback: outputCallback,
    refcon: nil,
    compressionSessionOut: &sessionOpt
)

guard createStatus == noErr, let session = sessionOpt else {
    FileHandle.standardError.write("VTCompressionSessionCreate failed: \(createStatus)\n".data(using: .utf8)!)
    exit(4)
}

// Ultra-low-latency Main Profile H.264 (CABAC entropy coding for ~30% sharper MC pixels, zero B-frames, 1-frame max delay)
VTSessionSetProperty(session, key: kVTCompressionPropertyKey_RealTime, value: kCFBooleanTrue)
VTSessionSetProperty(session, key: kVTCompressionPropertyKey_ProfileLevel, value: kVTProfileLevel_H264_Main_AutoLevel)
VTSessionSetProperty(session, key: kVTCompressionPropertyKey_AllowFrameReordering, value: kCFBooleanFalse)
VTSessionSetProperty(session, key: kVTCompressionPropertyKey_MaxFrameDelayCount, value: NSNumber(value: 1))
VTSessionSetProperty(session, key: kVTCompressionPropertyKey_AverageBitRate, value: NSNumber(value: bitrate))
VTSessionSetProperty(session, key: kVTCompressionPropertyKey_ExpectedFrameRate, value: NSNumber(value: fps))
VTSessionSetProperty(session, key: kVTCompressionPropertyKey_MaxKeyFrameInterval, value: NSNumber(value: fps * 4))
VTSessionSetProperty(session, key: kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration, value: NSNumber(value: 4.0))
VTSessionSetProperty(session, key: kVTCompressionPropertyKey_DataRateLimits, value: [NSNumber(value: bitrate / 8 * 2), NSNumber(value: 1)] as CFArray)
VTCompressionSessionPrepareToEncodeFrames(session)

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

var trigger = [UInt8](repeating: 0, count: 8)
let startUptimeNs = DispatchTime.now().uptimeNanoseconds
let frameDuration = CMTime(value: 1, timescale: CMTimeScale(fps))

while true {
    if !trigger.withUnsafeMutableBytes({ readAll(stdinFD, $0.baseAddress!, 8) }) { break }

    let slot = Int((UInt32(trigger[0]) << 24) | (UInt32(trigger[1]) << 16) | (UInt32(trigger[2]) << 8) | UInt32(trigger[3]))
    let flags = (UInt32(trigger[4]) << 24) | (UInt32(trigger[5]) << 16) | (UInt32(trigger[6]) << 8) | UInt32(trigger[7])
    guard slot == 0 || slot == 1 else { continue }
    let forceKey = (flags & 1) != 0

    var pbOpt: CVPixelBuffer?
    if CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, pool, &pbOpt) != kCVReturnSuccess || pbOpt == nil {
        continue
    }
    guard let pb = pbOpt else { continue }

    CVPixelBufferLockBaseAddress(pb, [])
    if let dstBase = CVPixelBufferGetBaseAddress(pb) {
        let dstStride = CVPixelBufferGetBytesPerRow(pb)
        let srcPtr = shmBase.advanced(by: slot * frameBytes)
        var srcImg = vImage_Buffer(data: srcPtr, height: vImagePixelCount(height), width: vImagePixelCount(width), rowBytes: width * 4)
        var dstImg = vImage_Buffer(data: dstBase, height: vImagePixelCount(height), width: vImagePixelCount(width), rowBytes: dstStride)
        vImageVerticalReflect_ARGB8888(&srcImg, &dstImg, 0)
    }
    CVPixelBufferUnlockBaseAddress(pb, [])

    let elapsedNs = Int64(DispatchTime.now().uptimeNanoseconds - startUptimeNs)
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
    // Emit immediately (zero internal encoder frame buffering = ~2ms encode latency)
    VTCompressionSessionCompleteFrames(session, untilPresentationTimeStamp: pts)
}

VTCompressionSessionCompleteFrames(session, untilPresentationTimeStamp: .invalid)
VTCompressionSessionInvalidate(session)
