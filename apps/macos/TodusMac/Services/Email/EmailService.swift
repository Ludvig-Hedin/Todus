import Foundation
import Observation

/// Converts the compose editor's markdown into the HTML `mail.send` expects.
/// The compose body is always plain text (the editor stores raw markdown and the
/// signature block is plain), so escaping then converting is safe — there's no
/// existing HTML to clobber. Without this the backend wraps the raw markdown as
/// `text/html`, so recipients saw literal `**bold**` / `# heading` tokens and the
/// whole message collapsed onto one line (HTML eats newlines). Conservative
/// subset matching `MacMarkdownBodyEditor`: headings, bold, italic, blockquote,
/// bullet lists, links, and line breaks. Worst case the output is still valid,
/// escaped HTML — never worse than the raw-markdown status quo.
enum EmailBodyHTML {
    static func render(_ markdown: String) -> String {
        func escape(_ s: String) -> String {
            s.replacingOccurrences(of: "&", with: "&amp;")
                .replacingOccurrences(of: "<", with: "&lt;")
                .replacingOccurrences(of: ">", with: "&gt;")
        }
        func inlineFormat(_ s: String) -> String {
            var t = escape(s)
            t = t.replacingOccurrences(of: #"\*\*(.+?)\*\*"#, with: "<strong>$1</strong>", options: .regularExpression)
            t = t.replacingOccurrences(of: #"(?<![\w*])_([^_\n]+)_(?![\w*])"#, with: "<em>$1</em>", options: .regularExpression)
            t = t.replacingOccurrences(of: #"\[([^\]]+)\]\((https?://[^\s)]+)\)"#, with: "<a href=\"$2\">$1</a>", options: .regularExpression)
            return t
        }

        var html = ""
        var inList = false
        func closeListIfNeeded() {
            if inList { html += "</ul>"; inList = false }
        }

        for line in markdown.components(separatedBy: "\n") {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("- ") || trimmed.hasPrefix("• ") {
                if !inList { html += "<ul>"; inList = true }
                html += "<li>\(inlineFormat(String(trimmed.dropFirst(2))))</li>"
                continue
            }
            closeListIfNeeded()
            if trimmed.isEmpty {
                html += "<br>"
            } else if trimmed.hasPrefix("> ") {
                html += "<blockquote>\(inlineFormat(String(trimmed.dropFirst(2))))</blockquote>"
            } else if trimmed.first == "#" {
                var level = 0
                for ch in trimmed { if ch == "#" { level += 1 } else { break } }
                if (1...3).contains(level), trimmed.dropFirst(level).first == " " {
                    let content = String(trimmed.dropFirst(level + 1))
                    html += "<h\(level)>\(inlineFormat(content))</h\(level)>"
                } else {
                    html += "\(inlineFormat(line))<br>"
                }
            } else {
                html += "\(inlineFormat(line))<br>"
            }
        }
        closeListIfNeeded()
        return html
    }
}

/// Email service that wraps TodosAPIClient for email-specific TRPC calls.
/// Manages inbox state, thread loading, and email actions (send, archive, read/unread).
///
/// The backend `mail.listThreads` only returns thread IDs (not sender/subject/snippet).
/// To get full thread details, we call `mail.get` for each thread — same approach as the web app.
@MainActor
@Observable
final class EmailService {
    private let api: TodosAPIClient

    // MARK: - State

    var threads: [EmailThread] = []
    var isLoadingThreads = false
    /// True while a background reconciliation poll is running after a forceSync that
    /// returned empty. Drives the inline "Updating" badge so the user knows fresh mail
    /// is still on its way, while the prior thread list stays visible underneath.
    var isReconciling = false
    var isLoadingThread = false
    var isSending = false
    // Default false — views call checkConnection() on appear to verify
    var hasConnection = false
    var isCheckingConnection = false
    var hasResolvedConnection = false
    /// True when the most recent `checkConnection` could NOT determine connection
    /// status (timeout / network / 5xx) rather than confirming "no connection".
    /// Lets the view show a retry affordance instead of wrongly prompting an
    /// already-connected user to "Connect Gmail".
    var connectionCheckFailed = false
    var errorMessage: String?
    /// True when a "load next page" request failed. Stops the paginator's
    /// `.onAppear` from immediately re-firing against the same cursor (a tight
    /// retry loop that hammered the backend) and drives an inline "Retry" footer.
    var paginationFailed = false
    var nextPageToken: String?
    var assistantNudges: [MailAssistantNudge] = []
    var assistantBriefing: AssistantBriefing?
    private var currentFolder = "inbox"
    struct MailboxQuery: Equatable {
        let folder: String
        let query: String?
    }
    /// Identifies the accepted server result currently shown in `threads`.
    private(set) var displayedQuery: MailboxQuery?
    /// Folder and search of the newest load request, set when it starts. The background
    /// sync reload checks this, so it can't replace a search that is still loading.
    private var latestRequestedQuery: MailboxQuery?
    /// Monotonically increases on every `loadThreads` invocation. Each call captures the
    /// generation locally and only writes the folder cache / live `threads` on its way out
    /// if it's still the latest. The live `threads` write was already guarded by
    /// `currentFolder == folder`, but the cache write was not — so a slow, superseded
    /// same-folder load could clobber a newer load's cache. Mirrors the iOS pattern.
    private var loadGeneration: UInt64 = 0
    private var cachedThreadsByFolder: [String: [EmailThread]] = [:]
    private var cachedAssistantNudgesByFolder: [String: [MailAssistantNudge]] = [:]
    private var cachedNextPageTokenByFolder: [String: String] = [:]
    private var lastConnectionCheckAt: Date?
    private let connectionCheckInterval: TimeInterval = 30
    /// Most recent **successful** `mail.forceSync`. Backend `forceReSync` is destructive
    /// (drops tables) so we coalesce repeat calls within this cooldown. Routine polls and
    /// didBecomeActive intentionally do not trigger sync — they re-read the backend DB,
    /// which is much cheaper and never produces an empty window. Only pull-to-refresh /
    /// refresh button / first-time inbox population pass `triggerSync: true`.
    private var lastForceSyncAt: Date?
    /// Routine provider syncs use the non-destructive `mail.softSync`, so they can run on
    /// launch, focus and polling. The cooldown keeps Gmail quota use bounded.
    private static let forceSyncCooldown: TimeInterval = 90
    /// Threads the user just removed from a folder (archive, delete, move). A refresh that
    /// started before the server applied the change must not put them back on screen.
    private var recentLocalRemovals: [String: (folder: String, at: Date)] = [:]
    /// Read/unread changes the user just made, re-applied over refreshes that raced them.
    private var recentReadChanges: [String: (unread: Bool, at: Date)] = [:]
    private static let localMutationWindow: TimeInterval = 60
    /// Folders `mail.softSync` can list from Gmail. Others (archive, snoozed, …) have no
    /// valid provider query and only re-read stored mail.
    private static let syncableFolders: Set<String> = ["inbox", "sent"]
    /// Detached, non-cancellable in-flight forceSync task. Detached so a loadThreads task
    /// that's been cancelled (e.g. user re-pulled while one was running) doesn't also kill
    /// the in-flight Gmail re-sync mutation.
    private var inflightForceSyncTask: Task<Bool, Never>?
    /// Hard deadline so `isReconciling` can never linger past a known ceiling even if the
    /// reconciliation loop's defer is delayed.
    private var reconciliationWatchdog: Task<Void, Never>?
    private static let reconciliationHardDeadline: TimeInterval = 60
    /// Background task that watches for the forceSync workflow to populate threads after a
    /// pull-to-refresh. Kept on the service so we can cancel it on sign-out / re-trigger.
    private var resyncReconciliationTask: Task<Void, Never>?
    /// Most recent successful `mail.rewatchGmail` mutation. Gmail push subscriptions expire
    /// after ~7 days, and a connection whose watch was lost gets stuck — no new mail
    /// arrives until the backend re-subscribes. We trigger a rewatch from the client when
    /// a refresh sees data older than `rewatchStaleThreshold` since the backend
    /// auto-rewatch only runs from `listThreads`, which won't catch the case where a
    /// client UI shows stale cache without ever hitting the backend.
    private var lastRewatchAt: Date?
    private static let rewatchCooldown: TimeInterval = 6 * 60 * 60
    private static let rewatchStaleThreshold: TimeInterval = 24 * 60 * 60

    /// In-memory thread detail cache. Populated during inbox enrichment (every
    /// `mail.get` response is stashed) AND on explicit thread open. Lets
    /// `MacEmailThreadView` paint instantly on second open and on first open
    /// when the row was prefetched during inbox load — matches iOS behavior.
    private var threadDetailCache: [String: (detail: EmailThreadDetail, at: Date)] = [:]
    /// Tracks in-flight detail fetches so a prefetch + user tap on the same id
    /// don't fire two backend round-trips.
    private var inflightDetailFetches: [String: Task<EmailThreadDetail?, Never>] = [:]
    private static let threadDetailTTL: TimeInterval = 60 * 5   // 5 min

    // MARK: - Init

    init(api: TodosAPIClient) {
        self.api = api
    }

    /// Clears all cached email state on sign-out so the next session starts fresh.
    func resetForSignOut() {
        knownInboxDatesForAlerts = nil
        latestRequestedQuery = nil
        // The next account must not be offered this account's labels for Move to….
        userLabels = []
        lastLabelsLoadAt = nil
        loadGeneration &+= 1
        displayedQuery = nil
        recentLocalRemovals = [:]
        recentReadChanges = [:]
        resyncReconciliationTask?.cancel()
        resyncReconciliationTask = nil
        reconciliationWatchdog?.cancel()
        reconciliationWatchdog = nil
        inflightForceSyncTask?.cancel()
        inflightForceSyncTask = nil
        threads = []
        nextPageToken = nil
        errorMessage = nil
        hasConnection = false
        isCheckingConnection = false
        hasResolvedConnection = false
        isReconciling = false
        isLoadingThreads = false
        assistantNudges = []
        assistantBriefing = nil
        currentFolder = "inbox"
        cachedThreadsByFolder = [:]
        cachedAssistantNudgesByFolder = [:]
        cachedNextPageTokenByFolder = [:]
        lastConnectionCheckAt = nil
        lastForceSyncAt = nil
        lastRewatchAt = nil
        threadDetailCache.removeAll()
        for (_, task) in inflightDetailFetches { task.cancel() }
        inflightDetailFetches.removeAll()
    }

    /// Asks the backend to re-arm the Gmail PubSub watch + push subscription for the
    /// active connection. Cooldown-gated to avoid flooding the backend on repeat refreshes.
    private func triggerGmailRewatchIfStale() {
        if let last = lastRewatchAt,
           Date().timeIntervalSince(last) < Self.rewatchCooldown {
            return
        }
        lastRewatchAt = Date()
        Task { [api] in
            do {
                struct RewatchResponse: Decodable { let ok: Bool? }
                let _: RewatchResponse = try await api.trpcMutation("mail.rewatchGmail")
                AppLogger.shared.log("[EmailService] rewatchGmail kicked")
            } catch {
                AppLogger.shared.log("[EmailService] rewatchGmail failed: \(error)")
            }
        }
    }

    /// Hydrates the current mailbox surface from in-memory folder caches before a network refresh.
    /// This makes repeated folder switches feel instant instead of blanking while the request runs.
    func prepareFolder(_ folder: String) {
        loadGeneration &+= 1
        currentFolder = folder
        displayedQuery = MailboxQuery(folder: folder, query: nil)
        threads = cachedThreadsByFolder[folder] ?? []
        assistantNudges = cachedAssistantNudgesByFolder[folder] ?? []
        nextPageToken = cachedNextPageTokenByFolder[folder]
        errorMessage = nil
    }

    /// Ensures the mailbox state for a folder is ready for display. Cached content is shown
    /// immediately; a refresh runs in the background unless the folder has never been loaded.
    ///
    /// First load passes `triggerSync: true` so a fresh-DB user gets actually-fresh data
    /// on entry instead of landing on an "No emails" empty state forever. Subsequent loads
    /// (when cached threads already exist) re-read the backend DB without triggering a
    /// destructive resync — the previous shape called forceSync on every folder visit,
    /// producing the "30s of stale emails after every navigation" symptom.
    func ensureMailboxReady(for folder: String) async {
        await checkConnection()
        guard hasConnection else { return }

        prepareFolder(folder)

        if threads.isEmpty {
            await loadThreads(folder: folder, refresh: true, triggerSync: true)
        } else {
            Task { [weak self] in
                await self?.loadThreads(folder: folder, refresh: true)
            }
        }
    }

    /// Polls `mail.listThreads` in the background after a forceSync that returned empty in
    /// foreground. When threads land, enriches them and updates `threads` in place — the user
    /// keeps seeing the previous inbox instead of staring at a spinner. Self-cancelling so
    /// repeated pull-to-refresh attempts don't stack.
    ///
    /// Drives `isReconciling` so the inline "Updating" badge is visible while we wait for
    /// the workflow, and the empty-state "No emails" placeholder is suppressed. A watchdog
    /// guarantees the badge clears within a hard ceiling regardless of loop progress.
    private func scheduleResyncReconciliation(
        folder: String,
        query: String?,
        input: ListThreadsInput,
        generation: UInt64
    ) {
        guard loadGeneration == generation else { return }
        resyncReconciliationTask?.cancel()
        reconciliationWatchdog?.cancel()
        isReconciling = true

        reconciliationWatchdog = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(Self.reconciliationHardDeadline * 1_000_000_000))
            guard let self, !Task.isCancelled else { return }
            if self.isReconciling {
                self.isReconciling = false
                self.resyncReconciliationTask?.cancel()
                AppLogger.shared.log("[EmailService] reconciliation watchdog tripped")
            }
        }

        resyncReconciliationTask = Task { @MainActor [weak self] in
            guard let self else { return }
            defer {
                if self.loadGeneration == generation {
                    self.isReconciling = false
                    self.reconciliationWatchdog?.cancel()
                    self.reconciliationWatchdog = nil
                }
            }
            // ~50s worst case (10 attempts × 1s sleep + per-attempt 4s listThreads ceiling).
            // Per-call timeout is critical here — the previous shape had no ceiling, so a
            // single hung trpc query could keep the badge spinning past the 60s watchdog
            // before the loop even attempted the next iteration.
            for _ in 0..<10 {
                if Task.isCancelled { return }
                try? await Task.sleep(nanoseconds: 1_000_000_000)
                if Task.isCancelled { return }
                do {
                    let resp: ListThreadsResponse = try await Self.withTimeout(seconds: 4) { [api = self.api] in
                        try await api.trpcQuery("mail.listThreads", input: input)
                    }
                    guard !resp.threads.isEmpty else { continue }
                    let enrichment = try await Self.withTimeout(seconds: 12) { [weak self] in
                        guard let self else { return EnrichmentResult(threads: [], failedIds: []) }
                        return await self.fetchThreadDetails(ids: resp.threads.map(\.id))
                    }
                    if Task.isCancelled || self.loadGeneration != generation { return }
                    let enriched = enrichment.threads
                    if !enriched.isEmpty {
                        // Staleness guard: the workflow occasionally produces a slice
                        // strictly older than what we're already showing — drop it so
                        // the user doesn't see fresh mail flip back to month-old data.
                        // Only compute `incomingNewest` from threads with a parseable
                        // date — when *every* incoming row failed to parse a date (all
                        // `.distantPast`) we have no signal to compare and would otherwise
                        // wrongly drop a perfectly fresh page.
                        let displayed = self.currentFolder == folder ? self.threads : (self.cachedThreadsByFolder[folder] ?? [])
                        let currentNewest = displayed.map(\.date).max()
                        let incomingDated = enriched.filter { $0.date > .distantPast }
                        let incomingNewest = incomingDated.map(\.date).max()
                        if let cur = currentNewest, let inc = incomingNewest, inc < cur {
                            AppLogger.shared.log(
                                "[EmailService] reconciliation dropped stale snapshot: incomingNewest=\(inc) currentNewest=\(cur)"
                            )
                            return
                        }
                        // Partial failure: some ids didn't enrich this pass. Merge the
                        // survivors over the prior set (keeping the prior row for failed
                        // ids) instead of writing the shrunk slice — otherwise those
                        // threads vanish until a clean refresh.
                        let merged = enrichment.hasFailures
                            ? Self.mergeSurvivors(into: displayed, survivors: enriched, failedIds: enrichment.failedIds)
                            : enriched
                        if query == nil {
                            self.cachedThreadsByFolder[folder] = merged
                            if let next = resp.nextPageToken {
                                self.cachedNextPageTokenByFolder[folder] = next
                            } else {
                                self.cachedNextPageTokenByFolder.removeValue(forKey: folder)
                            }
                        }
                        if self.currentFolder == folder {
                            self.threads = merged
                            self.displayedQuery = MailboxQuery(folder: folder, query: query)
                            self.nextPageToken = resp.nextPageToken
                            self.errorMessage = nil
                        }
                    }
                    return
                } catch {
                    continue
                }
            }
            if !Task.isCancelled {
                AppLogger.shared.log("[EmailService] resyncReconciliation budget exhausted folder=\(folder)")
            }
        }
    }

    /// Asks the backend to re-sync threads from Gmail. Best-effort — actual thread population
    /// happens asynchronously inside a Cloudflare Workflow, so callers should follow up with
    /// a `mail.listThreads` retry loop. Returns `true` when the mutation actually completed
    /// successfully this call so callers know whether to enter the post-sync empty-list
    /// reconciliation path.
    ///
    /// Runs as an independent top-level Task so a loadThreads cancellation doesn't kill
    /// the mutation (`Task { ... }` started inside another task does NOT inherit cancellation).
    /// `lastForceSyncAt` is only stamped on success — a cancelled / timed-out / failed sync
    /// must not lock the cooldown against the next attempt.
    @discardableResult
    private func triggerServerSync(folder: String, bypassCooldown: Bool = false) async -> Bool {
        if !bypassCooldown,
           let last = lastForceSyncAt,
           Date().timeIntervalSince(last) < Self.forceSyncCooldown {
            return false
        }
        if let existing = inflightForceSyncTask {
            return await existing.value
        }
        // Independent top-level Task: `Task { ... }` started from inside another task does
        // NOT inherit cancellation (structured cancellation only flows through TaskGroup
        // children). A loadThreads call that gets cancelled won't also cancel this
        // in-flight forceSync — the previous shape produced -999 cancellation errors that
        // locked the cooldown against a sync that never actually ran.
        // Inherits MainActor isolation from the enclosing context so capturing `api`
        // (a class) doesn't require Sendable conformance under Swift 6 strict concurrency.
        // `mail.softSync` upserts the newest provider threads without dropping the
        // mailbox tables. The previous `mail.forceSync` call wiped every folder on each
        // launch and focus, which emptied the inbox and lost Sent/Archive until rebuilt.
        let task: Task<Bool, Never> = Task { [api] in
            do {
                return try await Self.withTimeout(seconds: 15) {
                    let result: SoftSyncResponse = try await api.trpcMutation(
                        "mail.softSync",
                        input: SoftSyncInput(folder: folder, maxResults: 20)
                    )
                    return result.ok ?? true
                }
            } catch {
                AppLogger.shared.log("[EmailService] triggerServerSync error: \(error)")
                return false
            }
        }
        inflightForceSyncTask = task
        let success = await task.value
        if inflightForceSyncTask == task {
            inflightForceSyncTask = nil
        }
        if success {
            lastForceSyncAt = Date()
        }
        return success
    }

    // MARK: - Inbox

    /// Fetches threads for a given folder (default: inbox).
    /// Two-step process: get thread IDs from listThreads, then enrich each with mail.get.
    ///
    /// When `triggerSync` is true, kicks off a server-side Gmail re-sync first via `mail.forceSync`
    /// so new messages from the provider land in our DB before we list. The backend `listThreads`
    /// is otherwise a DB read and won't return new mail until something else triggers a sync.
    func loadThreads(
        folder: String = "inbox",
        query: String? = nil,
        refresh: Bool = false,
        triggerSync: Bool = false,
        bypassSyncCooldown: Bool = false
    ) async {
        // Early-out for "load next page" calls when there is no cursor — without this
        // an over-eager paginator `.onAppear` keeps firing empty cursored loads, racing
        // against the foreground refresh and burning quota.
        let requestedQuery = MailboxQuery(folder: folder, query: query)
        if !refresh && (nextPageToken == nil || displayedQuery != requestedQuery) { return }
        latestRequestedQuery = requestedQuery

        // Guard against a folder-switch race: a refresh dispatched for a folder the user
        // already navigated away from must not blow away the cursor that belongs to the
        // currently-displayed folder. We check `currentFolder == folder` BEFORE we
        // overwrite `currentFolder`, then update it so subsequent reads see the new
        // active folder.
        let isLoadingActiveFolder = currentFolder == folder
        // Pagination keeps the accepted folder and search cursor together.
        let isPaginate = !refresh && nextPageToken != nil
        let priorSearchThreads = displayedQuery == requestedQuery ? threads : []
        // Cursor for the rows already loaded below the first page; kept when a refresh
        // merges the fresh first page on top of them.
        // Read from the folder cache, which is only written on success; the live token
        // is cleared at refresh start, so an overlapping refresh would see nil.
        let priorCursor = cachedNextPageTokenByFolder[folder]
        resyncReconciliationTask?.cancel()
        reconciliationWatchdog?.cancel()
        isReconciling = false
        currentFolder = folder
        // Capture this load's generation. A newer same-folder load increments it; on our
        // way out we only write shared state (cache + live `threads`) when we're still the
        // latest, so a slow superseded load can't clobber a newer load's results.
        loadGeneration &+= 1
        let myGen = loadGeneration
        if refresh && isLoadingActiveFolder { nextPageToken = nil }
        isLoadingThreads = true
        errorMessage = nil
        paginationFailed = false

        // Stored mail is listed first; the provider sync runs afterwards in the background
        // and reloads the list when it lands, so launch never waits on Gmail.
        let shouldSync = triggerSync && query == nil && Self.syncableFolders.contains(folder)

        do {
            let input = ListThreadsInput(
                folder: folder,
                q: query,
                // 50 first-page threads — covers a couple of days of mail for most users,
                // so the inbox lands full without needing to paginate immediately.
                maxResults: 50,
                cursor: refresh ? nil : nextPageToken
            )
            // Step 1: Get thread IDs from backend (15 s budget — fits the API client's three
            // internal retries with backoff comfortably and keeps the inbox spinner from
            // outlasting that ceiling on a hung backend).
            let response: ListThreadsResponse = try await Self.withTimeout(seconds: 15) { [api] in
                try await api.trpcQuery("mail.listThreads", input: input)
            }

            // Step 2: Reuse rows whose latest message is unchanged and fetch full details
            // only for new or changed threads (20 s ceiling). Re-downloading all 50 bodies
            // on every poll and focus was the main source of list lag.
            let knownRows = Self.rowsById(threads + (cachedThreadsByFolder[folder] ?? []))
            var reusedThreads: [EmailThread] = []
            var threadIds: [String] = []
            for raw in response.threads {
                if let row = knownRows[raw.id], let received = raw.receivedDate,
                   abs(row.date.timeIntervalSince(received)) < 1 {
                    reusedThreads.append(Self.applySummary(raw, to: row))
                } else {
                    threadIds.append(raw.id)
                }
            }
            var fetched = EnrichmentResult(threads: [], failedIds: [])
            if !threadIds.isEmpty {
                fetched = try await Self.withTimeout(seconds: 20) { [weak self, threadIds] in
                    guard let self else { return EnrichmentResult(threads: [], failedIds: []) }
                    return await self.fetchThreadDetails(ids: threadIds)
                }
            }
            let enrichment = EnrichmentResult(
                threads: (fetched.threads + reusedThreads).sorted { $0.date > $1.date },
                failedIds: fetched.failedIds
            )
            let enrichedThreads = enrichment.threads

            var mergedThreads: [EmailThread]
            var resultCursor = response.nextPageToken
            if query != nil {
                // Searches may legitimately match old mail or nothing at all.
                // Inbox recovery heuristics must not replace these results.
                if refresh {
                    mergedThreads = Self.mergeSurvivors(
                        into: priorSearchThreads,
                        survivors: enrichedThreads,
                        failedIds: enrichment.failedIds
                    )
                } else {
                    let existingIds = Set(priorSearchThreads.map(\.id))
                    mergedThreads = priorSearchThreads + enrichedThreads.filter {
                        !existingIds.contains($0.id)
                    }
                }
            } else if refresh {
                // The server list is the truth for the first page. Rows the user already
                // paged in below it are kept, so a background refresh never snaps the
                // list back to 50 rows. The old "keep cache when empty" and "drop older
                // results" guards only existed for the destructive forceSync window; they
                // froze the inbox when mail was archived elsewhere.
                let cachedThreads = cachedThreadsByFolder[folder] ?? []
                let displayed = isLoadingActiveFolder ? threads : cachedThreads
                let currentNewest = displayed.map(\.date).max()
                let incomingDated = enrichedThreads.filter { $0.date > .distantPast }
                let incomingNewest = incomingDated.map(\.date).max()

                if enrichment.hasFailures {
                    // Partial enrichment: at least one `mail.get` failed transiently this
                    // refresh. Writing `enrichedThreads` would drop the failed ids until a
                    // clean refresh ("threads vanish" bug). Merge the survivors over the
                    // prior displayed set, keeping the previous row for each failed id.
                    mergedThreads = Self.mergeSurvivors(
                        into: displayed,
                        survivors: enrichedThreads,
                        failedIds: enrichment.failedIds
                    )
                    AppLogger.shared.log(
                        "[EmailService] partial refresh: merged \(enrichment.failedIds.count) failed id(s) from prior set"
                    )
                } else {
                    mergedThreads = enrichedThreads
                }

                // An explicit refresh (pull / Refresh button) shows the server's truth.
                if !bypassSyncCooldown, response.nextPageToken != nil,
                   let oldestFresh = incomingDated.map(\.date).min() {
                    let freshIds = Set(mergedThreads.map(\.id))
                    let olderLoaded = displayed.filter { !freshIds.contains($0.id) && $0.date < oldestFresh }
                    if !olderLoaded.isEmpty {
                        mergedThreads += olderLoaded
                        resultCursor = priorCursor
                    }
                }

                // Proactive Gmail watch recovery on the client when the refresh sees mail
                // older than a day. Gmail watches expire after ~7 days and a stuck connection
                // never gets new mail until something forces a re-subscribe — this is the
                // "macOS shows no emails" / "iOS stuck on 2-month-old mail" symptom.
                let referenceNewest = incomingNewest ?? currentNewest
                if let newest = referenceNewest {
                    let ageSeconds = Date().timeIntervalSince(newest)
                    if ageSeconds > Self.rewatchStaleThreshold {
                        triggerGmailRewatchIfStale()
                    }
                } else if enrichedThreads.isEmpty && displayed.isEmpty {
                    triggerGmailRewatchIfStale()
                }
            } else {
                // Dedupe by id so cursor-page overlap doesn't render the same thread twice.
                let existing = cachedThreadsByFolder[folder] ?? []
                let existingIds = Set(existing.map(\.id))
                let unique = enrichedThreads.filter { !existingIds.contains($0.id) }
                mergedThreads = existing + unique
            }

            // A newer same-folder load (higher generation) has superseded us — don't write
            // our (now stale) slice over the fresh run's cache or live state. The cache
            // write was previously ungated, so a slow superseded load could clobber a newer
            // load's cache even though the live `threads` write was guarded. Leave the
            // spinner alone too: the newer load owns `isLoadingThreads` now, so we must NOT
            // flip it off (the trailing `isLoadingThreads = false` is gen-gated below).
            try Task.checkCancellation()
            guard loadGeneration == myGen else { return }

            mergedThreads = applyRecentLocalMutations(to: mergedThreads, folder: folder)

            if query == nil {
                cachedThreadsByFolder[folder] = mergedThreads
                if let nextPageToken = resultCursor {
                    cachedNextPageTokenByFolder[folder] = nextPageToken
                } else {
                    cachedNextPageTokenByFolder.removeValue(forKey: folder)
                }
            }

            if currentFolder == folder {
                threads = mergedThreads
                displayedQuery = requestedQuery
                nextPageToken = resultCursor
            }
            // Pre-warm avatar URL cache for the threads we just received so the
            // rows render with the real avatar on first paint instead of
            // flashing initials → avatar.
            prewarmAvatars(for: enrichedThreads)
            // The inbox enrichment already populated `threadDetailCache` for
            // every thread it could load (via `assembleThreads`), so explicit
            // prefetch is only useful for the per-thread concurrent fallback
            // path. Still cheap — dedupe filters out anything already cached.
            prefetchThreadDetails(ids: enrichedThreads.map(\.id))
            if shouldSync {
                Task { [weak self] in
                    guard let self,
                          await self.triggerServerSync(folder: folder, bypassCooldown: bypassSyncCooldown),
                          self.latestRequestedQuery == MailboxQuery(folder: folder, query: nil)
                    else { return }
                    await self.loadThreads(folder: folder, refresh: true, bypassSyncCooldown: bypassSyncCooldown)
                }
            }
            if query == nil {
                await loadAssistantNudges(folder: folder)
            }
        } catch APIError.serverMessage(let message) where message == TodosAPIClient.mailConnectionExpiredMessage {
            // Gmail access expired (the app session is fine). The server cleared the
            // tokens, so show the existing Connect Gmail state instead of "sign in again".
            if loadGeneration == myGen {
                hasConnection = false
                hasResolvedConnection = true
            }
            AppLogger.shared.log("[EmailService] loadThreads: Gmail connection expired")
        } catch APIError.unauthorized {
            // Session expired (the API client already attempted one silent refresh and
            // set `authService.isSessionExpired`). Do NOT clobber `hasConnection` — that
            // misrouted to the "Connect Gmail" onboarding prompt for a user who is in
            // fact connected. Surface a session-expired message; the root view observes
            // `isSessionExpired` to drive re-auth. Gen-gated so a superseded load's error
            // doesn't overwrite a newer load's state.
            if loadGeneration == myGen {
                errorMessage = "Your session expired. Please sign in again."
                if isPaginate { paginationFailed = true }
            }
            AppLogger.shared.log("[EmailService] loadThreads unauthorized")
        } catch is CancellationError {
            // Folder switch / view torn down — not a user-facing error.
            AppLogger.shared.log("[EmailService] loadThreads cancelled")
        } catch let error as URLError where error.code == .cancelled {
            AppLogger.shared.log("[EmailService] loadThreads cancelled")
        } catch {
            if loadGeneration == myGen {
                if case EmailServiceError.timeout = error {
                    errorMessage = "Mail is taking longer than usual. Tap retry."
                } else if error is URLError {
                    errorMessage = "No internet connection."
                } else {
                    errorMessage = "Failed to load emails. Please try again."
                }
                if isPaginate { paginationFailed = true }
            }
            if case EmailServiceError.timeout = error {
                AppLogger.shared.log("[EmailService] loadThreads timed out")
            } else if let urlError = error as? URLError {
                AppLogger.shared.log("[EmailService] loadThreads network error: \(urlError)")
            } else {
                AppLogger.shared.log("[EmailService] loadThreads error: \(error)")
            }
        }

        // Only the latest load owns the spinner — a superseded load must not flip it off
        // while the newer load is still running.
        if loadGeneration == myGen {
            isLoadingThreads = false
        }
    }

    /// Outcome of an enrichment pass. `failedIds` lets `loadThreads` distinguish a
    /// clean (complete) result from a partial one where some `mail.get` calls failed
    /// transiently — a partial result must NOT overwrite the folder cache with the
    /// shrunk set, or those threads vanish until a clean refresh.
    private struct EnrichmentResult: Sendable {
        let threads: [EmailThread]
        let failedIds: [String]
        var hasFailures: Bool { !failedIds.isEmpty }
    }

    /// Re-applies removals and read changes the user made within the last minute. A
    /// refresh that was already in flight would otherwise bring an archived thread back
    /// or restore its unread dot a moment after the action.
    private func applyRecentLocalMutations(to list: [EmailThread], folder: String) -> [EmailThread] {
        let cutoff = Date().addingTimeInterval(-Self.localMutationWindow)
        recentLocalRemovals = recentLocalRemovals.filter { $0.value.at > cutoff }
        recentReadChanges = recentReadChanges.filter { $0.value.at > cutoff }
        guard !recentLocalRemovals.isEmpty || !recentReadChanges.isEmpty else { return list }
        return list.compactMap { t in
            if let removal = recentLocalRemovals[t.id], removal.folder == folder { return nil }
            guard let change = recentReadChanges[t.id], change.unread != t.unread else { return t }
            return EmailThread(
                id: t.id, subject: t.subject,
                snippet: t.snippet, from: t.from,
                date: t.date, unread: change.unread,
                messageCount: t.messageCount, labels: t.labels
            )
        }
    }

    /// Refreshes whatever mailbox is on screen (folder and search), instead of always
    /// reloading the inbox.
    func refreshVisible(triggerSync: Bool = false) async {
        let visible = displayedQuery ?? MailboxQuery(folder: currentFolder, query: nil)
        await loadThreads(
            folder: visible.folder,
            query: visible.query,
            refresh: true,
            triggerSync: triggerSync && visible.query == nil
        )
    }

    /// Drops a cached thread so the next open shows the server copy, e.g. with a reply
    /// that was just sent.
    func invalidateThreadDetail(id: String) {
        threadDetailCache.removeValue(forKey: id)
    }

    /// The server stores a sent reply in the background (and up to 15 s later with undo
    /// send), so a copy fetched right away can miss it. Drop the cached copy again after
    /// those windows so the next open shows the reply.
    func invalidateThreadDetailAfterSend(id: String) {
        invalidateThreadDetail(id: id)
        Task { [weak self] in
            for delay in [3, 18] {
                try? await Task.sleep(for: .seconds(delay))
                self?.invalidateThreadDetail(id: id)
            }
        }
    }

    /// A thread that arrived since the last new-mail check.
    struct NewMailAlert {
        let threadId: String
        let from: String
        let subject: String
    }

    /// Called with unread inbox threads first seen by `checkForNewMail`.
    var onNewMail: (([NewMailAlert]) -> Void)?
    /// Latest message time per inbox thread seen by the new-mail check; nil until the
    /// first check sets a baseline, so launch never alerts for mail already there. A
    /// later time on a known thread is a new reply and alerts too.
    private var knownInboxDatesForAlerts: [String: String]?

    /// Background new-mail check. Lists the newest stored inbox summaries without
    /// touching the visible list (optionally after a provider sync), then reports
    /// unread threads that are new or have a newer message than last seen.
    func checkForNewMail(notify: Bool, syncFirst: Bool) async {
        guard hasConnection else { return }
        if syncFirst { _ = await triggerServerSync(folder: "inbox") }
        do {
            let input = ListThreadsInput(folder: "inbox", q: nil, maxResults: 20, cursor: nil)
            let response: ListThreadsResponse = try await Self.withTimeout(seconds: 15) { [api] in
                try await api.trpcQuery("mail.listThreads", input: input)
            }
            let latest = Dictionary(
                response.threads.map { ($0.id, $0.latestReceivedOn ?? "") },
                uniquingKeysWith: { first, _ in first }
            )
            defer { knownInboxDatesForAlerts = (knownInboxDatesForAlerts ?? [:]).merging(latest) { _, new in new } }
            guard notify, let known = knownInboxDatesForAlerts else { return }
            let alerts = response.threads
                .filter { raw in
                    guard raw.hasUnread ?? false else { return false }
                    guard let seen = known[raw.id] else { return true }
                    // ISO-8601 UTC strings from the server compare in time order.
                    return (raw.latestReceivedOn ?? "") > seen
                }
                .map { raw in
                    NewMailAlert(
                        threadId: raw.id,
                        from: raw.latestSender.map { $0.name.isEmpty ? $0.email : $0.name } ?? "New mail",
                        subject: raw.latestSubject ?? ""
                    )
                }
            if !alerts.isEmpty { onNewMail?(alerts) }
        } catch {
            AppLogger.shared.log("[EmailService] checkForNewMail error: \(error)")
        }
    }

    private static func rowsById(_ rows: [EmailThread]) -> [String: EmailThread] {
        var byId: [String: EmailThread] = [:]
        for row in rows where byId[row.id] == nil { byId[row.id] = row }
        return byId
    }

    /// Refreshes a reused row's read and system-label state from the list summary.
    private static func applySummary(_ raw: RawThread, to row: EmailThread) -> EmailThread {
        var labels = row.labels
        if let ids = raw.labelIds {
            for system in ["STARRED", "IMPORTANT", "INBOX", "UNREAD"] {
                labels.removeAll { $0 == system }
                if ids.contains(system) { labels.append(system) }
            }
        }
        return EmailThread(
            id: row.id, subject: row.subject,
            snippet: row.snippet, from: row.from,
            date: row.date, unread: raw.hasUnread ?? row.unread,
            messageCount: row.messageCount, labels: labels
        )
    }

    /// Merges freshly-enriched `survivors` with the `prior` set, keeping the prior
    /// `EmailThread` for any id in `failedIds` (its `mail.get` failed this pass). Survivors
    /// win on id collisions so updated rows reflect the latest fetch. Result is sorted
    /// newest-first to preserve the inbox's display ordering. Prevents a transient per-item
    /// failure from dropping that thread out of the cached/displayed set.
    private static func mergeSurvivors(
        into prior: [EmailThread],
        survivors: [EmailThread],
        failedIds: [String]
    ) -> [EmailThread] {
        let survivorIds = Set(survivors.map(\.id))
        let failedSet = Set(failedIds)
        // Carry over only the prior rows for ids that failed this pass and aren't already
        // present among the survivors (a survivor with the same id supersedes the old row).
        let carried = prior.filter { failedSet.contains($0.id) && !survivorIds.contains($0.id) }
        return (survivors + carried).sorted { $0.date > $1.date }
    }

    /// Fetches full details for multiple threads via a single batched `mail.get` request.
    /// On batch failure, falls back to per-thread concurrent fetches so a transient failure
    /// doesn't blank the inbox.
    private func fetchThreadDetails(ids: [String]) async -> EnrichmentResult {
        guard !ids.isEmpty else { return EnrichmentResult(threads: [], failedIds: []) }

        do {
            let inputs = ids.map { GetThreadInput(id: $0) }
            let results: [Result<GetThreadResponse, Error>] =
                try await api.trpcBatchQuery("mail.get", inputs: inputs)
            return assembleThreads(ids: ids, results: results)
        } catch {
            AppLogger.shared.log("[EmailService] Batch mail.get failed; falling back to per-thread: \(error)")
            return await fetchThreadDetailsConcurrent(ids: ids)
        }
    }

    private func assembleThreads(ids: [String], results: [Result<GetThreadResponse, Error>]) -> EnrichmentResult {
        var threads: [EmailThread] = []
        threads.reserveCapacity(ids.count)
        var failedIds: [String] = []
        let now = Date()
        for (i, result) in results.enumerated() {
            switch result {
            case .success(let detail):
                // Stash full detail so opening the thread is zero-latency.
                threadDetailCache[ids[i]] = (detail, now)
                guard let latest = detail.latest ?? detail.messages.last else {
                    // No renderable message — treat as a soft failure so the prior
                    // cached row for this id is preserved rather than dropped.
                    failedIds.append(ids[i])
                    continue
                }
                threads.append(EmailThread(
                    id: ids[i],
                    subject: latest.subject,
                    snippet: latest.plainText ?? "",
                    from: latest.from,
                    date: latest.date,
                    unread: detail.hasUnread ?? false,
                    messageCount: detail.totalReplies ?? detail.messages.count,
                    labels: detail.labels?.map(\.name) ?? []
                ))
            case .failure(let err):
                AppLogger.shared.log("[EmailService] thread \(ids[i]) failed in batch: \(err)")
                failedIds.append(ids[i])
            }
        }
        return EnrichmentResult(
            threads: threads.sorted { $0.date > $1.date },
            failedIds: failedIds
        )
    }

    /// Fallback path used when the batch endpoint itself fails. Fans out N concurrent calls
    /// in groups of 8 to avoid URLSession connection saturation.
    private func fetchThreadDetailsConcurrent(ids: [String]) async -> EnrichmentResult {
        let batchSize = 8
        var allResults = [(Int, EmailThread?)]()
        allResults.reserveCapacity(ids.count)

        for batchStart in stride(from: 0, to: ids.count, by: batchSize) {
            let batchEnd = min(batchStart + batchSize, ids.count)
            let batchIds = Array(ids[batchStart..<batchEnd])

            let batchResults: [(Int, EmailThread?)] = await withTaskGroup(of: (Int, EmailThread?).self) { group in
                for (localIndex, id) in batchIds.enumerated() {
                    let globalIndex = batchStart + localIndex
                    group.addTask {
                        await self.fetchSingleThread(id: id, index: globalIndex)
                    }
                }
                var collected = [(Int, EmailThread?)]()
                for await result in group {
                    collected.append(result)
                }
                return collected
            }
            allResults.append(contentsOf: batchResults)
        }

        let ordered = allResults.sorted { $0.0 < $1.0 }
        let threads = ordered.compactMap(\.1).sorted { $0.date > $1.date }
        // A nil EmailThread at a given index means that id failed (or had no
        // renderable message). Map those back to ids so the caller can preserve
        // the prior cached rows for them.
        let failedIds = ordered.filter { $0.1 == nil }.compactMap { ids.indices.contains($0.0) ? ids[$0.0] : nil }
        return EnrichmentResult(threads: threads, failedIds: failedIds)
    }

    /// Fetches a single thread's details and builds an EmailThread summary from the latest message.
    private func fetchSingleThread(id: String, index: Int) async -> (Int, EmailThread?) {
        do {
            let input = GetThreadInput(id: id)
            let detail: GetThreadResponse = try await api.trpcQuery("mail.get", input: input)

            // Stash full detail so opening the thread is zero-latency.
            threadDetailCache[id] = (detail, Date())

            // Use the latest non-draft message for the thread summary
            guard let latest = detail.latest ?? detail.messages.last else {
                return (index, nil)
            }

            let thread = EmailThread(
                id: id,
                subject: latest.subject,
                snippet: latest.plainText ?? "",
                from: latest.from,
                date: latest.date,
                unread: detail.hasUnread ?? false,
                messageCount: detail.totalReplies ?? detail.messages.count,
                labels: detail.labels?.map(\.name) ?? []
            )
            return (index, thread)
        } catch {
            AppLogger.shared.log("[EmailService] Failed to fetch thread \(id): \(error)")
            return (index, nil)
        }
    }

    /// Returns a cached thread detail when present and fresh enough. Lets
    /// `MacEmailThreadView` paint instantly on second open without waiting on
    /// the `mail.get` round-trip.
    func cachedThreadDetail(id: String) -> EmailThreadDetail? {
        guard let entry = threadDetailCache[id] else { return nil }
        if Date().timeIntervalSince(entry.at) > Self.threadDetailTTL {
            threadDetailCache.removeValue(forKey: id)
            return nil
        }
        return entry.detail
    }

    /// Fetches a single thread with all messages. Cache-first: a fresh hit
    /// returns immediately and kicks a silent background refresh so the cached
    /// copy self-heals if it grew stale during a long-open thread session.
    func loadThread(id: String) async -> EmailThreadDetail? {
        if let cached = cachedThreadDetail(id: id) {
            // Self-heal in background so a slightly-stale entry doesn't linger
            // across a long thread view session. Errors swallowed; the cached
            // view stays on screen.
            Task { [weak self] in _ = await self?.fetchThreadDetail(id: id, updateLoadingState: false) }
            return cached
        }

        isLoadingThread = true
        errorMessage = nil
        defer { isLoadingThread = false }

        let detail = await fetchThreadDetail(id: id, updateLoadingState: true)
        // A foreground-opened thread may join an in-flight *prefetch* whose
        // `updateLoadingState` was false (BH-0601-2). In that case `fetchThreadDetail`
        // swallows the error and never sets `errorMessage`, so a failed open showed a
        // blank pane with no error. Backstop here: if we asked to surface loading state
        // and got nil with no message already set, show the generic failure.
        if detail == nil, errorMessage == nil {
            errorMessage = "Failed to load thread."
        }
        return detail
    }

    /// Warms the in-memory cache for the first N inbox threads so user clicks
    /// land on pre-fetched data. Fire-and-forget; failures are silently
    /// ignored. Called after a successful `loadThreads` for the inbox.
    func prefetchThreadDetails(ids: [String], limit: Int = 8) {
        let toFetch = ids
            .prefix(limit)
            .filter { cachedThreadDetail(id: $0) == nil && inflightDetailFetches[$0] == nil }
        for id in toFetch {
            Task { [weak self] in _ = await self?.fetchThreadDetail(id: id, updateLoadingState: false) }
        }
    }

    /// Shared fetch path used by both `loadThread` and prefetch. Dedupes
    /// concurrent fetches of the same id so a prefetch and a user-driven open
    /// don't fire two API calls. 20s watchdog so a hung backend cannot keep
    /// the thread spinner alive past a sane ceiling.
    @discardableResult
    private func fetchThreadDetail(id: String, updateLoadingState: Bool) async -> EmailThreadDetail? {
        if let existing = inflightDetailFetches[id] {
            return await existing.value
        }

        let task = Task<EmailThreadDetail?, Never> { [weak self] in
            guard let self else { return nil }
            let fetchTask = Task { () -> GetThreadResponse in
                let input = GetThreadInput(id: id)
                return try await self.api.trpcQuery("mail.get", input: input)
            }
            let watchdog = Task { [fetchTask] in
                try? await Task.sleep(nanoseconds: 20 * 1_000_000_000)
                fetchTask.cancel()
            }
            defer { watchdog.cancel() }

            do {
                let detail = try await fetchTask.value
                self.threadDetailCache[id] = (detail, Date())
                return detail
            } catch is CancellationError {
                AppLogger.shared.log("[EmailService] loadThread(\(id)) cancelled — likely 20s watchdog timeout")
                if updateLoadingState {
                    self.errorMessage = "Thread is taking too long to load. Try again."
                }
                return nil
            } catch let urlError as URLError where urlError.code == .cancelled {
                AppLogger.shared.log("[EmailService] loadThread(\(id)) URLSession cancelled by watchdog")
                if updateLoadingState {
                    self.errorMessage = "Thread is taking too long to load. Try again."
                }
                return nil
            } catch {
                AppLogger.shared.log("[EmailService] loadThread(\(id)) failed: \(error)")
                if updateLoadingState {
                    self.errorMessage = Self.friendlyThreadLoadMessage(for: error)
                }
                return nil
            }
        }
        inflightDetailFetches[id] = task
        let result = await task.value
        inflightDetailFetches.removeValue(forKey: id)
        return result
    }

    /// Pre-warms the avatar cache for a slice of inbox threads. Fire-and-
    /// forget. Mirrors iOS so rows render with the real avatar on first paint
    /// instead of flashing initials → avatar.
    func prewarmAvatars(for threads: [EmailThread], limit: Int = 50) {
        let slice = Array(threads.prefix(limit))
        Task { @MainActor in
            for thread in slice {
                await MacAvatarCache.shared.resolveIfNeeded(
                    email: thread.from.email,
                    name: thread.from.name,
                    api: api
                )
            }
        }
    }

    /// Same translation pipeline as the iOS app: surface the backend's tRPC error
    /// message when present so a transient shard miss or a re-sync window doesn't
    /// surface as a generic "Failed to load thread."
    private static func friendlyThreadLoadMessage(for error: Error) -> String {
        if let apiError = error as? APIError {
            switch apiError {
            case .unauthorized:
                return "Sign in expired. Please sign in again."
            case .httpError(let code, _) where code == 404:
                return "This thread is no longer available."
            case .httpError(let code, let body) where (500..<600).contains(code):
                if let detail = parseTRPCErrorMessage(body) {
                    return "Mail service: \(detail). Try again."
                }
                return "Mail service is unavailable. Try again in a moment."
            case .httpError(_, let body):
                if let detail = parseTRPCErrorMessage(body) {
                    return detail
                }
            default:
                break
            }
        }
        if let urlError = error as? URLError {
            switch urlError.code {
            case .timedOut:
                return "Thread is taking too long to load. Pull to retry."
            case .notConnectedToInternet, .networkConnectionLost:
                return "You're offline. Reconnect and try again."
            default:
                break
            }
        }
        return "Failed to load thread."
    }

    /// Parses a tRPC HTTP error body of shape
    /// `{ "error": { "json": { "message": "..." } } }` and returns the message string,
    /// or nil if the body isn't a tRPC envelope.
    private static func parseTRPCErrorMessage(_ body: String?) -> String? {
        guard let body, let data = body.data(using: .utf8) else { return nil }
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let err = obj["error"] as? [String: Any],
              let json = err["json"] as? [String: Any],
              let message = json["message"] as? String,
              !message.isEmpty else {
            return nil
        }
        return message
    }

    func loadAssistant(threadId: String) async -> AssistantThreadContext? {
        do {
            return try await api.trpcQuery("assistant.getThreadContext", input: AssistantThreadInput(threadId: threadId))
        } catch {
            AppLogger.shared.log("[EmailService] loadAssistant error: \(error)")
            return nil
        }
    }

    func loadAssistantNudges(folder: String = "inbox") async {
        do {
            let response: AssistantOpenLoopsResponse = try await api.trpcQuery(
                "assistant.listOpenLoops",
                input: AssistantOpenLoopsInput(limit: 20)
            )
            let nudges = Self.buildNudges(from: response.loops)
            cachedAssistantNudgesByFolder[folder] = nudges
            if currentFolder == folder {
                assistantNudges = nudges
            }
        } catch {
            if error.isURLCancellation { return }
            AppLogger.shared.log("[EmailService] loadAssistantNudges error: \(error)")
        }
    }

    func loadAssistantBriefing() async -> AssistantBriefing? {
        do {
            let briefing: AssistantBriefing = try await api.trpcQuery("assistant.getBriefing")
            assistantBriefing = briefing
            return briefing
        } catch {
            if error.isURLCancellation { return nil }
            AppLogger.shared.log("[EmailService] loadAssistantBriefing error: \(error)")
            return nil
        }
    }

    // MARK: - Briefing trust loop
    //
    // Per-row dismiss / snooze / done actions for the Home briefing. The user's
    // biggest complaint with the briefing is that misclassified rows (Voi receipt
    // as "Needs You") have no removal path — the screen feels permanently noisy.
    // These mutations let the user prune wrong rows immediately and feed the
    // classifier a `wrong` / `completed` signal at the same time.

    func dismissBriefingOpenLoop(id: String, threadId: String?, feedback: String = "wrong") async {
        removeOpenLoopLocally(id: id)
        do {
            let _: AssistantSimpleSuccess = try await api.trpcMutation(
                "assistant.dismissOpenLoop",
                input: AssistantOpenLoopIdInput(openLoopId: id)
            )
        } catch {
            AppLogger.shared.log("[EmailService] dismissBriefingOpenLoop error: \(error)")
        }
        await recordAssistantFeedback(targetType: "open_loop", targetId: id, feedback: feedback)
    }

    func completeBriefingOpenLoop(id: String, threadId: String?) async {
        removeOpenLoopLocally(id: id)
        await recordAssistantFeedback(targetType: "open_loop", targetId: id, feedback: "completed")
    }

    func snoozeBriefingOpenLoop(id: String, threadId: String?, until: Date) async {
        removeOpenLoopLocally(id: id)
        let iso = ISO8601DateFormatter().string(from: until)
        do {
            let _: AssistantSimpleSuccess = try await api.trpcMutation(
                "assistant.snoozeOpenLoop",
                input: AssistantSnoozeOpenLoopInput(openLoopId: id, until: iso)
            )
        } catch {
            AppLogger.shared.log("[EmailService] snoozeBriefingOpenLoop error: \(error)")
        }
    }

    func dismissBriefingPreparedAction(id: String, threadId: String?, feedback: String = "wrong") async {
        removePreparedActionLocally(id: id)
        do {
            let _: AssistantSimpleSuccess = try await api.trpcMutation(
                "assistant.dismissPreparedAction",
                input: AssistantPreparedActionIdInput(actionId: id)
            )
        } catch {
            AppLogger.shared.log("[EmailService] dismissBriefingPreparedAction error: \(error)")
        }
        await recordAssistantFeedback(targetType: "prepared_action", targetId: id, feedback: feedback)
    }

    func recordAssistantFeedback(targetType: String, targetId: String, feedback: String, note: String? = nil) async {
        do {
            let _: AssistantSimpleSuccess = try await api.trpcMutation(
                "assistant.recordFeedback",
                input: AssistantFeedbackInput(
                    targetType: targetType,
                    targetId: targetId,
                    feedback: feedback,
                    note: note
                )
            )
        } catch {
            AppLogger.shared.log("[EmailService] recordAssistantFeedback error: \(error)")
        }
    }

    private func removeOpenLoopLocally(id: String) {
        guard var briefing = assistantBriefing else { return }
        briefing = AssistantBriefing(
            generatedAt: briefing.generatedAt,
            today: AssistantBriefing.Today(
                nextEvent: briefing.today.nextEvent,
                topTask: briefing.today.topTask,
                urgentReply: (briefing.today.urgentReply?.id == id) ? nil : briefing.today.urgentReply
            ),
            topPriorities: briefing.topPriorities.filter { $0.id != id },
            needsYou: briefing.needsYou.filter { $0.id != id },
            waitingOn: briefing.waitingOn.filter { $0.id != id },
            prepared: briefing.prepared,
            upcomingMeetings: briefing.upcomingMeetings,
            changedSinceLastTime: briefing.changedSinceLastTime
        )
        assistantBriefing = briefing
    }

    private func removePreparedActionLocally(id: String) {
        guard var briefing = assistantBriefing else { return }
        briefing = AssistantBriefing(
            generatedAt: briefing.generatedAt,
            today: briefing.today,
            topPriorities: briefing.topPriorities.filter { $0.id != id },
            needsYou: briefing.needsYou,
            waitingOn: briefing.waitingOn,
            prepared: briefing.prepared.filter { $0.id != id },
            upcomingMeetings: briefing.upcomingMeetings,
            changedSinceLastTime: briefing.changedSinceLastTime
        )
        assistantBriefing = briefing
    }

    func createAssistantTask(threadId: String, suggestion: MailAssistantSuggestedTask) async -> Bool {
        do {
            let _: MailAssistantTaskCreateResponse = try await api.trpcMutation(
                "mailAssistant.createTaskFromSuggestion",
                input: MailAssistantCreateTaskInput(threadId: threadId, task: suggestion)
            )
            return true
        } catch {
            AppLogger.shared.log("[EmailService] createAssistantTask error: \(error)")
            return false
        }
    }

    func createAssistantEvent(threadId: String, suggestion: MailAssistantSuggestedEvent) async -> Bool {
        guard suggestion.startAt != nil, suggestion.endAt != nil else { return false }

        do {
            let _: MailAssistantEventCreateResponse = try await api.trpcMutation(
                "mailAssistant.createEventFromSuggestion",
                input: MailAssistantCreateEventInput(threadId: threadId, event: suggestion)
            )
            return true
        } catch {
            AppLogger.shared.log("[EmailService] createAssistantEvent error: \(error)")
            return false
        }
    }

    func generateAssistantDraft(threadId: String) async -> MailAssistantDraftResult? {
        do {
            return try await api.trpcMutation(
                "mailAssistant.generateDraft",
                input: MailAssistantDraftInput(threadId: threadId, openInComposer: true)
            )
        } catch {
            AppLogger.shared.log("[EmailService] generateAssistantDraft error: \(error)")
            return nil
        }
    }

    // MARK: - Connections

    /// Check if the user has any email connections (Gmail/Outlook).
    /// Pass `force: true` during the connect-gmail flow to bypass the 30s cache —
    /// the backend hook that creates the connection runs asynchronously after OAuth,
    /// so callers polling for a just-created connection must skip the cache.
    func checkConnection(force: Bool = false) async {
        let now = Date()
        if !force,
           let lastConnectionCheckAt,
           now.timeIntervalSince(lastConnectionCheckAt) < connectionCheckInterval,
           hasResolvedConnection {
            return
        }

        isCheckingConnection = true
        defer {
            isCheckingConnection = false
            hasResolvedConnection = true
        }

        do {
            // Bound the connection check so a hung network can't trap the inbox indefinitely
            // — the inbox view's `.task` awaits this, and without a ceiling the user sits
            // on the connection-checking placeholder until URLSession's default timeout
            // (~60s+) eventually fires.
            let response: ConnectionsResponse = try await Self.withTimeout(seconds: 8) { [api] in
                try await api.trpcQuery("connections.list")
            }
            // Only a *successful* response is authoritative about connection state.
            hasConnection = !response.connections.isEmpty
            connectionCheckFailed = false
            lastConnectionCheckAt = now
        } catch {
            // Couldn't verify (timeout / offline / 5xx). Do NOT downgrade a
            // previously-confirmed connection to the "Connect Gmail" prompt — that
            // parked connected users on the onboarding state on any flaky network.
            // Mark the failure so the view can offer a retry instead. `hasConnection`
            // is left untouched: if it was true it stays true (inbox keeps loading);
            // if it was never resolved it stays false but the failure flag routes the
            // view to a retry state rather than the connect prompt.
            connectionCheckFailed = true
            AppLogger.shared.log("[EmailService] checkConnection failed (status unknown): \(error)")
        }
    }

    /// Errors specific to EmailService's internal orchestration.
    private enum EmailServiceError: Error {
        /// `withTimeout` budget elapsed before `operation` produced a result.
        case timeout
    }

    /// Race `operation` against a wall-clock timer. If `operation` doesn't complete within
    /// `seconds`, it's cancelled and `EmailServiceError.timeout` is thrown. Used to bound
    /// network calls so a hung backend can never trap the UI past a known ceiling.
    private static func withTimeout<T: Sendable>(
        seconds: TimeInterval,
        _ operation: @escaping @Sendable () async throws -> T
    ) async throws -> T {
        try await withThrowingTaskGroup(of: T.self) { group in
            group.addTask {
                try await operation()
            }
            group.addTask {
                try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
                throw EmailServiceError.timeout
            }
            defer { group.cancelAll() }
            guard let first = try await group.next() else {
                throw EmailServiceError.timeout
            }
            return first
        }
    }

    /// Initiates Gmail OAuth connection. Mirrors the web app's
    /// `authClient.linkSocial({ provider: 'google' })` flow: always opens a fresh
    /// Google OAuth consent session via the native link-social bridge so the
    /// backend's `account.create.after` / `account.update.after` hooks persist a
    /// connection row for the current user. We then poll `connections.list`
    /// until the row appears (the hook runs asynchronously after the redirect).
    @discardableResult
    func connectGmail(authService: AuthService) async -> Bool {
        errorMessage = nil

        do {
            if authService.isAuthenticated {
                try await authService.linkSocialAccount(provider: "google")
            } else {
                await authService.signInWithGoogle()
                if !authService.isAuthenticated {
                    errorMessage = authService.lastErrorMessage
                        ?? "Sign in was not completed. Please try again."
                    return false
                }
            }
        } catch {
            errorMessage = authService.lastErrorMessage
                ?? "Could not open Google sign-in. Please try again."
            return false
        }

        var attempt = 0
        let maxAttempts = 12
        while attempt < maxAttempts {
            await checkConnection(force: true)
            if hasConnection { break }
            attempt += 1
            if attempt < maxAttempts {
                try? await Task.sleep(nanoseconds: 750_000_000)
            }
        }

        if hasConnection {
            await loadThreads(refresh: true)
            return true
        }

        errorMessage = "Still connecting — refresh in a moment to confirm."
        return false
    }

    // MARK: - Actions

    func sendEmail(_ draft: EmailDraft, clientSendId: String? = nil) async -> Bool {
        isSending = true
        errorMessage = nil
        defer { isSending = false }

        do {
            // Forward the optional from-connection so multi-account sends actually leave
            // from the picked inbox. Empty strings collapse to nil so we don't pin sends
            // to a blank account id when the field was never populated — mirrors the
            // same normalization MacDraftService applies for the compose flow.
            let normalizedConnectionId = draft.fromConnectionId?
                .trimmingCharacters(in: .whitespacesAndNewlines)
            let normalizedFromEmail = draft.fromEmail?
                .trimmingCharacters(in: .whitespacesAndNewlines)
            let input = SendEmailInput(
                to: draft.to.map { SendRecipient(email: $0) },
                cc: draft.cc.isEmpty ? nil : draft.cc.map { SendRecipient(email: $0) },
                bcc: draft.bcc.isEmpty ? nil : draft.bcc.map { SendRecipient(email: $0) },
                subject: draft.subject,
                message: EmailBodyHTML.render(draft.body),
                threadId: draft.replyToThreadId,
                isForward: draft.isForward ? true : nil,
                connectionId: (normalizedConnectionId?.isEmpty ?? true) ? nil : normalizedConnectionId,
                fromEmail: (normalizedFromEmail?.isEmpty ?? true) ? nil : normalizedFromEmail,
                headers: draft.replyHeaders.isEmpty ? nil : draft.replyHeaders,
                clientSendId: clientSendId
            )
            let response: SendResponse = try await api.trpcMutation("mail.send", input: input)
            // The backend returns HTTP 200 for recoverable failures (undo-send /
            // scheduled-send KV write, invalid scheduleAt) as `{ success: false,
            // error }` — the SAME shape as a success `{ success: true }`, so it
            // decodes into `SendResponse` either way and the only signal is the
            // `success` value (matches iOS's `SendResponse`). Without this guard a
            // failed send reports as sent, the compose sheet closes, and the
            // autosaved draft is cleared — silently losing the user's message.
            guard response.success else {
                errorMessage = response.error ?? "Failed to send email."
                return false
            }
            if let threadId = draft.replyToThreadId { invalidateThreadDetailAfterSend(id: threadId) }
            return true
        } catch {
            errorMessage = "Failed to send email."
            return false
        }
    }

    /// Apply read state to both the visible list and the folder cache so a
    /// folder switch doesn't re-hydrate the unread dot from the stale cache.
    private func applyReadState(ids: [String], unread: Bool) {
        let now = Date()
        for id in ids { recentReadChanges[id] = (unread, now) }
        let mutate: (EmailThread) -> EmailThread = { t in
            EmailThread(
                id: t.id, subject: t.subject,
                snippet: t.snippet, from: t.from,
                date: t.date, unread: unread,
                messageCount: t.messageCount, labels: t.labels
            )
        }
        for i in threads.indices where ids.contains(threads[i].id) {
            threads[i] = mutate(threads[i])
        }
        var cache = cachedThreadsByFolder[currentFolder] ?? []
        for i in cache.indices where ids.contains(cache[i].id) {
            cache[i] = mutate(cache[i])
        }
        cachedThreadsByFolder[currentFolder] = cache

        // A thread opened from search (or any surface not in the current
        // `threads` list) only lives in `threadDetailCache`. Patch its
        // `hasUnread` flag too so re-opening it — or returning to a list that
        // reads from the cache — reflects the read state instead of showing a
        // stale unread dot.
        for id in ids {
            guard let entry = threadDetailCache[id] else { continue }
            let d = entry.detail
            let patched = EmailThreadDetail(
                messages: d.messages,
                latest: d.latest,
                hasUnread: unread,
                totalReplies: d.totalReplies,
                labels: d.labels
            )
            threadDetailCache[id] = (patched, entry.at)
        }
    }

    /// Optimistically toggle the STARRED label per thread so the star UI flips
    /// immediately (the row reads `labels.contains("STARRED")`).
    private func applyStarState(ids: [String]) {
        let mutate: (EmailThread) -> EmailThread = { t in
            var labels = t.labels
            if labels.contains("STARRED") {
                labels.removeAll { $0 == "STARRED" }
            } else {
                labels.append("STARRED")
            }
            return EmailThread(
                id: t.id, subject: t.subject,
                snippet: t.snippet, from: t.from,
                date: t.date, unread: t.unread,
                messageCount: t.messageCount, labels: labels
            )
        }
        for i in threads.indices where ids.contains(threads[i].id) {
            threads[i] = mutate(threads[i])
        }
        var cache = cachedThreadsByFolder[currentFolder] ?? []
        for i in cache.indices where ids.contains(cache[i].id) {
            cache[i] = mutate(cache[i])
        }
        cachedThreadsByFolder[currentFolder] = cache
    }

    /// Reverts the `threadDetailCache` `hasUnread` flag for `ids` on an
    /// optimistic-action rollback. Keeps the detail cache (which drives
    /// search-opened threads) in sync with the list/cache snapshot restore.
    private func revertDetailCacheReadState(ids: [String], unread: Bool) {
        for id in ids {
            guard let entry = threadDetailCache[id] else { continue }
            let d = entry.detail
            let patched = EmailThreadDetail(
                messages: d.messages,
                latest: d.latest,
                hasUnread: unread,
                totalReplies: d.totalReplies,
                labels: d.labels
            )
            threadDetailCache[id] = (patched, entry.at)
        }
    }

    func markAsRead(ids: [String]) async {
        // Optimistic apply, rollback on failure.
        let snapshot = threads.filter { ids.contains($0.id) }
        applyReadState(ids: ids, unread: false)
        do {
            let _: EmailEmptyResponse = try await api.trpcMutation("mail.markAsRead", input: IdsInput(ids: ids))
        } catch {
            // Restore prior unread state from snapshot (only flips ones we changed).
            for s in snapshot {
                if let i = threads.firstIndex(where: { $0.id == s.id }) {
                    threads[i] = s
                }
                if var cache = cachedThreadsByFolder[currentFolder],
                   let j = cache.firstIndex(where: { $0.id == s.id }) {
                    cache[j] = s
                    cachedThreadsByFolder[currentFolder] = cache
                }
            }
            for id in ids { recentReadChanges.removeValue(forKey: id) }
            // Search-opened threads only live in the detail cache — revert there too.
            revertDetailCacheReadState(ids: ids, unread: true)
            errorMessage = "Could not mark as read. Please try again."
            AppLogger.shared.log("[EmailService] markAsRead error: \(error)")
        }
    }

    func markAsUnread(ids: [String]) async {
        let snapshot = threads.filter { ids.contains($0.id) }
        applyReadState(ids: ids, unread: true)
        do {
            let _: EmailEmptyResponse = try await api.trpcMutation("mail.markAsUnread", input: IdsInput(ids: ids))
        } catch {
            for s in snapshot {
                if let i = threads.firstIndex(where: { $0.id == s.id }) {
                    threads[i] = s
                }
                if var cache = cachedThreadsByFolder[currentFolder],
                   let j = cache.firstIndex(where: { $0.id == s.id }) {
                    cache[j] = s
                    cachedThreadsByFolder[currentFolder] = cache
                }
            }
            for id in ids { recentReadChanges.removeValue(forKey: id) }
            // Search-opened threads only live in the detail cache — revert there too.
            revertDetailCacheReadState(ids: ids, unread: false)
            errorMessage = "Could not mark as unread. Please try again."
            AppLogger.shared.log("[EmailService] markAsUnread error: \(error)")
        }
    }

    /// Remove ids from both the visible list and the folder cache so the
    /// removed threads don't reappear after a folder switch.
    private func removeThreads(ids: [String]) -> [EmailThread] {
        let now = Date()
        for id in ids { recentLocalRemovals[id] = (currentFolder, now) }
        let snapshot = threads.filter { ids.contains($0.id) }
        threads.removeAll { ids.contains($0.id) }
        var cache = cachedThreadsByFolder[currentFolder] ?? []
        cache.removeAll { ids.contains($0.id) }
        cachedThreadsByFolder[currentFolder] = cache
        return snapshot
    }

    /// Restore previously removed threads on optimistic-action rollback,
    /// preserving original date order. Rows go back to the folder they came from; the
    /// visible list only gets them while that folder is still shown, and never twice.
    private func restoreThreadSnapshot(_ snapshot: [EmailThread], folder: String) {
        for thread in snapshot { recentLocalRemovals.removeValue(forKey: thread.id) }
        guard !snapshot.isEmpty else { return }
        if currentFolder == folder {
            let listed = Set(threads.map(\.id))
            threads.append(contentsOf: snapshot.filter { !listed.contains($0.id) })
            threads.sort { $0.date > $1.date }
        }
        var cache = cachedThreadsByFolder[folder] ?? []
        let cached = Set(cache.map(\.id))
        cache.append(contentsOf: snapshot.filter { !cached.contains($0.id) })
        cache.sort { $0.date > $1.date }
        cachedThreadsByFolder[folder] = cache
    }

    func archiveThreads(ids: [String]) async {
        let folder = currentFolder
        let snapshot = removeThreads(ids: ids)
        do {
            let _: EmailEmptyResponse = try await api.trpcMutation("mail.bulkArchive", input: IdsInput(ids: ids))
        } catch {
            restoreThreadSnapshot(snapshot, folder: folder)
            errorMessage = "Could not archive. Please try again."
            AppLogger.shared.log("[EmailService] archiveThreads error: \(error)")
        }
    }

    func deleteThreads(ids: [String]) async {
        let folder = currentFolder
        let snapshot = removeThreads(ids: ids)
        do {
            let _: EmailEmptyResponse = try await api.trpcMutation("mail.bulkDelete", input: IdsInput(ids: ids))
        } catch {
            restoreThreadSnapshot(snapshot, folder: folder)
            errorMessage = "Could not delete. Please try again."
            AppLogger.shared.log("[EmailService] deleteThreads error: \(error)")
        }
    }

    /// User-defined Gmail labels available as "Move to…" destinations. Loaded lazily
    /// from `labels.list` and cached for the session; the menu reads this synchronously.
    var userLabels: [EmailUserLabel] = []
    private var lastLabelsLoadAt: Date?
    private static let labelsCacheInterval: TimeInterval = 60 * 5

    /// Fetches the user's labels for the "Move to…" submenu. Cached for 5 min; pass
    /// `force` to bypass. Filters to user-type labels (system labels like INBOX/SENT
    /// aren't useful move destinations). Best-effort — failures leave the prior list.
    func loadUserLabels(force: Bool = false) async {
        if !force,
           let last = lastLabelsLoadAt,
           Date().timeIntervalSince(last) < Self.labelsCacheInterval,
           !userLabels.isEmpty {
            return
        }
        do {
            let labels: [EmailUserLabel] = try await api.trpcQuery("labels.list")
            // Only user labels are meaningful move targets; system labels (INBOX, SENT,
            // SPAM, …) are managed by archive/delete/folder navigation instead.
            userLabels = labels
                .filter { $0.type.lowercased() == "user" }
                .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
            lastLabelsLoadAt = Date()
        } catch {
            AppLogger.shared.log("[EmailService] loadUserLabels error: \(error)")
        }
    }

    /// Moves threads into a user label via `mail.modifyLabels`: adds the target label and
    /// removes the source folder's system label (e.g. INBOX) so the thread actually leaves
    /// the current mailbox view. Optimistic — removes the rows from the current list/cache
    /// and rolls back on failure, matching archive/delete. When `removeFromFolder` maps to
    /// no system label (e.g. a custom view) only the add is performed and rows stay put.
    func move(ids: [String], toLabelId labelId: String, fromFolder folder: String) async {
        guard !ids.isEmpty, !labelId.isEmpty else { return }

        let removeLabel = Self.systemLabel(forFolder: folder)
        // Only physically remove the rows when the move takes them out of the current
        // mailbox (i.e. we're removing the folder's system label). Otherwise just tag.
        let listFolder = currentFolder
        let snapshot: [EmailThread] = removeLabel != nil ? removeThreads(ids: ids) : []

        do {
            let _: EmailEmptyResponse = try await api.trpcMutation(
                "mail.modifyLabels",
                input: ModifyLabelsInput(
                    threadId: ids,
                    addLabels: [labelId],
                    removeLabels: removeLabel.map { [$0] } ?? []
                )
            )
        } catch {
            if removeLabel != nil { restoreThreadSnapshot(snapshot, folder: listFolder) }
            errorMessage = "Could not move. Please try again."
            AppLogger.shared.log("[EmailService] move error: \(error)")
        }
    }

    /// Maps a folder key to the Gmail system label that, when removed, takes a thread out
    /// of that mailbox. Only folders that represent a removable system label return one;
    /// folders without a clean inverse (sent/draft/search/custom) return nil so a move
    /// only adds the label without trying to "remove" the view.
    private static func systemLabel(forFolder folder: String) -> String? {
        switch folder.lowercased() {
        case "inbox": return "INBOX"
        case "spam": return "SPAM"
        case "bin", "trash": return "TRASH"
        default: return nil
        }
    }

    func toggleStar(ids: [String]) async {
        // Optimistic apply, rollback on failure — previously the star only
        // changed after a full refresh, so the action looked like a no-op.
        let snapshot = threads.filter { ids.contains($0.id) }
        applyStarState(ids: ids)
        do {
            let _: SuccessResponse = try await api.trpcMutation("mail.toggleStar", input: IdsInput(ids: ids))
        } catch {
            for s in snapshot {
                if let i = threads.firstIndex(where: { $0.id == s.id }) {
                    threads[i] = s
                }
                if var cache = cachedThreadsByFolder[currentFolder],
                   let j = cache.firstIndex(where: { $0.id == s.id }) {
                    cache[j] = s
                    cachedThreadsByFolder[currentFolder] = cache
                }
            }
            errorMessage = "Could not update star. Please try again."
            AppLogger.shared.log("[EmailService] toggleStar error: \(error)")
        }
    }
}

private extension EmailService {
    static func buildNudges(from loops: [AssistantOpenLoop]) -> [MailAssistantNudge] {
        let queueCopy: [String: (AssistantNudgeType, String, String)] = [
            "needs_you": (.replyNeeded, "Needs reply", "Threads where you appear to be the next blocker."),
            "waiting_on": (.followUp, "Waiting on others", "Conversations you already moved forward and are now waiting on."),
            "scheduling": (.meetingRequest, "Scheduling", "Threads that look like meeting coordination or follow-up scheduling."),
            "drafts_ready": (.draftReady, "Drafts ready", "Prepared replies or thread drafts ready for review."),
            "likely_dropped": (.followUp, "Likely dropped", "Open loops that are at risk of slipping without explicit tracking."),
        ]

        let grouped = Dictionary(grouping: loops.filter { $0.status == "open" }, by: \.queue)
        return grouped.compactMap { queue, queueLoops in
            guard let metadata = queueCopy[queue] else { return nil }
            let threadIds = Array(Set(queueLoops.compactMap(\.threadId)))
            return MailAssistantNudge(
                type: metadata.0,
                title: metadata.1,
                description: metadata.2,
                count: queueLoops.count,
                threadIds: threadIds,
                id: "assistant-\(queue)"
            )
        }
        .sorted { $0.count > $1.count }
    }
}

// MARK: - Request/Response DTOs

private struct ListThreadsInput: Encodable {
    let folder: String
    let q: String?
    let maxResults: Int
    let cursor: String?
}

private struct GetThreadInput: Encodable {
    let id: String
}

private struct IdsInput: Encodable {
    let ids: [String]
}

private struct ModifyLabelsInput: Encodable {
    let threadId: [String]
    let addLabels: [String]
    let removeLabels: [String]
}

private struct SendRecipient: Encodable {
    let email: String
    let name: String? = nil
}

private struct SendEmailInput: Encodable {
    let to: [SendRecipient]
    let cc: [SendRecipient]?
    let bcc: [SendRecipient]?
    let subject: String
    let message: String
    let threadId: String?
    let isForward: Bool?
    /// Which connected account to send from. Optional — older backends that don't
    /// understand this field fall back to the user's default connection.
    /// Matches the field name `MacDraftService.SendInput` uses on the wire so both
    /// send paths stay aligned for multi-account users.
    let connectionId: String?
    /// Email of the account to send from. This is the field `mail.send` reads to
    /// select the sending account (`connectionId` is not in its schema), so this
    /// is what actually routes a multi-account send.
    let fromEmail: String?
    let headers: [String: String]?
    /// Stable per compose session, so a retry after a timeout cannot send twice.
    var clientSendId: String? = nil
}

private struct AssistantThreadInput: Encodable {
    let threadId: String
}

private struct MailAssistantDraftInput: Encodable {
    let threadId: String
    let openInComposer: Bool
}

private struct AssistantOpenLoopsInput: Encodable {
    let limit: Int
}

private struct MailAssistantCreateTaskInput: Encodable {
    let threadId: String
    let task: MailAssistantSuggestedTask
}

private struct MailAssistantCreateEventInput: Encodable {
    let threadId: String
    let event: MailAssistantSuggestedEvent
}

// MARK: - Briefing trust-loop inputs/outputs

private struct AssistantOpenLoopIdInput: Encodable {
    let openLoopId: String
}

private struct AssistantSnoozeOpenLoopInput: Encodable {
    let openLoopId: String
    let until: String
}

private struct AssistantPreparedActionIdInput: Encodable {
    let actionId: String
}

private struct AssistantFeedbackInput: Encodable {
    let targetType: String
    let targetId: String
    let feedback: String
    let note: String?
}

private struct AssistantSimpleSuccess: Decodable {
    let success: Bool
}

// Response types

/// Backend listThreads returns minimal thread objects — just IDs, no sender/subject.
struct ListThreadsResponse: Decodable {
    let threads: [RawThread]
    let nextPageToken: String?
}

/// Thread summary from listThreads. The summary fields let a refresh reuse rows that
/// have not changed instead of re-downloading every thread body.
struct RawThread: Decodable {
    let id: String
    let historyId: String?
    let latestReceivedOn: String?
    let hasUnread: Bool?
    let labelIds: [String]?
    let latestSender: EmailSender?
    let latestSubject: String?

