import Foundation
import Observation

// MARK: - API Response Types

struct MeetingItem: Identifiable, Decodable, Sendable {
    let id: String
    let title: String
    let meetUrl: String
    let startsAt: Date
    let endsAt: Date?
    let status: String
    let aiSummary: String?
    let actionItems: [MeetingActionItem]?
    let recallBotId: String?
    let errorMessage: String?
}

struct MeetingActionItem: Decodable, Sendable {
    let task: String
    let owner: String?
    let dueDate: String?
}

struct MeetingTranscriptSegment: Identifiable, Decodable, Sendable {
    let id: String
    let startTime: Int
    let endTime: Int?
    let speakerName: String
    let text: String
}

struct MeetingMediaItem: Decodable, Sendable {
    let id: String
    let mediaType: String
    let url: String
}

struct MeetingDetailResponse: Decodable {
    let id: String
    let title: String
    let meetUrl: String
    let startsAt: Date
    let endsAt: Date?
    let status: String
    let aiSummary: String?
    let actionItems: [MeetingActionItem]?
    let recallBotId: String?
    let errorMessage: String?
    let media: [MeetingMediaItem]?
    let transcript: [MeetingTranscriptSegment]?
}

private struct MeetingsListResponse: Decodable {
    let meetings: [MeetingItem]
    let total: Int
}

private struct SyncResponse: Decodable {
    let synced: Int
    let total: Int
    let autoRecorded: Int
}

private struct ScheduleBotResponse: Decodable {
    let success: Bool
    let botId: String
}

struct GenerateSummaryResponse: Decodable {
    let summary: String
    let actionItems: [MeetingActionItem]
}

private struct AskQuestionResponse: Decodable {
    let answer: String
}

private struct DeleteResponse: Decodable {
    let success: Bool
}

// MARK: - Service

@MainActor
@Observable
final class MeetingsService {
    private let apiClient: TodosAPIClient

    var meetings: [MeetingItem] = []
    var isLoading = false
    var isSyncing = false
    var loadError: String? = nil
    var lastSyncedAt: Date? = nil

    /// Per-meeting "Ask about this meeting" threads, kept for the app session so
    /// navigating away and back doesn't wipe the Q&A (it was plain view @State
    /// before, resetting on every push/pop). In-memory only — cleared on relaunch.
    var qaThreads: [String: [QAMessage]] = [:]

    struct QAMessage: Identifiable, Equatable {
        let id = UUID()
        let role: String
        let content: String
    }
    private var currentStatusFilter: String? = nil
    private var currentSearchQuery: String? = nil
    private var loadGeneration: UInt64 = 0

    init(apiClient: TodosAPIClient) {
        self.apiClient = apiClient
    }

    func loadMeetings(status: String? = nil, search: String? = nil) async {
        loadGeneration &+= 1
        let generation = loadGeneration
        isLoading = true
        currentStatusFilter = status
        currentSearchQuery = search
        defer {
            if generation == loadGeneration { isLoading = false }
        }

        struct Input: Encodable {
            let status: String?
            let search: String?
            let limit: Int
        }

        do {
            let response: MeetingsListResponse = try await apiClient.trpcQuery(
                "meet.listMeetings",
                input: Input(status: status, search: search, limit: 100)
            )
            guard generation == loadGeneration, !Task.isCancelled else { return }
            meetings = response.meetings
            loadError = nil
        } catch {
            guard generation == loadGeneration, !Task.isCancelled else { return }
            if error is CancellationError || (error as? URLError)?.code == .cancelled { return }
            AppLogger.shared.log("[MeetingsService] Failed to load meetings: \(error)")
            loadError = error.localizedDescription
        }
    }

    func getMeeting(id: String) async -> MeetingDetailResponse? {
        struct Input: Encodable { let meetingId: String }
        do {
            return try await apiClient.trpcQuery("meet.getMeeting", input: Input(meetingId: id))
        } catch {
            AppLogger.shared.log("[MeetingsService] Failed to get meeting: \(error)")
            return nil
        }
    }

    func syncFromCalendar() async {
        isSyncing = true
        defer { isSyncing = false }

        do {
            let _: SyncResponse = try await apiClient.trpcMutation("meet.syncFromCalendar")
            await loadMeetings(status: currentStatusFilter, search: currentSearchQuery)
            lastSyncedAt = Date()
        } catch {
            // Mirror loadMeetings — surface to the published `loadError` so
            // observers see the failure instead of it being swallowed by print.
            AppLogger.shared.log("[MeetingsService] Failed to sync: \(error)")
            loadError = error.localizedDescription
        }
    }

    func scheduleBot(meetingId: String) async -> Bool {
        struct Input: Encodable { let meetingId: String }
        do {
            let _: ScheduleBotResponse = try await apiClient.trpcMutation(
                "meet.scheduleBot", input: Input(meetingId: meetingId)
            )
            await loadMeetings(status: currentStatusFilter, search: currentSearchQuery)
            return true
        } catch {
            AppLogger.shared.log("[MeetingsService] Failed to schedule bot: \(error)")
            return false
        }
    }

    func generateSummary(meetingId: String) async -> GenerateSummaryResponse? {
        struct Input: Encodable { let meetingId: String }
        do {
            return try await apiClient.trpcMutation(
                "meet.generateSummary", input: Input(meetingId: meetingId)
            )
        } catch {
            AppLogger.shared.log("[MeetingsService] Failed to generate summary: \(error)")
            return nil
        }
    }

    func askQuestion(meetingId: String, question: String) async -> String? {
        struct Input: Encodable { let meetingId: String; let question: String }
        do {
            let response: AskQuestionResponse = try await apiClient.trpcMutation(
                "meet.askQuestion", input: Input(meetingId: meetingId, question: question)
            )
            return response.answer
        } catch {
            AppLogger.shared.log("[MeetingsService] Failed to ask: \(error)")
            return nil
        }
    }
}
