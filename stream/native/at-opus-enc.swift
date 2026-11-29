import Foundation
import AudioToolbox

// Native Apple AudioToolbox Opus 48kHz Stereo encoder (zero external dependencies).
// Usage: at-opus-enc [bitrate=64000]
// Stdin:  repeated 1920-byte chunks (480 frames * 2 channels * int16 LE = 10ms @ 48kHz)
// Stdout: repeated [2B big-endian length][raw Opus packet bytes]

let bitrate: UInt32 = CommandLine.arguments.count >= 2 ? (UInt32(CommandLine.arguments[1]) ?? 64000) : 64000
let framesPerPacket: UInt32 = 480
let pcmBytes = Int(framesPerPacket) * 4

var inDesc = AudioStreamBasicDescription(
    mSampleRate: 48000,
    mFormatID: kAudioFormatLinearPCM,
    mFormatFlags: kLinearPCMFormatFlagIsSignedInteger | kLinearPCMFormatFlagIsPacked,
    mBytesPerPacket: 4,
    mFramesPerPacket: 1,
    mBytesPerFrame: 4,
    mChannelsPerFrame: 2,
    mBitsPerChannel: 16,
    mReserved: 0
)
var outDesc = AudioStreamBasicDescription(
    mSampleRate: 48000,
    mFormatID: kAudioFormatOpus,
    mFormatFlags: 0,
    mBytesPerPacket: 0,
    mFramesPerPacket: framesPerPacket,
    mBytesPerFrame: 0,
    mChannelsPerFrame: 2,
    mBitsPerChannel: 0,
    mReserved: 0
)

var convOpt: AudioConverterRef?
guard AudioConverterNew(&inDesc, &outDesc, &convOpt) == noErr, let conv = convOpt else {
    FileHandle.standardError.write("AudioConverterNew(Opus) failed\n".data(using: .utf8)!)
    exit(1)
}
var br = bitrate
AudioConverterSetProperty(conv, kAudioConverterEncodeBitRate, 4, &br)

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

struct FeedCtx {
    var ptr: UnsafeMutableRawPointer
    var fed: Bool
}

let inputProc: AudioConverterComplexInputDataProc = { _, ioNumPkts, ioData, _, userData in
    let ctx = userData!.assumingMemoryBound(to: FeedCtx.self)
    if ctx.pointee.fed {
        ioNumPkts.pointee = 0
        return -1
    }
    ctx.pointee.fed = true
    ioNumPkts.pointee = 480
    ioData.pointee.mNumberBuffers = 1
    ioData.pointee.mBuffers.mNumberChannels = 2
    ioData.pointee.mBuffers.mDataByteSize = UInt32(480 * 4)
    ioData.pointee.mBuffers.mData = ctx.pointee.ptr
    return noErr
}

let pcmBuf = UnsafeMutableRawPointer.allocate(byteCount: pcmBytes, alignment: 16)
defer { pcmBuf.deallocate() }
var outBuf = [UInt8](repeating: 0, count: 4000)
var hdr = [UInt8](repeating: 0, count: 2)

while readAll(STDIN_FILENO, pcmBuf, pcmBytes) {
    var ctx = FeedCtx(ptr: pcmBuf, fed: false)
    var outPkts: UInt32 = 1
    var pktDesc = AudioStreamPacketDescription()
    let status = outBuf.withUnsafeMutableBytes { outRaw -> OSStatus in
        var abl = AudioBufferList(
            mNumberBuffers: 1,
            mBuffers: AudioBuffer(mNumberChannels: 2, mDataByteSize: 4000, mData: outRaw.baseAddress)
        )
        return AudioConverterFillComplexBuffer(conv, inputProc, &ctx, &outPkts, &abl, &pktDesc)
    }
    if (status == noErr || status == -1) && outPkts >= 1 && pktDesc.mDataByteSize > 0 {
        let n = Int(pktDesc.mDataByteSize)
        hdr[0] = UInt8((n >> 8) & 0xFF)
        hdr[1] = UInt8(n & 0xFF)
        let ok1 = hdr.withUnsafeBytes { writeAll(STDOUT_FILENO, $0.baseAddress!, 2) }
        let ok2 = ok1 && outBuf.withUnsafeBytes { writeAll(STDOUT_FILENO, $0.baseAddress!, n) }
        if !ok2 { break }
    }
}

AudioConverterDispose(conv)
