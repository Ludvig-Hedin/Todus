import SwiftUI
import UIKit

/// Three-step sign-in with native navigation and interactive swipe-back.
struct AuthView: View {
    @Environment(AppServices.self) private var services
    @State private var path: [Step] = []
    @State private var email = ""

    private enum Step: Hashable { case email, code }

    var body: some View {
        NavigationStack(path: $path) {
            AuthWelcomePage {
                path.append(.email)
            }
            .navigationDestination(for: Step.self) { step in
                switch step {
                case .email:
                    AuthEmailPage(email: $email) {
                        guard path.last == .email else {
                            services.authService.returnToLogin()
                            return
                        }
                        path.append(.code)
                    }
                case .code:
                    AuthCodePage()
                }
            }
        }
        .tint(.primary)
        .onChange(of: services.authService.authState) { _, state in
            if case .guest = state, path.last == .code {
                path.removeLast()
            }
        }
        .onChange(of: path) { oldPath, newPath in
            // A back button or an interactive pop returns to the saved email.
            if oldPath.last == .code, newPath.last != .code,
               case .otpPending = services.authService.authState {
                services.authService.returnToLogin()
            }
        }
    }
}

private struct AuthWelcomePage: View {
    @Environment(AppServices.self) private var services
    let continueWithEmail: () -> Void
    @State private var activeProvider: String?

