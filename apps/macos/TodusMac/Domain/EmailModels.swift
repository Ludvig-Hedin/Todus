import Foundation

/// User-created email signature, persisted as JSON in UserDefaults.
/// Each signature has a name (shown in lists) and body (appended to emails).
struct EmailSignature: Codable, Identifiable, Sendable {
    var id: UUID
    var name: String
    var body: String

    init(id: UUID = UUID(), name: String, body: String) {
        self.id = id
        self.name = name
        self.body = body
    }
}

/// Lightweight DTOs for email data from the backend API.
/// These mirror the TRPC response shapes from the Cloudflare Workers backend.

struct EmailSender: Codable, Identifiable, Hashable {
    var id: String { email }
    let name: String
    let email: String

    /// Backend sends `name` as optional — default to email if nil. `email` is
    /// decoded tolerantly: a malformed/automated sender with a null address must
    /// NOT throw, or one bad message would abort decoding of the entire thread
    /// (`mail.get` returns all messages in one payload) and surface as a hard
    /// "couldn't load thread" error screen.
    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let decodedEmail = (try? container.decodeIfPresent(String.self, forKey: .email)) ?? nil
        let decodedName = (try? container.decodeIfPresent(String.self, forKey: .name)) ?? nil
        self.email = decodedEmail ?? ""
        self.name = decodedName ?? self.email
    }

    init(name: String, email: String) {
        self.name = name
        self.email = email
    }

    private enum CodingKeys: String, CodingKey {
        case name, email
    }
}

struct EmailThread: Codable, Identifiable, Equatable {
    let id: String
    let subject: String
    let snippet: String
    let from: EmailSender
    let date: Date
    let unread: Bool
    let messageCount: Int
    let labels: [String]
}

/// Maps from backend ParsedMessage JSON to our EmailMessage model.
/// Backend field names differ from our model:
///   - `sender` -> `from`
///   - `receivedOn` (ISO date string) -> `date`
///   - `decodedBody` -> `body` (HTML content)
///   - `title` -> `snippet` (used as plainText fallback)
struct EmailMessage: Decodable, Identifiable {
    let id: String
    let threadId: String
    let from: EmailSender
    let to: [EmailSender]
    let cc: [EmailSender]?
    let subject: String
    let body: String        // HTML body (from decodedBody)
    let plainText: String?  // Plain text fallback (from title/snippet)
    let date: Date
    let attachments: [EmailAttachment]?
    let replyTo: String?
    let messageId: String?
    let references: String?

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try container.decode(String.self, forKey: .id)
        self.threadId = try container.decodeIfPresent(String.self, forKey: .threadId) ?? ""
        // Backend uses "sender" not "from". Decode tolerantly: a missing/malformed
        // sender falls back to a placeholder instead of throwing, so one bad message
        // can't abort the whole-thread decode.
        if let sender = (try? container.decodeIfPresent(EmailSender.self, forKey: .sender)) ?? nil {
            self.from = sender
        } else {
            self.from = EmailSender(name: "Unknown sender", email: "")
        }
        self.to = (try? container.decodeIfPresent([EmailSender].self, forKey: .to)) ?? nil ?? []
        self.cc = try container.decodeIfPresent([EmailSender].self, forKey: .cc)
        self.subject = try container.decodeIfPresent(String.self, forKey: .subject) ?? "(no subject)"
        // HTML body from decodedBody, fallback to body
        let decodedBody = try container.decodeIfPresent(String.self, forKey: .decodedBody)
        let rawBody = try container.decodeIfPresent(String.self, forKey: .body)
        self.body = decodedBody ?? rawBody ?? ""
        // Snippet/title as plainText fallback
        self.plainText = try container.decodeIfPresent(String.self, forKey: .title)
        // Date from receivedOn ISO string — use distantPast as fallback so
        // unparseable dates sort to the bottom rather than appearing as "now"
        let receivedOn = try container.decodeIfPresent(String.self, forKey: .receivedOn) ?? ""
        if let parsed = Self.parseDate(receivedOn) {
            self.date = parsed
        } else {
            if !receivedOn.isEmpty {
                // Foundation-only here (no AppLogger) so this model can compile into the
                // standalone decode-tolerance test bundle without the MLX-linked host. See MAC-1.
                #if DEBUG
                print("[EmailMessage] Failed to parse date string: \(receivedOn)")
                #endif
            }
            self.date = .distantPast
        }
        // Attachments
        self.attachments = try container.decodeIfPresent([EmailAttachment].self, forKey: .attachments)
        self.replyTo = try? container.decodeIfPresent(String.self, forKey: .replyTo)
        self.messageId = try? container.decodeIfPresent(String.self, forKey: .messageId)
        self.references = try? container.decodeIfPresent(String.self, forKey: .references)
    }

    /// Extracts mailbox addresses from Reply-To, including named and multiple mailboxes.
    var replyRecipients: [String] {
        guard let replyTo,
              let regex = try? NSRegularExpression(
                pattern: #"<\s*([^<>\s]+@[^<>\s]+)\s*>|([A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+)"#,
                options: .caseInsensitive
              ) else { return [from.email] }
        var seen = Set<String>()
        let addresses = regex.matches(in: replyTo, range: NSRange(replyTo.startIndex..., in: replyTo))
            .compactMap { match -> String? in
                let capture = match.range(at: 1).location == NSNotFound ? 2 : 1
                guard let range = Range(match.range(at: capture), in: replyTo) else { return nil }
                let address = String(replyTo[range])
                return seen.insert(address.lowercased()).inserted ? address : nil
            }
        return addresses.isEmpty ? [from.email] : addresses
    }

    /// Parse various date formats the backend might send
    private static func parseDate(_ string: String) -> Date? {
        // Try ISO 8601 with fractional seconds
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = iso.date(from: string) { return date }
        iso.formatOptions = [.withInternetDateTime]
        if let date = iso.date(from: string) { return date }
        // Try RFC 2822 style dates (e.g. "Mon, 24 Mar 2025 10:30:00 +0000")
        let rfc = DateFormatter()
        rfc.locale = Locale(identifier: "en_US_POSIX")
        for format in ["EEE, dd MMM yyyy HH:mm:ss Z", "dd MMM yyyy HH:mm:ss Z", "yyyy-MM-dd'T'HH:mm:ss.SSSZ"] {
            rfc.dateFormat = format
            if let date = rfc.date(from: string) { return date }
        }
        return nil
    }

    private enum CodingKeys: String, CodingKey {
        case id, threadId, sender, to, cc, subject, body, decodedBody, title, receivedOn, attachments
        case replyTo, messageId, references
    }
}

