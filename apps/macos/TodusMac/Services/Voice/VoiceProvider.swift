import Foundation

// MARK: - VoiceConnectionState

/// Lifecycle states for a live voice session.
enum VoiceConnectionState: Equatable, Sendable {
    case disconnected
    case connecting
    case connected
    case reconnecting
    case failed(String)
}

// MARK: - TranscriptRole

/// Identifies the speaker in a transcript update.
enum TranscriptRole: Sendable {
    case user
    case assistant
}

// MARK: - VoiceSessionEvent

/// Events emitted by a VoiceProvider during a live session.
/// The ViewModel consumes these via the provider's `events` AsyncStream.
enum VoiceSessionEvent: Sendable {
    /// Connection lifecycle change.
    case connectionStateChanged(VoiceConnectionState)
    /// Raw PCM16 audio data to play through speakers.
    case audioReceived(Data)
    /// Stop queued assistant playback when the user interrupts.
    case playbackInterrupted
    /// Transcript text update — `isFinal` marks the end of a complete utterance.
    case transcriptUpdate(role: TranscriptRole, text: String, isFinal: Bool)
    /// The model is requesting a tool/function call.
    case toolCallReceived(id: String, name: String, arguments: String)
    /// The model finished its current turn (done speaking).
    case turnComplete
    /// An error occurred during the session.
    case error(String)
}

// MARK: - VoiceSessionConfig

/// Configuration passed to a VoiceProvider on connect.
/// Provider-agnostic — each implementation maps these fields to its wire format.
struct VoiceSessionConfig {
    let model: String
    let systemInstruction: String
    let tools: [[String: Any]]?
    let voiceName: String
    /// Native capture remains 16kHz; OpenAIRealtimeProvider resamples to 24kHz.
    let inputSampleRate: Int
    let responseModalities: [String]
    let manuallyCommitAudio: Bool

    static func realtimeDefault(
        model: String = VoiceModelCatalog.realtimeMiniModel,
        systemInstruction: String,
        tools: [[String: Any]]? = nil,
        voiceName: String = "marin",
        manuallyCommitAudio: Bool = false
    ) -> Self {
        VoiceSessionConfig(
            model: model,
            systemInstruction: systemInstruction,
            tools: tools,
            voiceName: voiceName,
            inputSampleRate: 16000,
            responseModalities: ["audio"],
            manuallyCommitAudio: manuallyCommitAudio
        )
    }
}

// Sendable conformance — tools contain only JSON-safe primitives.
extension VoiceSessionConfig: @unchecked Sendable {}

// MARK: - VoiceModelCatalog

enum VoiceModelCatalog {
    static let realtimeMiniModel = "gpt-realtime-2.1-mini"
    static let realtimeMiniDisplayName = "GPT-Realtime 2.1 Mini"
}

// MARK: - VoiceProvider Protocol

/// Provider-agnostic interface for a live bidirectional voice session.
///
/// Implementations (e.g. `OpenAIRealtimeProvider`)
/// handle vendor-specific WebSocket protocols behind this abstraction.
/// The UI layer (ViewModel) depends only on this protocol.
protocol VoiceProvider: AnyObject, Sendable {
    /// Async stream of events from the provider. Yields until the session ends.
    var events: AsyncStream<VoiceSessionEvent> { get }

    /// Open a live session via the backend WebSocket proxy.
    /// - Parameters:
    ///   - endpoint: The WebSocket URL to connect to (backend proxy, NOT the AI provider directly).
    ///   - authToken: Bearer token for authenticating the WebSocket upgrade request.
    ///   - config: Session configuration (model, system prompt, tools, voice, etc.).
    func connect(endpoint: URL, authToken: String, config: VoiceSessionConfig) async throws

    /// Gracefully close the session.
    func disconnect() async

    /// Send raw PCM16 audio data captured from the microphone.
    func sendAudioPCM(_ data: Data) async throws

    /// Send a text message (for incremental text input during a voice session).
    func sendText(_ text: String) async throws

    /// Send an image for multimodal input.
    func sendImage(_ data: Data, mime: String) async throws

    /// Send the result of a tool call back to the model.
    func sendToolResponse(id: String, name: String, result: String) async throws

    /// Signal the end of the user's current speaking turn so the model can
    /// respond without waiting for VAD silence. Used by push-to-talk on
    /// hotkey release. Providers that don't support an explicit end-of-turn
    /// signal can leave this as the default no-op.
    func sendActivityEnd() async throws
}

extension VoiceProvider {
    /// Default no-op so non-Gemini providers (future) compile without
    /// implementing push-to-talk explicitly.
    func sendActivityEnd() async throws {}
}