    var body: some View {
        GeometryReader { geometry in
            VStack(spacing: 0) {
                AuthBrandHeader(title: "Welcome to Todus", subtitle: "Your AI agent for work")
                    .padding(.top, geometry.size.height * 0.22)
                Spacer(minLength: 24)
                VStack(spacing: 12) {
                    AuthErrorMessage()
                    providerButton("Google", systemImage: nil)
                    providerButton("Apple", systemImage: "apple.logo")
                    Text("or")
                        .font(.body)
                        .foregroundStyle(.secondary)
                        .padding(.vertical, 2)
                    Button(action: continueWithEmail) {
                        Text("Continue with email")
                            .font(.body.weight(.semibold))
                            .frame(maxWidth: .infinity)
                            .frame(height: 58)
                            .background(AppTheme.surfacePrimary, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("auth.continueEmail")
                }
                .disabled(services.authService.isLoading)
                .padding(.horizontal, 17)
                .padding(.bottom, 16)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(AppTheme.backgroundTop.ignoresSafeArea())
        .background(AuthSwipeBackSupport())
        .toolbar(.hidden, for: .navigationBar)
    }

    private func providerButton(_ provider: String, systemImage: String?) -> some View {
        Button {
            activeProvider = provider
            Task {
                if provider == "Apple" {
                    await services.authService.signInWithApple()
                } else {
                    await services.authService.signInWithGoogle()
                }
                activeProvider = nil
            }
        } label: {
            Text("Continue with \(provider)")
                .font(.body.weight(.semibold))
                .frame(maxWidth: .infinity)
                .frame(height: 58)
                .overlay(alignment: .leading) {
                    Group {
                        if let systemImage {
                            Image(systemName: systemImage)
                                .font(.system(size: 24))
                        } else {
                            GoogleLogoView().frame(width: 22, height: 22)
                        }
                    }
                    .padding(.leading, 25)
                    .accessibilityHidden(true)
                }
                .overlay {
                    if services.authService.isLoading && activeProvider == provider {
                        ProgressView().tint(.primary)
                    }
                }
                .background(AppTheme.backgroundTop, in: Capsule())
                .overlay(Capsule().stroke(AppTheme.cardBorder, lineWidth: 1))
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("auth.signIn.\(provider.lowercased())Button")
    }
}

private struct AuthEmailPage: View {
    @Environment(AppServices.self) private var services
    @Binding var email: String
    let didSendCode: () -> Void
    @FocusState private var isFocused: Bool
    @State private var isSending = false

    private var isValidEmail: Bool {
        let value = email.trimmingCharacters(in: .whitespacesAndNewlines)
        let parts = value.split(separator: "@", omittingEmptySubsequences: false)
        guard parts.count == 2, !parts[0].isEmpty, !value.contains(where: \.isWhitespace) else { return false }
        let domain = parts[1].split(separator: ".", omittingEmptySubsequences: false)
        return domain.count >= 2 && domain.allSatisfy { !$0.isEmpty }
    }

    var body: some View {
        GeometryReader { geometry in
            VStack(spacing: 0) {
                AuthBrandHeader(title: "Welcome to Todus", subtitle: "Please sign in")
                    .padding(.top, geometry.size.height * 0.16)
                Spacer(minLength: 24)
                VStack(spacing: 12) {
                    AuthErrorMessage()
                    HStack(spacing: 8) {
                        TextField("Email", text: $email)
                            .font(.body)
                            .keyboardType(.emailAddress)
                            .textContentType(.emailAddress)
                            .autocorrectionDisabled()
                            .textInputAutocapitalization(.never)
                            .submitLabel(.continue)
                            .focused($isFocused)
                            .onSubmit(sendCode)
                            .padding(.leading, 20)
                            .accessibilityIdentifier("auth.email")
                            .accessibilityLabel("Email")
                        Button(action: sendCode) {
                            Label("Send code", systemImage: "arrow.right")
                                .labelStyle(.iconOnly)
                                .font(.title3.weight(.semibold))
                                .frame(width: 44, height: 44)
                                .background(AppTheme.accent, in: Circle())
                                .foregroundStyle(AppTheme.primaryButtonForeground)
                                .overlay {
                                    if isSending { ProgressView().tint(AppTheme.primaryButtonForeground) }
                                }
                        }
                        .buttonStyle(.plain)
                        .disabled(!isValidEmail || isSending || services.authService.isLoading)
                        .accessibilityIdentifier("auth.sendCode")
                        .padding(4)
                    }
                    .frame(minHeight: 52)
                    .background(AppTheme.surfacePrimary, in: Capsule())
                }
                .padding(.horizontal, 17)
                .padding(.bottom, 12)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(AppTheme.backgroundTop.ignoresSafeArea())
        .background(AuthSwipeBackSupport())
        .toolbar(.hidden, for: .navigationBar)
        .overlay(alignment: .topLeading) { AuthBackButton() }
        .task { isFocused = true }
    }

    private func sendCode() {
        guard isValidEmail, !isSending, !services.authService.isLoading else { return }
        isSending = true
        let requestedEmail = email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        Task {
            await services.authService.sendEmailOTP(email: requestedEmail)
            isSending = false
            guard case .otpPending = services.authService.authState else { return }
            guard email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == requestedEmail else {
                services.authService.returnToLogin()
                return
            }
            didSendCode()
        }
    }
}

private struct AuthCodePage: View {
    @Environment(AppServices.self) private var services
    @FocusState private var isFocused: Bool
    @State private var code = ""
    @State private var isVerifying = false

    var body: some View {
        GeometryReader { geometry in
            VStack(spacing: 0) {
                AuthBrandHeader(title: "We sent you a code", subtitle: "Check your email and enter\nthe code")
                    .padding(.top, geometry.size.height * 0.16)
                Spacer(minLength: 24)
                VStack(spacing: 12) {
                    AuthErrorMessage()
                    codeInput
                }
                .padding(.horizontal, 17)
                .padding(.bottom, 12)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(AppTheme.backgroundTop.ignoresSafeArea())
        .background(AuthSwipeBackSupport())
        .toolbar(.hidden, for: .navigationBar)
        .overlay(alignment: .topLeading) { AuthBackButton() }
        .task { isFocused = true }
    }

    private var codeInput: some View {
        HStack(spacing: 6) {
            ForEach(0..<6, id: \.self) { index in
                Circle()
                    .fill(AppTheme.surfacePrimary)
                    .overlay {
                        if index == min(code.count, 5) && isFocused {
                            Circle().stroke(AppTheme.Accents.blue, lineWidth: 3)
                        }
                    }
                    .overlay {
                        Text(digit(at: index))
                            .font(.title2.weight(.medium))
                    }
                    .aspectRatio(1, contentMode: .fit)
                    .accessibilityHidden(true)
            }
        }
        .overlay {
            TextField("", text: $code)
                .keyboardType(.numberPad)
                .textContentType(.oneTimeCode)
                .focused($isFocused)
                .foregroundStyle(.clear)
                .tint(.clear)
                .accessibilityIdentifier("auth.code")
                .accessibilityLabel("Verification code")
                .onChange(of: code) { _, value in
                    let digits = String(value.filter(\.isNumber).prefix(6))
                    if digits != value {
                        code = digits
                        return
                    }
                    if digits.count == 6 { verifyCode() }
                }
        }
        .overlay {
            if isVerifying { ProgressView().allowsHitTesting(false) }
        }
    }

    private func digit(at index: Int) -> String {
        let digits = Array(code)
        return digits.indices.contains(index) ? String(digits[index]) : ""
    }

    private func verifyCode() {
        guard !isVerifying, !services.authService.isLoading else { return }
        isVerifying = true
        Task {
            await services.authService.verifyEmailOTP(code: code)
            if services.authService.lastErrorMessage != nil {
                code = ""
            }
            isVerifying = false
        }
    }
}

/// Hiding the system bar preserves the reference layout but disables its pop gesture.
/// Restore only this auth stack's native edge gesture, and guard its root page.
private struct AuthSwipeBackSupport: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> AuthSwipeBackController {
        AuthSwipeBackController()
    }

    func updateUIViewController(_ controller: AuthSwipeBackController, context: Context) {}
}

private final class AuthSwipeBackController: UIViewController, UIGestureRecognizerDelegate {
    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard let navigationController,
              let gesture = navigationController.interactivePopGestureRecognizer else { return }
        gesture.delegate = self
        gesture.isEnabled = navigationController.viewControllers.count > 1
    }

    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        (navigationController?.viewControllers.count ?? 0) > 1
    }
}

private struct AuthBackButton: View {
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        Button {
            dismiss()
        } label: {
            HStack(spacing: 8) {
                Image(systemName: "chevron.left")
                    .font(.title2.weight(.medium))
                Text("Back").font(.body)
            }
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.leading, 10)
        .accessibilityIdentifier("auth.back")
    }
}

private struct AuthBrandHeader: View {
    let title: String
    let subtitle: String

    var body: some View {
        VStack(spacing: 40) {
            Image("BrandLogo")
                .resizable()
                .renderingMode(.template)
                .frame(width: 28, height: 28)
                .accessibilityHidden(true)
            VStack(spacing: 8) {
                Text(title).font(.title3)
                Text(subtitle).font(.title3.weight(.semibold))
            }
            .multilineTextAlignment(.center)
        }
        .padding(.horizontal, 24)
    }
}

private struct AuthErrorMessage: View {
    @Environment(AppServices.self) private var services

    var body: some View {
        if let message = services.authService.lastErrorMessage {
            Text(message)
                .font(.footnote)
                .foregroundStyle(.red)
                .multilineTextAlignment(.center)
                .accessibilityIdentifier("auth.error")
        }
    }
}

private struct GoogleLogoView: View {
    var body: some View {
        Canvas { context, size in
            // Scale all SVG coordinates (24×24 viewBox) to the rendered frame
            let s = size.width / 24.0
            func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x * s, y: y * s) }

            // Blue #4285F4
            // M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z
            var blue = Path()
            blue.move(to: pt(22.56, 12.25))
            blue.addCurve(to: pt(22.36, 10.00),
                          control1: pt(22.56, 11.47), control2: pt(22.49, 10.72))
            blue.addLine(to: pt(12.00, 10.00))
            blue.addLine(to: pt(12.00, 14.26))
            blue.addLine(to: pt(17.92, 14.26))
            blue.addCurve(to: pt(15.71, 17.57),
                          control1: pt(17.66, 15.63), control2: pt(16.88, 16.79))
            blue.addLine(to: pt(15.71, 20.34))
            blue.addLine(to: pt(19.28, 20.34))
            blue.addCurve(to: pt(22.56, 12.25),
                          control1: pt(21.36, 18.42), control2: pt(22.56, 15.60))
            blue.closeSubpath()
            context.fill(blue, with: .color(Color(red: 0.259, green: 0.522, blue: 0.957)))

            // Green #34A853
            // M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z
            var green = Path()
            green.move(to: pt(12.00, 23.00))
            green.addCurve(to: pt(19.28, 20.34),
                           control1: pt(14.97, 23.00), control2: pt(17.46, 22.02))
            green.addLine(to: pt(15.71, 17.57))
            green.addCurve(to: pt(12.00, 18.63),
                           control1: pt(14.73, 18.23), control2: pt(13.48, 18.63))
            green.addCurve(to: pt(5.84, 14.10),
                           control1: pt(9.14, 18.63), control2: pt(6.71, 16.70))
            green.addLine(to: pt(2.18, 14.10))
            green.addLine(to: pt(2.18, 16.94))
            green.addCurve(to: pt(12.00, 23.00),
                           control1: pt(3.99, 20.53), control2: pt(7.70, 23.00))
            green.closeSubpath()
            context.fill(green, with: .color(Color(red: 0.204, green: 0.659, blue: 0.325)))

            // Yellow #FBBC05
            // M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z
            var yellow = Path()
            yellow.move(to: pt(5.84, 14.09))
            yellow.addCurve(to: pt(5.49, 12.00),
                            control1: pt(5.62, 13.43), control2: pt(5.49, 12.73))
            // Smooth cubic (S): reflected cp1 from previous cp2
            yellow.addCurve(to: pt(5.84, 9.91),
                            control1: pt(5.49, 11.27), control2: pt(5.62, 10.57))
            yellow.addLine(to: pt(5.84, 7.07))
            yellow.addLine(to: pt(2.18, 7.07))
            yellow.addCurve(to: pt(1.00, 12.00),
                            control1: pt(1.43, 8.55), control2: pt(1.00, 10.22))
            // Smooth cubic S: reflected cp1 from previous cp2 (1, 10.22) → (1, 13.78)
            yellow.addCurve(to: pt(2.18, 16.93),
                            control1: pt(1.00, 13.78), control2: pt(1.43, 15.45))
            yellow.addLine(to: pt(5.03, 14.71))
            yellow.addLine(to: pt(5.84, 14.09))
            yellow.closeSubpath()
            context.fill(yellow, with: .color(Color(red: 0.980, green: 0.737, blue: 0.020)))

            // Red #EA4335
            // M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z
            var red = Path()
            red.move(to: pt(12.00, 5.38))
            red.addCurve(to: pt(16.21, 7.02),
                         control1: pt(13.62, 5.38), control2: pt(15.06, 5.94))
            red.addLine(to: pt(19.36, 3.87))
            red.addCurve(to: pt(12.00, 1.00),
                         control1: pt(17.45, 2.09), control2: pt(14.97, 1.00))
            red.addCurve(to: pt(2.18, 7.07),
                         control1: pt(7.70, 1.00), control2: pt(3.99, 3.47))
            red.addLine(to: pt(5.84, 9.91))
            red.addCurve(to: pt(12.00, 5.38),
                         control1: pt(6.71, 7.31), control2: pt(9.14, 5.38))
            red.closeSubpath()
            context.fill(red, with: .color(Color(red: 0.918, green: 0.263, blue: 0.208)))
        }
    }
}
