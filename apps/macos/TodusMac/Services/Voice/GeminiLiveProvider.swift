import Foundation

/// OpenAI GA Realtime over Todus' authenticated, budget-capped WebSocket relay.
/// The existing source filename remains in both Xcode projects to avoid a project-file migration.
final class OpenAIRealtimeProvider: VoiceProvider, @unchecked Sendable {
    private struct State {
        var socket: URLSessionWebSocketTask?
        var session: URLSession?
        var receiver: Task<Void, Never>?
        var timeout: Task<Void, Never>?
        var generation = UUID()
        var lastError: String?
        var ready = false
        var readyContinuation: CheckedContinuation<Void, Error>?
        var manuallyCommitAudio = false
        var inputBytes = 0
        var pendingCalls = Set<String>()
        var answeredCalls = Set<String>()
        var outputItemID: String?
        var outputStartedAt: Date?
        var outputBytes = 0
        var responseActive = false
        var pendingTranscripts = Set<String>()
        var awaitingTranscriptAtTurnEnd = false
        var transcriptTimeout: Task<Void, Never>?
        var continuation: AsyncStream<VoiceSessionEvent>.Continuation?
        var stream: AsyncStream<VoiceSessionEvent> = AsyncStream { $0.finish() }
    }

    private let lock = NSLock()
    private var state = State()
    private let sender = RealtimeMessageSender()

    var events: AsyncStream<VoiceSessionEvent> { lock.withLock { state.stream } }

