import SwiftUI
import WebKit

struct MacDocEditorPane: View {
    @Environment(MacAppServices.self) private var services
    @Environment(\.colorScheme) private var colorScheme

    /// 3-state UI signal for autosave. `.failed(msg)` exposes a retry affordance.
    enum SaveState: Equatable {
        case idle
        case saving
        case saved
        case failed(String)
    }

    let docId: String
    var onBack: () -> Void

    private struct SaveSnapshot: Equatable {
        let title: String
        let json: DocJSONValue?
        let text: String

        init(title: String, json: DocJSONValue?, text: String) {
            let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
            self.title = trimmed.isEmpty ? "Untitled" : trimmed
            self.json = json
            self.text = text.isEmpty ? " " : text
        }
    }

    @State private var doc: DocRecordDTO?
    @State private var lastSavedSnapshot: SaveSnapshot?
    @State private var loadError: String?
    @State private var titleDraft: String = ""
    @State private var lastSavedJSON: DocJSONValue?
    @State private var lastText: String = ""
    @State private var wk: WKWebView?
    @State private var saveTask: Task<Void, Never>?
    @State private var titleSaveTask: Task<Void, Never>?
    @State private var saveOperation: Task<Void, Never>?
    @State private var saveGeneration: UInt64 = 0
    @State private var isSaving = false
    @State private var saveState: SaveState = .idle
    @State private var showInspector = false
    @State private var revertTask: Task<Void, Never>?
    @FocusState private var titleFocused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            editorChrome
            Divider()
                .background(MacTheme.cardBorder)
            if doc != nil {
                TiptapDocEditorWebView(
                    documentId: docId,
                    initialContent: doc?.content,
                    isDark: colorScheme == .dark,
                    onContentChange: { json, text in
                        lastSavedJSON = json
                        lastText = text
                        debouncedSave(json: json, text: text)
                    },
                    onWebViewReady: { wk = $0 }
                )
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if let loadError {
                ContentUnavailableView {
                    Label("Could not open document", systemImage: "exclamationmark.triangle")
                } description: {
                    Text(loadError)
                } actions: {
                    Button("Retry") { Task { await load() } }
                }
            } else {
                ProgressView()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            if doc != nil { docFormatStrip }
        }
        .background(MacTheme.contentBackground)
        .task(id: docId) { await load() }
        .onChange(of: docId) { oldId, _ in
            // Flush in-memory state for the doc we're leaving before the new one loads.
            flushPendingSave(forDocId: oldId)
        }
        .onAppear {
            services.docsService.currentOpenDocId = docId
        }
        .onDisappear {
            // Cancel debounce, then synchronously enqueue a final save of in-memory
            // state so the last keystroke isn't lost when the view goes away.
            flushPendingSave(forDocId: docId)
            if services.docsService.currentOpenDocId == docId {
                services.docsService.currentOpenDocId = nil
            }
            revertTask?.cancel()
        }
        .onChange(of: services.docsService.pendingDocInsert) { _, text in
            guard let text, let wk else { return }
            let b64 = Data(text.utf8).base64EncodedString()
            let js = """
            (function(){
              var b64='\(b64)';
              var bin=atob(b64);
              var bytes=new Uint8Array(bin.length);
              for(var i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);
              var decoded=new TextDecoder('utf-8').decode(bytes);
              window.todusEditor && window.todusEditor.insertAtCursor(decoded);
            })();
            """
            wk.evaluateJavaScript(js, completionHandler: nil)
            services.docsService.pendingDocInsert = nil
        }
        .onChange(of: services.docsService.hasUnrevertedAIEdit) { _, isActive in
            revertTask?.cancel()
            guard isActive else { return }
            revertTask = Task { @MainActor in
                try? await Task.sleep(nanoseconds: 5 * 60 * 1_000_000_000)
                guard !Task.isCancelled else { return }
                services.docsService.hasUnrevertedAIEdit = false
            }
        }
    }

    /// Queue the final title and body after earlier writes before leaving the editor.
    private func flushPendingSave(forDocId id: String) {
        saveTask?.cancel()
        titleSaveTask?.cancel()
        guard let snapshotDoc = doc, snapshotDoc.id == id else { return }
        guard services.docsService.allDocs.contains(where: { $0.id == id }) else { return }
        enqueueSave(id: id, title: titleDraft, json: lastSavedJSON, text: lastText)
    }

