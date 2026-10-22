import Foundation

struct AppConfiguration: Sendable {
    /// Cloud text choices shared with web and macOS. Local model choices stay separate.
    static let aiTextModels: [(id: String, name: String, subtitle: String)] = [
        ("openai/gpt-6-luna", "GPT-6 Luna", "OpenAI · Fast & cheap"),
        ("anthropic/claude-haiku-5-5", "Claude Haiku 5.5", "Anthropic · Fast"),
        ("openai/gpt-6.1-sol", "GPT-6.1 Sol", "OpenAI · Flagship"),
    ]
    static let defaultAIModel = "anthropic/claude-haiku-5-5"

    static func normalizedCloudModel(_ model: String) -> String {
        aiTextModels.first { $0.id == model || $0.id.split(separator: "/").last.map(String.init) == model }?.id
            ?? defaultAIModel
    }

    /// The unified backend URL (Cloudflare Workers with Better-Auth + TRPC)
    let backendURL: URL?

    // Legacy Supabase fields — kept for backward compatibility during migration
    let supabaseURL: URL?
    let supabaseAnonKey: String
    let parseFunctionPath: String
    let syncFunctionPath: String
    let upgradeFunctionPath: String
    let chatFunctionPath: String
    let primaryModel: String
    let fallbackModels: [String]

    /// Whether to use the local dev backend (http://localhost:8787) instead of production.
    /// Set via TodosConfig.plist USE_LOCAL_BACKEND = true, or toggle in Settings → Developer.
    /// When enabled, the app talks to your local Wrangler dev server for hot reload during development.
    static var useLocalBackend: Bool {
        get { UserDefaults.standard.bool(forKey: "Todus.useLocalBackend") }
        set { UserDefaults.standard.set(newValue, forKey: "Todus.useLocalBackend") }
    }

    // Static URL constants — constructed once, guaranteed valid by the literal strings.
    // Using static lets avoids repeated URL(string:)! force unwraps throughout the codebase.
    private static let localBackendURL = URL(string: "http://localhost:8787")!
    private static let prodBackendURL = URL(string: "https://api.todus.app")!
    private static let localAppURL = URL(string: "http://localhost:3000")!
    private static let prodAppURL = URL(string: "https://app.todus.app")!

    /// Returns the effective backend URL, respecting the local dev override
    var effectiveBackendURL: URL {
        if AppConfiguration.useLocalBackend {
            return Self.localBackendURL
        }
        return backendURL ?? Self.prodBackendURL
    }

    /// Returns the web app URL paired with the effective backend.
    /// When using the local backend the web dev server runs on port 3000.
    var effectiveAppURL: URL {
        if AppConfiguration.useLocalBackend {
            return Self.localAppURL
        }
        return Self.prodAppURL
    }

    static func load(bundle: Bundle = .main) -> AppConfiguration {
        // Try new TodosConfig.plist first, fall back to TaskAppConfig.plist
        let url = bundle.url(forResource: "TodosConfig", withExtension: "plist")
            ?? bundle.url(forResource: "TaskAppConfig", withExtension: "plist")

        guard
            let url,
            let data = try? Data(contentsOf: url),
            let plist = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any]
        else {
            return .defaults
        }

        // Trim before parsing: a whitespace-only plist value parses to a non-nil
        // URL, which would wrongly flip hasSupabaseBackend/hasRemoteBackend on.
        func cleanURL(_ raw: String?) -> URL? {
            guard let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !trimmed.isEmpty else { return nil }
            return URL(string: trimmed)
        }
        let backendURL = cleanURL(plist["BACKEND_URL"] as? String)
        let supabaseURL = cleanURL(plist["SUPABASE_URL"] as? String)
        let anonKey = plist["SUPABASE_ANON_KEY"] as? String ?? ""
        let parsePath = plist["PARSE_FUNCTION_PATH"] as? String ?? "parseTasks"
        let syncPath = plist["SYNC_FUNCTION_PATH"] as? String ?? "syncTasks"
        let upgradePath = plist["UPGRADE_FUNCTION_PATH"] as? String ?? "upgradeAnonymousUser"
        let chatPath = plist["CHAT_FUNCTION_PATH"] as? String ?? "chatAI"
        let primaryModel = normalizedCloudModel(plist["PRIMARY_MODEL"] as? String ?? defaultAIModel)
        let fallbacks = (plist["FALLBACK_MODELS"] as? String ?? "openai/gpt-6-luna,openai/gpt-6.1-sol")
            .split(separator: ",")
            .map { normalizedCloudModel($0.trimmingCharacters(in: .whitespacesAndNewlines)) }
            .filter { $0 != primaryModel }
            .reduce(into: [String]()) { models, model in
                if !models.contains(model) { models.append(model) }
            }

        return AppConfiguration(
            backendURL: backendURL,
            supabaseURL: supabaseURL,
            supabaseAnonKey: anonKey,
            parseFunctionPath: parsePath,
            syncFunctionPath: syncPath,
            upgradeFunctionPath: upgradePath,
            chatFunctionPath: chatPath,
            primaryModel: primaryModel,
            fallbackModels: fallbacks
        )
    }

    static let defaults = AppConfiguration(
        backendURL: URL(string: "https://api.todus.app"),
        supabaseURL: nil,
        supabaseAnonKey: "",
        parseFunctionPath: "parseTasks",
        syncFunctionPath: "syncTasks",
        upgradeFunctionPath: "upgradeAnonymousUser",
        chatFunctionPath: "chatAI",
        primaryModel: defaultAIModel,
        fallbackModels: ["openai/gpt-6-luna", "openai/gpt-6.1-sol"]
    )

    var hasRemoteBackend: Bool {
        backendURL != nil
    }

    /// Legacy check for Supabase connectivity
    var hasSupabaseBackend: Bool {
        supabaseURL != nil && !supabaseAnonKey.isEmpty
    }

    var preferredModels: [String] {
        [primaryModel] + fallbackModels
    }
}
