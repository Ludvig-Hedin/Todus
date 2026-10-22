import AVFoundation
import Foundation

// MARK: - AudioPlayerManager

/// Plays PCM16 audio chunks received from a live voice provider.
///
/// Uses AVAudioEngine + AVAudioPlayerNode to play raw PCM data with minimal latency.
/// Thread-safe: `enqueue` can be called from any context; audio scheduling
/// happens on a private serial queue to avoid blocking the main thread.
final class AudioPlayerManager: @unchecked Sendable {

    /// True while audio is actively playing or buffered for playback.
    /// Thread-safe: reads are synchronized on audioQueue to match writes.
    /// Derived from `scheduledBufferCount` so the flag can never lie about
    /// whether real audio is in flight (the previous eager-write version could
    /// report `true` after every buffer had already drained).
    var isPlaying: Bool {
        audioQueue.sync { _isPlaying }
    }

    /// Fired (on the main queue) once playback has fully drained AND stayed
    /// drained for `drainDebounce` — i.e. the assistant genuinely stopped
    /// talking, not just a momentary gap between streamed chunks. Lets the voice
    /// coordinator recover from a dropped `turnComplete` without flickering the
    /// "Speaking" state on every inter-chunk gap.
    var onPlaybackComplete: (() -> Void)?

    /// Bumped on every enqueue/stop so a pending drain check from an earlier
    /// silence is invalidated when new audio arrives.
    private var drainToken = 0
    private static let drainDebounce: TimeInterval = 1.0

    private let engine = AVAudioEngine()
    private let playerNode = AVAudioPlayerNode()
    /// OpenAI Realtime returns PCM16 at 24kHz mono.
    private let outputFormat: AVAudioFormat
    /// Serial queue for thread-safe buffer scheduling and state access.
    private let audioQueue = DispatchQueue(label: "com.todus.audioPlayer", qos: .userInteractive)
    /// Derived state: true iff at least one buffer is still scheduled. Always
    /// recomputed from `scheduledBufferCount`; never set independently.
    private var _isPlaying: Bool { scheduledBufferCount > 0 }
    /// Tracks how many buffers are scheduled so we know when playback naturally finishes.
    private var scheduledBufferCount = 0
    private var playbackGeneration = 0
    private var isEngineRunning = false

    init?(sampleRate: Double = 24000, channels: AVAudioChannelCount = 1) {
        // PCM signed 16-bit integer, mono, at the provider's output sample rate.
        // Guard against invalid parameters — AVAudioFormat returns nil for unsupported configs.
        guard let format = AVAudioFormat(
            commonFormat: .pcmFormatInt16,
            sampleRate: sampleRate,
            channels: channels,
            interleaved: true
        ) else {
            print("[AudioPlayerManager] Invalid audio format: sampleRate=\(sampleRate), channels=\(channels)")
            return nil
        }
        self.outputFormat = format
    }

    /// Enqueue raw PCM16 data for playback. Starts the engine on first call.
    func enqueue(_ pcmData: Data) {
        guard !pcmData.isEmpty else { return }
        audioQueue.async { [weak self] in
            guard let self else { return }
            // New audio — invalidate any pending "drained" check so a gap between
            // chunks doesn't fire onPlaybackComplete mid-turn.
            self.drainToken &+= 1
            self.ensureEngineRunning()
            self.schedulePCMBuffer(pcmData)
        }
    }

    /// Stop playback and clear any scheduled buffers.
    func stop() {
        audioQueue.async { [weak self] in
            guard let self else { return }
            self.playbackGeneration &+= 1
            self.playerNode.stop()
            // Reset the buffer count first so the derived `_isPlaying` flips to false
            // before any observer reads it during teardown.
            self.scheduledBufferCount = 0
            // Explicit stop — cancel any pending drain callback so it can't fire
            // after teardown.
            self.drainToken &+= 1
            self.stopEngine()
        }
    }

    // MARK: - Private

    private func ensureEngineRunning() {
        guard !isEngineRunning else { return }
        do {
            // Attach and connect the player node to the engine's output
            engine.attach(playerNode)
            engine.connect(playerNode, to: engine.mainMixerNode, format: outputFormat)
            engine.prepare()
            try engine.start()
            playerNode.play()
            isEngineRunning = true
        } catch {
            print("[AudioPlayerManager] Failed to start engine: \(error)")
            // Clean up the partial attach/connect so a future enqueue can retry from scratch
            // instead of hitting "node is already attached" errors.
            engine.stop()
            engine.detach(playerNode)
            isEngineRunning = false
        }
    }

    private func stopEngine() {
        guard isEngineRunning else { return }
        playerNode.stop()
        engine.stop()
        // Detach to allow re-attaching cleanly on next session
        engine.detach(playerNode)
        isEngineRunning = false
    }

    private func schedulePCMBuffer(_ data: Data) {
        // Each frame contains one Int16 sample per channel — divide by channelCount so a future
        // stereo (or higher) configuration doesn't end up with double-counted frames.
        let bytesPerFrame = Int(outputFormat.channelCount) * MemoryLayout<Int16>.size
        guard bytesPerFrame > 0 else { return }
        let frameCount = AVAudioFrameCount(data.count / bytesPerFrame)
        guard frameCount > 0,
              let buffer = AVAudioPCMBuffer(pcmFormat: outputFormat, frameCapacity: frameCount)
        else { return }

        buffer.frameLength = frameCount

        // Copy raw PCM16 bytes into the buffer's int16 channel data
        data.withUnsafeBytes { rawPtr in
            guard let srcPtr = rawPtr.baseAddress else { return }
            if let dst = buffer.int16ChannelData?[0] {
                memcpy(dst, srcPtr, Int(frameCount) * bytesPerFrame)
            }
        }

        scheduledBufferCount += 1
        let generation = playbackGeneration
        playerNode.scheduleBuffer(buffer) { [weak self] in
            // Callback fires on an internal AVAudioEngine thread — guard before dispatching
            // so `self` is a strong let constant when captured by the audioQueue closure.
            guard let self else { return }
            self.audioQueue.async {
                guard self.playbackGeneration == generation else { return }
                // `_isPlaying` is now derived from `scheduledBufferCount`, so just
                // decrementing the counter is enough — no separate flag to maintain.
                self.scheduledBufferCount = max(0, self.scheduledBufferCount - 1)
                guard self.scheduledBufferCount == 0 else { return }
                // Queue empty — wait out the debounce; if no new audio arrived
                // (token unchanged) and we're still drained, signal completion.
                let token = self.drainToken
                self.audioQueue.asyncAfter(deadline: .now() + Self.drainDebounce) { [weak self] in
                    guard let self else { return }
                    guard self.scheduledBufferCount == 0, self.drainToken == token else { return }
                    if let callback = self.onPlaybackComplete {
                        DispatchQueue.main.async { callback() }
                    }
                }
            }
        }
        // No `_isPlaying = true` — the buffer count just bumped, so the derived
        // property already reads true on the next access.
    }
}