    @ViewBuilder
    private var editorChrome: some View {
        HStack(alignment: .center, spacing: MacTheme.spacing12) {
            Button(action: onBack) {
                Label("All docs", systemImage: "chevron.left")
            }
            .buttonStyle(.borderless)
            .font(.system(size: 12, weight: .medium))
            VStack(alignment: .leading, spacing: 2) {
                Text(breadcrumb)
                    .font(.system(size: 11))
                    .foregroundStyle(MacTheme.mutedText)
                TextField("Title", text: $titleDraft)
                    .disabled(doc == nil)
                    .textFieldStyle(.plain)
                    .font(.system(size: 18, weight: .semibold))
                    .focused($titleFocused)
                    .onSubmit { Task { await saveTitle() } }
                    .onChange(of: titleDraft) { _, _ in
                        // Debounce title autosave so users don't have to press Enter.
                        // 500ms matches iOS for cross-platform parity.
                        titleSaveTask?.cancel()
                        titleSaveTask = Task { @MainActor in
                            try? await Task.sleep(nanoseconds: 500_000_000)
                            guard !Task.isCancelled else { return }
                            await saveTitle()
                        }
                    }
            }
            Spacer()
            saveIndicator
            if services.docsService.hasUnrevertedAIEdit {
                Button {
                    guard let snap = services.docsService.preAIEditSnapshot,
                          let wk else { return }
                    guard let data = try? JSONEncoder().encode(snap) else { return }
                    let b64 = data.base64EncodedString()
                    let script = """
                    (function(){
                      var b64='\(b64)';
                      var bin=atob(b64);
                      var bytes=new Uint8Array(bin.length);
                      for(var i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);
                      var raw=new TextDecoder('utf-8').decode(bytes);
                      window.todusEditor && window.todusEditor.setContent(JSON.parse(raw));
                    })();
                    """
                    wk.evaluateJavaScript(script, completionHandler: nil)
                    services.docsService.hasUnrevertedAIEdit = false
                    services.docsService.preAIEditSnapshot = nil
                    revertTask?.cancel()
                } label: {
                    Label("Revert AI edit", systemImage: "arrow.uturn.backward")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(.orange)
                }
                .buttonStyle(.borderless)
                .help("Revert to the document state before the AI edited it")
                .transition(.opacity)
            }
            Button {
                Task { await toggleStar() }
            } label: {
                Image(systemName: (doc?.isStarred ?? false) ? "star.fill" : "star")
                    .foregroundStyle((doc?.isStarred ?? false) ? .yellow : .secondary)
            }
            .buttonStyle(.borderless)
            .help((doc?.isStarred ?? false) ? "Unstar" : "Star")
            .accessibilityLabel((doc?.isStarred ?? false) ? "Unstar" : "Star")
            .disabled(doc == nil)
            Button { showInspector.toggle() } label: {
                Image(systemName: "info.circle")
            }
            .buttonStyle(.borderless)
            .help("Document info")
            .accessibilityLabel("Document info")
            .disabled(doc == nil)
            .popover(isPresented: $showInspector) {
                docInfoPopover
            }
        }
        .padding(.horizontal, MacTheme.spacing16)
        .padding(.vertical, MacTheme.spacing12)
    }

    private var breadcrumb: String {
        guard let d = doc, let w = services.docsService.workspaces.first(where: { $0.id == d.workspaceId }) else {
            return "Docs"
        }
        return "\(w.name) / \(d.parentId == nil ? "Unsorted" : "Nested")"
    }