struct EmailAttachment: Decodable, Identifiable {
    let id: String
    let filename: String
    let mimeType: String
    let size: Int

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let filename = try container.decodeIfPresent(String.self, forKey: .filename) ?? ""
        let size = try container.decodeIfPresent(Int.self, forKey: .size) ?? 0
        // Use deterministic fallback ID based on filename+size to avoid unstable random UUIDs
        self.id = try container.decodeIfPresent(String.self, forKey: .attachmentId)
            ?? container.decodeIfPresent(String.self, forKey: .id)
            ?? "attachment-\(filename)-\(size)"
        self.filename = filename
        self.mimeType = try container.decodeIfPresent(String.self, forKey: .mimeType) ?? ""
        self.size = size
    }

    private enum CodingKeys: String, CodingKey {
        case id, attachmentId, filename, mimeType, size
    }
}

/// Used when composing/sending an email
struct EmailDraft: Codable {
    var to: [String] = []
    var cc: [String] = []
    var bcc: [String] = []
    var subject: String = ""
    var body: String = ""
    var replyToThreadId: String?
    var replyToMessageId: String?
    var references: String?
    /// Which connected account to send from (nil = first/default account).
    var fromConnectionId: String?
    /// Email address of the picked From account. `mail.send` selects the sending
    /// account by `fromEmail` (the `connectionId` field is not in its schema and
    /// is silently dropped), so this is what actually routes a multi-account send.
    var fromEmail: String?
    /// Passed through to `mail.send` for forward threading semantics.
    var isForward: Bool = false

    /// Provider message IDs are not RFC Message-IDs and must never enter reply headers.
    var replyHeaders: [String: String] {
        guard let parent = replyToMessageId?.trimmingCharacters(in: .whitespacesAndNewlines),
              parent.range(of: #"^<[^<>\s]+@[^<>\s]+>$"#, options: .regularExpression) != nil
        else { return [:] }
        let regex = try? NSRegularExpression(pattern: #"<[^<>\s]+>"#)
        let raw = references ?? ""
        var ids = regex?.matches(in: raw, range: NSRange(raw.startIndex..., in: raw))
            .compactMap { Range($0.range, in: raw).map { String(raw[$0]) } } ?? []
        if !ids.contains(parent) { ids.append(parent) }
        return ["In-Reply-To": parent, "References": ids.joined(separator: " ")]
    }
}
