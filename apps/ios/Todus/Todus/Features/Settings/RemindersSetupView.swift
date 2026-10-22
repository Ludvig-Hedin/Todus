import SwiftUI
import SwiftData

// MARK: - Onboarding Variant

/// Shown once after sign-up to introduce Apple Reminders sync.
/// Tapping "Connect" requests permission and imports existing reminders immediately.
/// Successful connection stays on this page until the user taps Continue.
/// "Skip" dismisses without enabling sync — user can always enable later in Settings.
struct RemindersOnboardingView: View {
    @Environment(AppServices.self) private var services
    @Environment(\.modelContext) private var modelContext
    @State private var isConnecting = false
    @State private var hasConnected = false
    @State private var deniedMessage: String?

    var body: some View {
        ZStack {
            AppTheme.backgroundTop
                .ignoresSafeArea()

            VStack(spacing: 0) {
                Spacer()

                AppleRemindersIconView(size: 88)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("Apple Reminders icon")

                Spacer().frame(height: 24)

                Text("Connect Apple Reminders")
                    .font(.system(size: 24, weight: .semibold))
                    .tracking(-0.4)
                    .multilineTextAlignment(.center)

                Spacer().frame(height: 12)

                Text(hasConnected
                     ? "You can manage sync anytime in Settings."
                     : "Connect Apple Reminders to keep your tasks aligned. If you skip, Todus still works normally and you can turn sync on later in Settings.")
                    .font(.system(size: 15, weight: .regular))
                    .foregroundStyle(AppTheme.mutedText)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 32)

                Spacer().frame(height: 28)

                VStack(spacing: 12) {
                    if hasConnected {
                        Label("Connected", systemImage: "checkmark.circle.fill")
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(AppTheme.Accents.blue)
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .accessibilityIdentifier("remindersOnboarding.connected")
                    } else if let deniedMessage {
                        onboardingMessage(text: deniedMessage, tint: AppTheme.danger)
                    } else {
                        onboardingMessage(
                            text: "We only ask once here. You can revisit this anytime in Settings.",
                            tint: AppTheme.mutedText
                        )
                    }

                    Button {
                        if hasConnected {
                            services.hasConfiguredRemindersPrompt = true
                        } else {
                            Task { await connect() }
                        }
                    } label: {
                        HStack(spacing: 8) {
                            if !hasConnected {
                                AppleRemindersIconView(size: 20)
                            }
                            if isConnecting {
                                ButtonInlineProgressView()
                            }
                            Text(hasConnected ? "Continue" : (isConnecting ? "Connecting…" : "Connect Apple Reminders"))
                                .font(.system(size: 15, weight: .semibold))
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 12)
                    }
                    .buttonStyle(AppPrimaryButtonStyle())
                    .disabled(isConnecting)
                    .accessibilityIdentifier("remindersOnboarding.primary")

                    // Skip — marks prompt as seen without enabling sync. Copy aligned
                    // with NotificationsOnboardingView's "Skip, decide later" tone.
                    Button("Skip, set up later") {
                        services.hasConfiguredRemindersPrompt = true
                    }
                    .font(.system(size: 15, weight: .medium))
                    .foregroundStyle(AppTheme.mutedText)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 12)
                    .buttonStyle(.plain)
                    .disabled(isConnecting || hasConnected)
                    .opacity(hasConnected ? 0 : 1)
                    .accessibilityHidden(hasConnected)
                    .accessibilityIdentifier("remindersOnboarding.skip")
                }
                .padding(.horizontal, 24)

                Spacer()
            }
        }
    }

    @MainActor
    private func connect() async {
        guard !isConnecting && !hasConnected else { return }
        isConnecting = true
        defer { isConnecting = false }
        deniedMessage = nil
        // Enable the flag first so requestRemindersPermissionIfNeeded proceeds
        services.remindersSyncEnabled = true
        let granted = await services.requestRemindersPermissionIfNeeded()
        if granted {
            // Import any existing reminders from Apple Reminders into the app
            await services.importFromReminders(in: modelContext)
            // Sync new app tasks back out to Reminders
            services.syncExistingTasksToReminders(in: modelContext)
            hasConnected = true
        } else {
            // Permission denied — roll back the enabled flag
            services.remindersSyncEnabled = false
            deniedMessage = "Permission was not granted. You can keep going and enable Reminders later in Settings."
        }
    }

    private func onboardingMessage(text: String, tint: Color) -> some View {
        Text(text)
            .font(.system(size: 13, weight: .medium))
            .foregroundStyle(tint)
            .multilineTextAlignment(.center)
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .frame(maxWidth: .infinity)
            .background(tint.opacity(0.08), in: RoundedRectangle(cornerRadius: AppTheme.Radius.row, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: AppTheme.Radius.row, style: .continuous)
                    .stroke(tint.opacity(0.12), lineWidth: 1)
            )
    }
}

// MARK: - Settings Variant

/// Issue #12: Standalone Reminders setup page accessible from Settings.
/// Moved out of onboarding to reduce decision fatigue during auth.
struct RemindersSetupView: View {
    @Environment(AppServices.self) private var services
    @Environment(\.modelContext) private var modelContext
    @State private var isEnabled: Bool = false
    @State private var permissionDenied = false

    var body: some View {
        List {
            Section {
                Toggle(isOn: $isEnabled) {
                    Label("Sync with Reminders", systemImage: "arrow.triangle.2.circlepath")
                }
                .font(.system(size: 14, weight: .medium))
                .tint(AppTheme.switchTint)
            } footer: {
                Text("Keep your tasks in sync with Apple Reminders.")
                    .font(.system(size: 12))
                    .foregroundStyle(AppTheme.mutedText)
            }

            // Sync direction picker — only shown when sync is enabled
            if isEnabled {
                Section {
                    Picker(selection: Binding(
                        get: { services.remindersSyncDirection },
                        set: { services.remindersSyncDirection = $0 }
                    )) {
                        ForEach(RemindersSyncDirection.allCases) { direction in
                            Label {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(direction.title)
                                    Text(direction.subtitle)
                                        .font(.system(size: 11))
                                        .foregroundStyle(.secondary)
                                }
                            } icon: {
                                Image(systemName: direction.icon)
                            }
                            .tag(direction)
                        }
                    } label: {
                        Label("Sync Direction", systemImage: "arrow.left.arrow.right")
                    }
                    .pickerStyle(.inline)
                } header: {
                    Text("Sync Direction")
                } footer: {
                    Text(services.remindersSyncDirection.subtitle)
                        .font(.system(size: 12))
                        .foregroundStyle(AppTheme.mutedText)
                }
            }

            if permissionDenied {
                Section {
                    Label("Permission denied. Please enable Reminders access in iOS Settings.", systemImage: "exclamationmark.triangle.fill")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(AppTheme.danger)
                }
            }
        }
        .scrollContentBackground(.hidden)
        .background(AppTheme.sheetBackground)
        .navigationTitle("Apple Reminders")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear {
            isEnabled = services.remindersSyncEnabled
        }
        .onChange(of: isEnabled) { _, newValue in
            services.remindersSyncEnabled = newValue
            if newValue {
                // Clear any stale denial banner from a previous failed attempt.
                permissionDenied = false
                Task {
                    let granted = await services.requestRemindersPermissionIfNeeded()
                    if granted {
                        await services.importFromReminders(in: modelContext)
                        // Push existing app tasks out to Reminders, matching connect().
                        services.syncExistingTasksToReminders(in: modelContext)
                    } else {
                        permissionDenied = true
                        isEnabled = false
                        services.remindersSyncEnabled = false
                    }
                }
            }
        }
    }
}