    /// 3-state save badge (saving → saved → idle, or failed with retry).
    @ViewBuilder
    private var saveIndicator: some View {
        switch saveState {
        case .idle:
            EmptyView()
        case .saving:
            HStack(spacing: 4) {
                ProgressView().controlSize(.small)
                Text("Saving…")
                    .font(.system(size: 11))
                    .foregroundStyle(MacTheme.mutedText)
            }
        case .saved:
            HStack(spacing: 4) {
                Image(systemName: "checkmark.circle.fill")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(.green)
                Text("Saved")
                    .font(.system(size: 11))
                    .foregroundStyle(MacTheme.mutedText)
            }
        case .failed(let message):
            HStack(spacing: 6) {
                Circle()
                    .fill(.red)
                    .frame(width: 6, height: 6)
                Text("Save failed")
                    .font(.system(size: 11))
                    .foregroundStyle(.red)
                Button("Retry") {
                    // Re-run autosave with the last known content snapshot.
                    debouncedSave(json: lastSavedJSON, text: lastText, immediate: true)
                }
                .buttonStyle(.borderless)
                .font(.system(size: 11, weight: .medium))
                .help(message)
            }
        }
    }

    /// Document info popover: word count, character count, last-updated, and a
    /// copyable monospace id. Falls back gracefully when the doc hasn't loaded.
    @ViewBuilder
    private var docInfoPopover: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Info")
                .font(.headline)

            HStack {
                Text("Words")
                    .foregroundStyle(MacTheme.textSecondary)
                Spacer()
                Text("\(wordCount)")
                    .monospacedDigit()
            }
            .font(.system(size: 12))

            HStack {
                Text("Characters")
                    .foregroundStyle(MacTheme.textSecondary)
                Spacer()
                Text("\(characterCount)")
                    .monospacedDigit()
            }
            .font(.system(size: 12))

            if let updatedAt = doc?.updatedAt {
                HStack {
                    Text("Updated")
                        .foregroundStyle(MacTheme.textSecondary)
                    Spacer()
                    Text(updatedAt.formatted(date: .abbreviated, time: .shortened))
                }
                .font(.system(size: 12))
            }

            Divider()