    // ISO8601DateFormatter is thread-safe for parsing; shared to avoid one per row.
    nonisolated(unsafe) private static let isoFractional: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
    nonisolated(unsafe) private static let iso = ISO8601DateFormatter()

    var receivedDate: Date? {
        guard let latestReceivedOn else { return nil }
        return Self.isoFractional.date(from: latestReceivedOn) ?? Self.iso.date(from: latestReceivedOn)
    }
}

// GetThreadResponse / FailableDecodable / EmailThreadDetail live in
// Domain/EmailThreadResponse.swift (Foundation-only) so the decode-tolerance tests
// compile them standalone without the MLX-linked host. See MAC-1.

/// A user-defined Gmail label, used as a "Move to…" destination. Mirrors the
/// `labels.list` output shape (`id`, `name`, optional color, `type`).
struct EmailUserLabel: Decodable, Identifiable, Sendable {
    let id: String
    let name: String
    let type: String
}

struct ConnectionsResponse: Decodable {
    let connections: [EmailConnection]
}

struct EmailConnection: Decodable, Identifiable {
    let id: String
    let email: String
    let name: String?
    let picture: String?
}

private struct SendResponse: Decodable {
    let success: Bool
    /// Present on recoverable failures (`success == false`). Surfaced to the user.
    let error: String?
}

private struct AssistantOpenLoopsResponse: Decodable {
    let loops: [AssistantOpenLoop]
}

private struct MailAssistantTaskCreateResponse: Decodable {
    let task: AssistantTaskRecord
}

private struct AssistantTaskRecord: Decodable {
    let id: String
}

private struct MailAssistantEventCreateResponse: Decodable {
    let id: String
    let htmlLink: String?
}

private struct SuccessResponse: Decodable {
    let success: Bool?
}

private struct SoftSyncInput: Encodable {
    let folder: String
    let maxResults: Int
}

private struct SoftSyncResponse: Decodable {
    let ok: Bool?
}

/// Accepts any JSON response without requiring specific fields
private struct EmailEmptyResponse: Decodable {}