    func connect(endpoint: URL, authToken: String, config: VoiceSessionConfig) async throws {
        cleanup()
        let generation = UUID()
        var continuation: AsyncStream<VoiceSessionEvent>.Continuation?
        let stream = AsyncStream<VoiceSessionEvent>(bufferingPolicy: .bufferingNewest(256)) {
            continuation = $0
        }
        var request = URLRequest(url: endpoint)
        request.setValue("Bearer \(authToken)", forHTTPHeaderField: "Authorization")
        let session = URLSession(configuration: .ephemeral)
        let socket = session.webSocketTask(with: request)
        lock.withLock {
            state = State()
            state.generation = generation
            state.session = session
            state.socket = socket
            state.stream = stream
            state.continuation = continuation
            state.manuallyCommitAudio = config.manuallyCommitAudio
        }
        emit(.connectionStateChanged(.connecting))
        socket.resume()
        let receiver = Task { [weak self] in
            while !Task.isCancelled {
                do {
                    let message = try await socket.receive()
                    let data: Data
                    switch message {
                    case .string(let text): data = Data(text.utf8)
                    case .data(let value): data = value
                    @unknown default: continue
                    }
                    await self?.handle(data, generation: generation)
                } catch {
                    guard !Task.isCancelled else { return }
                    self?.fail("Voice connection lost. \(error.localizedDescription)", generation: generation)
                    return
                }
            }
        }
        lock.withLock { state.receiver = receiver }
        do {
            try await sendJSON(Self.setupMessage(config), generation: generation)
        } catch {
            fail(error.localizedDescription, generation: generation)
            throw error
        }
        let timeout = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 15_000_000_000)
            guard !Task.isCancelled, let self else { return }
            let waiting = self.lock.withLock {
                self.state.generation == generation && !self.state.ready
            }
            if waiting { self.fail("Voice session did not start. Please try again.", generation: generation) }
        }
        lock.withLock { state.timeout = timeout }
        // Do not capture the mic or show a ready session until the upstream has
        // acknowledged our configuration. Setup errors propagate to connect().
        try await withCheckedThrowingContinuation { (ready: CheckedContinuation<Void, Error>) in
            let outcome = lock.withLock { () -> Int in
                guard state.generation == generation, state.socket != nil else { return -1 }
                if state.ready { return 1 }
                state.readyContinuation = ready
                return 0
            }
            if outcome == 1 { ready.resume() }
            if outcome == -1 {
                let message = lock.withLock { state.lastError ?? "Voice session ended before connecting." }
                ready.resume(throwing: VoiceProviderError.serviceFailure(message))
            }
        }
    }

    deinit { cleanup() }

    func disconnect() async {
        emit(.connectionStateChanged(.disconnected))
        cleanup()
    }

    func sendAudioPCM(_ data: Data) async throws {
        let current = lock.withLock { (state.generation, state.ready) }
        guard current.1, !data.isEmpty else { return }
        // Existing native capture and wake-word paths use PCM16 at 16kHz. Resample
        // the actual samples, never just relabel the MIME/sample rate as 24kHz.
        let converted = Self.resample16To24k(data)
        try await sendJSON(["type": "input_audio_buffer.append", "audio": converted.base64EncodedString()], generation: current.0)
        lock.withLock {
            if state.generation == current.0 { state.inputBytes += converted.count }
        }
    }

    func sendText(_ text: String) async throws {
        let current = lock.withLock { (state.generation, state.responseActive) }
        let generation = current.0
        if current.1 {
            try await sendJSON(["type": "response.cancel"], generation: generation)
            emit(.playbackInterrupted)
        }
        try await sendJSON([
            "type": "conversation.item.create",
            "item": ["type": "message", "role": "user", "content": [["type": "input_text", "text": text]]]
        ], generation: generation)
        try await sendJSON(["type": "response.create"], generation: generation)
    }

    func sendImage(_ data: Data, mime: String) async throws {
        try await sendJSON([
            "type": "conversation.item.create",
            "item": ["type": "message", "role": "user", "content": [["type": "input_image", "image_url": "data:\(mime);base64,\(data.base64EncodedString())"]]]
        ])
    }

    func sendActivityEnd() async throws {
        let current = lock.withLock { (state.generation, state.manuallyCommitAudio, state.inputBytes) }
        // Server VAD commits continuous speech itself. Manual commit is reserved
        // for push-to-talk and needs at least 100 ms of PCM to be valid.
        guard current.1, current.2 >= 4_800 else { return }
        try await sendJSON(["type": "input_audio_buffer.commit"], generation: current.0)
        lock.withLock { if state.generation == current.0 { state.inputBytes = 0 } }
        try await sendJSON(["type": "response.create"], generation: current.0)
    }

    func sendToolResponse(id: String, name: String, result: String) async throws {
        let generation: UUID? = lock.withLock {
            guard state.pendingCalls.contains(id), !state.answeredCalls.contains(id) else { return nil }
            state.answeredCalls.insert(id)
            return state.generation
        }
        guard let generation else { return }
        try await sendJSON([
            "type": "conversation.item.create",
            "item": ["type": "function_call_output", "call_id": id, "output": result]
        ], generation: generation)
        let complete = lock.withLock {
            guard state.generation == generation else { return false }
            state.pendingCalls.remove(id)
            return state.pendingCalls.isEmpty
        }
        // A response may contain several tool calls. Resume only after every
        // result has reached the socket, avoiding duplicate paid model turns.
        if complete { try await sendJSON(["type": "response.create"], generation: generation) }
    }

    private static func setupMessage(_ config: VoiceSessionConfig) -> [String: Any] {
        var tools = config.tools ?? []
        for index in tools.indices { tools[index]["type"] = "function" }
        let turnDetection: Any = config.manuallyCommitAudio ? NSNull() : [
            "type": "server_vad", "create_response": true, "interrupt_response": true,
            "silence_duration_ms": 500
        ] as [String: Any]
        return ["type": "session.update", "session": [
            "type": "realtime", "model": config.model,
            "instructions": config.systemInstruction, "output_modalities": ["audio"],
            "tools": tools, "tool_choice": "auto", "max_output_tokens": 1024,
            "audio": [
                "input": ["format": ["type": "audio/pcm", "rate": 24000],
                          "transcription": ["model": "gpt-4o-mini-transcribe"],
                          "turn_detection": turnDetection],
                "output": ["format": ["type": "audio/pcm", "rate": 24000], "voice": config.voiceName]
            ]
        ]]
    }

    private func handle(_ data: Data, generation: UUID) async {
        guard lock.withLock({ state.generation == generation && state.socket != nil }),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
        if let error = json["error"] as? String {
            fail(json["message"] as? String ?? error, generation: generation)
            return
        }
        guard let type = json["type"] as? String else { return }
        switch type {
        case "session.updated":
            let ready = lock.withLock { () -> CheckedContinuation<Void, Error>? in
                state.ready = true; state.timeout?.cancel(); state.timeout = nil
                let continuation = state.readyContinuation
                state.readyContinuation = nil
                return continuation
            }
            ready?.resume()
            emit(.connectionStateChanged(.connected))
        case "error":
            let error = json["error"] as? [String: Any]
            fail(error?["message"] as? String ?? "Voice provider error.", generation: generation)
        case "response.created":
            lock.withLock {
                state.responseActive = true
                state.outputItemID = nil; state.outputStartedAt = nil; state.outputBytes = 0
            }
        case "response.output_audio.delta":
            guard let encoded = json["delta"] as? String, let audio = Data(base64Encoded: encoded) else { return }
            lock.withLock {
                state.outputItemID = json["item_id"] as? String
                if state.outputStartedAt == nil { state.outputStartedAt = Date() }
                state.outputBytes += audio.count
            }
            emit(.audioReceived(audio))
        case "response.output_audio_transcript.delta":
            if let delta = json["delta"] as? String { emit(.transcriptUpdate(role: .assistant, text: delta, isFinal: false)) }
        case "conversation.item.input_audio_transcription.completed":
            guard let id = json["item_id"] as? String else { return }
            let transcript = lock.withLock { state.pendingTranscripts.remove(id) != nil }
            // Transcription may arrive after the model has finished responding.
            // Never attach an expired old utterance to the following exchange.
            if transcript, let text = json["transcript"] as? String {
                emit(.transcriptUpdate(role: .user, text: text, isFinal: true))
            }
            completeTurnAfterTranscription(generation: generation)
        case "conversation.item.input_audio_transcription.failed":
            if let id = json["item_id"] as? String {
                _ = lock.withLock { state.pendingTranscripts.remove(id) }
            }
            completeTurnAfterTranscription(generation: generation)
        case "input_audio_buffer.speech_started":
            let playback = lock.withLock { () -> (String?, Int) in
                let elapsed = state.outputStartedAt.map { max(0, Int(Date().timeIntervalSince($0) * 1000)) } ?? 0
                let value = (state.outputItemID, min(elapsed, state.outputBytes / 48))
                state.outputItemID = nil; state.outputStartedAt = nil; state.outputBytes = 0
                return value
            }
            emit(.playbackInterrupted)
            if let itemID = playback.0 {
                try? await sendJSON(["type": "conversation.item.truncate", "item_id": itemID,
                                     "content_index": 0, "audio_end_ms": playback.1], generation: generation)
            }
        case "input_audio_buffer.committed":
            lock.withLock {
                state.inputBytes = 0
                if let id = json["item_id"] as? String { state.pendingTranscripts.insert(id) }
            }
        case "response.done":
            lock.withLock { state.responseActive = false }
            guard let response = json["response"] as? [String: Any] else { return }
            if response["status"] as? String == "failed" {
                let details = response["status_details"] as? [String: Any]
                let error = details?["error"] as? [String: Any]
                fail(error?["message"] as? String ?? "Voice response failed.", generation: generation)
                return
            }
            let calls = (response["output"] as? [[String: Any]] ?? []).filter { $0["type"] as? String == "function_call" }
            let ids = calls.compactMap { $0["call_id"] as? String }
            lock.withLock { state.pendingCalls.formUnion(ids) }
            for call in calls {
                guard let id = call["call_id"] as? String, let name = call["name"] as? String else { continue }
                emit(.toolCallReceived(id: id, name: name, arguments: call["arguments"] as? String ?? "{}"))
            }
            if calls.isEmpty {
                lock.withLock { state.awaitingTranscriptAtTurnEnd = true }
                completeTurnAfterTranscription(generation: generation)
                let waiting = lock.withLock { state.awaitingTranscriptAtTurnEnd }
                if waiting {
                    let timeout = Task { [weak self] in
                        try? await Task.sleep(nanoseconds: 3_000_000_000)
                        guard !Task.isCancelled, let self else { return }
                        let expired = self.lock.withLock { () -> Bool in
                            guard self.state.generation == generation, self.state.awaitingTranscriptAtTurnEnd else { return false }
                            self.state.pendingTranscripts.removeAll()
                            return true
                        }
                        if expired { self.completeTurnAfterTranscription(generation: generation) }
                    }
                    lock.withLock { state.transcriptTimeout?.cancel(); state.transcriptTimeout = timeout }
                }
            }
        default: break
        }
    }

    private func completeTurnAfterTranscription(generation: UUID) {
        let complete = lock.withLock { () -> Bool in
            guard state.generation == generation, state.awaitingTranscriptAtTurnEnd,
                  state.pendingTranscripts.isEmpty else { return false }
            state.awaitingTranscriptAtTurnEnd = false
            state.transcriptTimeout?.cancel(); state.transcriptTimeout = nil
            return true
        }
        if complete { emit(.turnComplete) }
    }

    private func sendJSON(_ message: [String: Any], generation: UUID? = nil) async throws {
        let socket = lock.withLock { () -> URLSessionWebSocketTask? in
            if let generation, generation != state.generation { return nil }
            return state.socket
        }
        guard let socket else { throw VoiceProviderError.notConnected }
        let data = try JSONSerialization.data(withJSONObject: message)
        guard let text = String(data: data, encoding: .utf8) else { throw VoiceProviderError.encodingFailed }
        try await sender.send(text, through: socket)
    }

    private func fail(_ message: String, generation: UUID) {
        guard lock.withLock({ state.generation == generation && state.socket != nil }) else { return }
        lock.withLock { state.lastError = message }
        emit(.error(message))
        emit(.connectionStateChanged(.failed(message)))
        cleanup()
    }

    private func emit(_ event: VoiceSessionEvent) {
        lock.withLock { state.continuation }?.yield(event)
    }

    private func cleanup() {
        let old = lock.withLock { () -> State in
            let old = state
            state.socket = nil; state.session = nil; state.receiver = nil; state.timeout = nil
            state.ready = false; state.continuation = nil; state.readyContinuation = nil
            state.transcriptTimeout = nil; state.generation = UUID()
            return old
        }
        old.readyContinuation?.resume(throwing: VoiceProviderError.serviceFailure(old.lastError ?? "Voice session ended."))
        old.timeout?.cancel(); old.receiver?.cancel(); old.transcriptTimeout?.cancel()
        old.socket?.cancel(with: .normalClosure, reason: nil)
        old.session?.invalidateAndCancel()
        old.continuation?.finish()
    }

    private static func resample16To24k(_ data: Data) -> Data {
        let samples = [UInt8](data)
        let count = samples.count / 2
        guard count > 0 else { return Data() }
        var output = Data(capacity: count * 3)
        for index in 0..<(count * 3 / 2) {
            let position = Double(index) * 2 / 3
            let lower = min(Int(position), count - 1)
            let upper = min(lower + 1, count - 1)
            let first = Int16(bitPattern: UInt16(samples[lower * 2]) | UInt16(samples[lower * 2 + 1]) << 8)
            let second = Int16(bitPattern: UInt16(samples[upper * 2]) | UInt16(samples[upper * 2 + 1]) << 8)
            let fraction = position - Double(lower)
            let value = Int16(Double(first) * (1 - fraction) + Double(second) * fraction)
            let bits = UInt16(bitPattern: value)
            output.append(UInt8(bits & 0xff)); output.append(UInt8(bits >> 8))
        }
        return output
    }
}

/// Bounded, serialized writes preserve audio/tool ordering under network backpressure.
private actor RealtimeMessageSender {
    private var tail: Task<Void, Error>?
    private var queued = 0

    func send(_ message: String, through socket: URLSessionWebSocketTask) async throws {
        guard queued < 16 else { throw VoiceProviderError.sendQueueFull }
        let previous = tail
        let operation = Task {
            if let previous { _ = try? await previous.value }
            try Task.checkCancellation()
            try await socket.send(.string(message))
        }
        tail = operation
        queued += 1
        defer { queued -= 1 }
        try await operation.value
    }
}

enum VoiceProviderError: Error, LocalizedError {
    case invalidURL, encodingFailed, notConnected, sendQueueFull
    case serviceFailure(String)

    var errorDescription: String? {
        switch self {
        case .serviceFailure(let message): return message
        case .invalidURL: return "Invalid WebSocket URL"
        case .encodingFailed: return "Failed to encode voice message"
        case .notConnected: return "Not connected to voice provider"
        case .sendQueueFull: return "Voice connection is too slow. Please reconnect."
        }
    }
}