            VStack(alignment: .leading, spacing: 4) {
                Text("ID")
                    .font(.system(size: 11))
                    .foregroundStyle(MacTheme.textSecondary)
                Text(docId)
                    .font(.system(size: 11, design: .monospaced))
                    .textSelection(.enabled)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
        }
        .frame(width: 240)
        .padding(12)
    }

    /// Word count from the current editor text — splits on any whitespace
    /// (spaces, newlines, tabs) and drops empties so blank lines don't inflate.
    private var wordCount: Int {
        lastText
            .split(whereSeparator: { $0.isWhitespace })
            .count
    }

    /// Character count uses Swift's grapheme-cluster `count` so emoji and
    /// combined glyphs count as one user-visible character.
    private var characterCount: Int {
        lastText.count
    }

    @ViewBuilder
    private var docFormatStrip: some View {
        HStack(spacing: MacTheme.spacing6) {
            // Bold / italic shortcuts intentionally NOT bound at the SwiftUI
            // layer — Tiptap inside the WKWebView already owns Cmd+B / Cmd+I
            // for its own focused editor. Binding here too would either
            // double-toggle the format when the WebView has focus or steal
            // the keystroke while the user is typing in the native title.
            tiptapButton("bold", .bold, help: "Bold (⌘B)")
            tiptapButton("italic", .italic, help: "Italic (⌘I)")
            tiptapButton("textformat.size", .heading1, help: "Heading 1")
            tiptapButton("textformat", .heading2, help: "Heading 2")
            tiptapButton("list.bullet", .bulletList, help: "Bulleted list")
            tiptapButton("list.number", .orderedList, help: "Numbered list")
            tiptapButton("checklist", .taskList, help: "Task list")
        }
        .padding(MacTheme.spacing8)
        .background(MacTheme.surfaceCard)
        .clipShape(RoundedRectangle(cornerRadius: MacTheme.cardRadius, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: MacTheme.cardRadius, style: .continuous)
                .stroke(MacTheme.cardBorder, lineWidth: 0.5)
        )
        .padding(.bottom, 12)
        .frame(maxWidth: .infinity)
    }

    @ViewBuilder
    private func tiptapButton(_ system: String, _ cmd: TiptapRunCommand, help: String) -> some View {
        Button {
            if let w = wk { tiptapRun(cmd, in: w) }
        } label: {
            Image(systemName: system)
        }
        .buttonStyle(.borderless)
        .help(help)
        .accessibilityLabel(help)
        .disabled(wk == nil)
    }

    private func load() async {
        loadError = nil
        if let d = await services.docsService.getDoc(id: docId) {
            guard !Task.isCancelled else { return }
            doc = d
            lastSavedSnapshot = SaveSnapshot(title: d.title, json: d.content, text: d.contentText ?? "")
            titleDraft = d.title
            lastSavedJSON = d.content
            // Seed `lastText` from the loaded doc. It's otherwise only assigned in
            // `onContentChange`, so a flush triggered before the editor emits its
            // first change (open-then-close, or switching docs) wrote `contentText`
            // as a single space — or worse, the PREVIOUS doc's text — silently
            // corrupting the server's search/preview text.
            lastText = d.contentText ?? ""
            // Apple-Notes / iOS parity: autofocus the title when the doc was
            // just created from the + button (empty or "Untitled"). Tiny
            // delay so the WebView mount + window animation settle first.
            let trimmed = d.title.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed.isEmpty || trimmed == "Untitled" {
                try? await Task.sleep(nanoseconds: 150_000_000)
                titleFocused = true
            }
        } else if !Task.isCancelled {
            loadError = services.docsService.lastError ?? "The document could not be loaded. Try again."
        }
    }

    private func saveTitle() async {
        guard let d = doc else { return }
        let operation = enqueueSave(
            id: d.id, title: titleDraft, json: lastSavedJSON, text: lastText
        )
        await operation.value
    }

    @MainActor
    private func debouncedSave(json: DocJSONValue?, text: String, immediate: Bool = false) {
        saveTask?.cancel()
        saveTask = Task { @MainActor in
            if !immediate {
                try? await Task.sleep(nanoseconds: 500_000_000)
            }
            guard !Task.isCancelled, let d = doc else { return }
            let operation = enqueueSave(id: d.id, title: titleDraft, json: json, text: text)
            await operation.value
        }
    }

    /// Serialize complete snapshots so retries and close include both title and body.
    /// Cancelling a debounce never cancels a write already queued for the server.
    @MainActor
    @discardableResult
    private func enqueueSave(
        id: String, title: String, json: DocJSONValue?, text: String
    ) -> Task<Void, Never> {
        let snapshot = SaveSnapshot(title: title, json: json, text: text)
        if snapshot == lastSavedSnapshot, saveOperation == nil {
            // A failed later revision still needs this snapshot to replace it.
            if case .failed = saveState {
                // Continue through the shared retry queue.
            } else {
                return Task { @MainActor in }
            }
        }
        let input = DocUpdateInput(
            id: id,
            title: snapshot.title,
            content: snapshot.json,
            contentText: snapshot.text,
            emoji: nil,
            order: nil,
            parentId: nil,
            workspaceId: nil,
            isStarred: nil,
            linkedThreadId: nil,
            linkedEventId: nil,
            linkedTaskId: nil
        )
        saveGeneration &+= 1
        let generation = saveGeneration
        saveState = .saving
        isSaving = true
        // Register synchronously; the service owns ordering across editor instances.
        let pendingUpdate = services.docsService.enqueueUpdateDoc(input)
        let operation = Task { @MainActor in
            defer {
                if generation == saveGeneration {
                    saveOperation = nil
                    isSaving = false
                }
            }
            do {
                let updated = try await pendingUpdate.value
                guard generation == saveGeneration, doc?.id == id else { return }
                doc = updated
                lastSavedSnapshot = snapshot
                saveState = .saved
            } catch {
                AppLogger.shared.log("[DocEditor] save: \(error)")
                guard generation == saveGeneration, doc?.id == id else { return }
                saveState = .failed(error.localizedDescription)
            }
        }
        saveOperation = operation
        return operation
    }

    private func toggleStar() async {
        guard let d = doc else { return }
        do {
            let u = try await services.docsService.updateDoc(
                DocUpdateInput(
                    id: d.id,
                    title: nil,
                    content: nil,
                    contentText: nil,
                    emoji: nil,
                    order: nil,
                    parentId: nil,
                    workspaceId: nil,
                    isStarred: !d.isStarred,
                    linkedThreadId: nil,
                    linkedEventId: nil,
                    linkedTaskId: nil
                )
            )
            doc = u
        } catch {
            AppLogger.shared.log("[DocEditor] star: \(error)")
        }
    }
}
