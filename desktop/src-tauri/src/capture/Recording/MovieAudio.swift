import AVFoundation
import AudioToolbox

enum MovieSound: Hashable { case system, microphone }

/// One converter per source. Devices may produce mono, non-interleaved float, or 44.1 kHz PCM.
/// Never assume the microphone has the same format as ScreenCaptureKit's system audio.
final class MovieAudioConverter {
  private var converter: AVAudioConverter?
  private let output = AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 2)!

  func samples(_ sample: CMSampleBuffer) throws -> [Float] {
    guard let description = sample.formatDescription, sample.numSamples > 0, sample.numSamples <= 192_000 else { return [] }
    let format = AVAudioFormat(cmAudioFormatDescription: description)
    guard format.sampleRate >= 8_000, format.sampleRate <= 384_000,
          let input = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(sample.numSamples)) else {
      throw CaptureFailure("音频输入格式不可用，请更换设备后重试。")
    }
    input.frameLength = input.frameCapacity
    guard CMSampleBufferCopyPCMDataIntoAudioBufferList(sample, at: 0, frameCount: Int32(sample.numSamples),
                                                      into: input.mutableAudioBufferList) == noErr else {
      throw CaptureFailure("音频采集失败，已停止录制。")
    }
    let converted: AVAudioPCMBuffer
    if format == output {
      converted = input
    } else {
      if converter?.inputFormat != format {
        converter = AVAudioConverter(from: format, to: output)
        converter?.primeMethod = .none
      }
      let capacity = AVAudioFrameCount(ceil(Double(input.frameLength) * output.sampleRate / format.sampleRate)) + 128
      guard let converter, let buffer = AVAudioPCMBuffer(pcmFormat: output, frameCapacity: capacity) else {
        throw CaptureFailure("无法转换音频格式，请检查输入设备。")
      }
      var error: NSError?
      var supplied = false
      let status = converter.convert(to: buffer, error: &error) { _, state in
        if supplied { state.pointee = .noDataNow; return nil }
        supplied = true
        state.pointee = .haveData
        return input
      }
      guard status != .error else { throw CaptureFailure("声音格式发生变化，请检查输入设备。") }
      converted = buffer
    }
    guard let channels = converted.floatChannelData else { return [] }
    let frames = Int(converted.frameLength)
    var output = [Float](repeating: 0, count: frames * 2)
    for i in 0..<frames {
      output[i * 2] = channels[0][i]
      output[i * 2 + 1] = channels[1][i]
    }
    return output
  }
}

final class MovieMixer {
  static let rate = 48_000
  private static let capacity = rate * 4
  private var buffer = [Float](repeating: 0, count: capacity * 2)
  private(set) var position = 0
  private let format: CMAudioFormatDescription
  private let options: MovieOptions

  init(_ options: MovieOptions) throws {
    self.options = options
    var pcm = AudioStreamBasicDescription(mSampleRate: 48_000, mFormatID: kAudioFormatLinearPCM,
      mFormatFlags: kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked, mBytesPerPacket: 4,
      mFramesPerPacket: 1, mBytesPerFrame: 4, mChannelsPerFrame: 2, mBitsPerChannel: 16, mReserved: 0)
    var description: CMAudioFormatDescription?
    guard CMAudioFormatDescriptionCreate(allocator: kCFAllocatorDefault, asbd: &pcm, layoutSize: 0, layout: nil,
            magicCookieSize: 0, magicCookie: nil, extensions: nil, formatDescriptionOut: &description) == noErr,
          let description else { throw CaptureFailure("无法初始化双声道混音器") }
    format = description
  }

  /// Ring-buffer coordinates are absolute sample indices on the pause-free video clock.
  /// Delayed delivery is tolerated up to the writer's interleave delay. Silence fills gaps.
  @discardableResult
  func mix(_ samples: [Float], at seconds: Double, source: MovieSound) throws -> Float {
    guard seconds.isFinite, abs(seconds) < 1_000_000,
          source == .system ? options.system : options.microphone else { return 0 }
    let start = Int((seconds * Double(Self.rate)).rounded())
    let frames = samples.count / 2
    guard frames > 0, start + frames > position else { return 0 }
    guard start + frames <= position + Self.capacity else { throw CaptureFailure("音频与画面时间不同步，已停止并保留录屏。") }
    let gain = (source == .system ? options.systemGain : options.micGain) * (options.system && options.microphone ? 0.7 : 1)
    var peak: Float = 0
    for frame in max(0, position - start)..<frames {
      let address = ((start + frame) % Self.capacity) * 2
      for channel in 0...1 {
        let sample = samples[frame * 2 + channel]
        if sample.isFinite {
          buffer[address + channel] += sample * gain
          peak = max(peak, abs(sample))
        }
      }
    }
    return min(1, peak)
  }

  func packet(frames: Int) throws -> CMSampleBuffer {
    guard frames > 0, frames <= 4096 else { throw CaptureFailure("无效的音频分段") }
    let failure = CaptureFailure("无法封装音频片段")
    let byteCount = frames * 4
    var block: CMBlockBuffer?
    guard CMBlockBufferCreateWithMemoryBlock(allocator: kCFAllocatorDefault, memoryBlock: nil,
          blockLength: byteCount, blockAllocator: kCFAllocatorDefault, customBlockSource: nil,
          offsetToData: 0, dataLength: byteCount, flags: 0, blockBufferOut: &block) == noErr,
          let block else { throw failure }
    var pcm = [Int16](repeating: 0, count: frames * 2)
    for i in pcm.indices {
      let index = (position * 2 + i) % buffer.count
      let sample = buffer[index]
      let magnitude = abs(sample)
      // Leave quiet material untouched. Smoothly limit simultaneous loud peaks.
      let limited = magnitude <= 0.85 ? magnitude : 0.85 + 0.15 * tanh((magnitude - 0.85) / 0.15)
      pcm[i] = Int16(clamping: Int((sample.sign == .minus ? -limited : limited) * 32_767))
    }
    let copied = pcm.withUnsafeBytes { raw in
      CMBlockBufferReplaceDataBytes(with: raw.baseAddress!, blockBuffer: block, offsetIntoDestination: 0, dataLength: byteCount)
    }
    guard copied == noErr else { throw failure }
    let clock = CMTimeScale(Self.rate)
    var timing = CMSampleTimingInfo(duration: CMTime(value: 1, timescale: clock),
      presentationTimeStamp: CMTime(value: Int64(position), timescale: clock), decodeTimeStamp: .invalid)
    var size = 4
    var packet: CMSampleBuffer?
    guard CMSampleBufferCreateReady(allocator: kCFAllocatorDefault, dataBuffer: block, formatDescription: format,
        sampleCount: frames, sampleTimingEntryCount: 1, sampleTimingArray: &timing,
        sampleSizeEntryCount: 1, sampleSizeArray: &size, sampleBufferOut: &packet) == noErr, let packet else { throw failure }
    for i in pcm.indices { buffer[(position * 2 + i) % buffer.count] = 0 }
    position += frames
    return packet
  }
}
