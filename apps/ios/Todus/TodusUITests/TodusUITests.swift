import XCTest
import Network

@MainActor
final class TodusUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    func testAppLaunches() throws {
        let app = XCUIApplication()
        app.launchArguments.append("--ui-testing")
        app.launch()

        // Wait briefly for any window to appear (auth screen if not signed in
        // OR the tab bar if signed in).
        let predicate = NSPredicate(format: "exists == true")
        let windowExpectation = expectation(for: predicate, evaluatedWith: app.windows.firstMatch)
        wait(for: [windowExpectation], timeout: 10)

        XCTAssertTrue(app.windows.firstMatch.exists)
    }

    /// Runs the real auth screens against a loopback fixture, without sending email.
    func testEmailLoginKeepsKeyboardAndAutoSubmits() throws {
        let fixture = try LoginHTTPFixture()
        defer { fixture.stop() }
        let ready = expectation(description: "Loopback auth fixture is ready")
        fixture.start { ready.fulfill() }
        wait(for: [ready], timeout: 5)

        let app = XCUIApplication()
        app.launchArguments = [
            "-Todus.useLocalBackend", "YES",
            "-Todus.hasLaunchedBefore", "NO",
            "-hasSeenStartupCard", "YES",
            "-TaskApp.hasReachedMainTab", "YES",
            "-Todus.hasSeenOnboarding", "NO",
            "-TaskApp.hasConfiguredGmailPrompt", "YES",
            "-TaskApp.hasConfiguredRemindersPrompt", "YES",
            "-TaskApp.hasConfiguredNotificationsPrompt", "YES",
            "-TaskApp.hasSeenWelcomeTour", "YES",
        ]
        app.launch()
        defer { app.terminate() }

        let continueEmail = app.buttons["auth.continueEmail"]
        XCTAssertTrue(continueEmail.waitForExistence(timeout: 12))
        XCTAssertFalse(app.textFields["auth.email"].exists)
        saveScreenshot(app, name: "Login welcome")
        continueEmail.tap()

        let email = app.textFields["auth.email"]
        XCTAssertTrue(email.waitForExistence(timeout: 5))
        // A new simulator may show Apple's one-time swipe-typing introduction.
        let keyboardIntro = app.staticTexts["Speed up your typing by sliding your finger across the letters to compose a word."]
        if keyboardIntro.waitForExistence(timeout: 2) { app.buttons["Continue"].tap() }
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        email.typeText("login@example.com")
        app.staticTexts["Please sign in"].tap()
        XCTAssertTrue(app.keyboards.firstMatch.exists, "Background taps must keep the keyboard open")
        saveScreenshot(app, name: "Login email")
        // Leave while the fixture deliberately holds the first send response.
        app.buttons["auth.sendCode"].tap()
        app.buttons["auth.back"].tap()
        XCTAssertTrue(continueEmail.waitForExistence(timeout: 5))
        let enabled = NSPredicate(format: "enabled == true")
        let enabledExpectation = expectation(for: enabled, evaluatedWith: continueEmail)
        wait(for: [enabledExpectation], timeout: 5)
        continueEmail.tap()
        XCTAssertTrue(email.waitForExistence(timeout: 5))
        XCTAssertEqual(email.value as? String, "login@example.com")
        app.buttons["auth.sendCode"].tap()

        let code = app.textFields["auth.code"]
        XCTAssertTrue(code.waitForExistence(timeout: 5))
        XCTAssertTrue(app.keyboards.firstMatch.exists)
        XCTAssertFalse(app.buttons["Verify code"].exists)
        saveScreenshot(app, name: "Login code")

        // Exercise the interactive back gesture, then request a new code.
        let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0.005, dy: 0.35))
        let destination = app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.35))
        edge.press(forDuration: 0.05, thenDragTo: destination)
        XCTAssertTrue(email.waitForExistence(timeout: 5))
        XCTAssertEqual(email.value as? String, "login@example.com")
        XCTAssertTrue(app.keyboards.firstMatch.exists)
        app.buttons["auth.sendCode"].tap()
        XCTAssertTrue(code.waitForExistence(timeout: 5))

        code.typeText("000000")
        XCTAssertTrue(app.staticTexts["auth.error"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.keyboards.firstMatch.exists, "A rejected code must keep focus")
        code.typeText("12345")
        XCTAssertEqual(fixture.verificationCount, 1, "Five digits must not submit")
        code.typeText("6")
        XCTAssertTrue(app.buttons["ai.fab.open"].waitForExistence(timeout: 10),
                      "The sixth digit must sign in and open the real app shell")
        XCTAssertEqual(fixture.verificationCount, 2, "Each complete code submits once")
    }

    private func saveScreenshot(_ app: XCUIApplication, name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

}


/// A simulator-only loopback endpoint. Tokens are synthetic and never leave localhost.
private final class LoginHTTPFixture: @unchecked Sendable {
    private let listener: NWListener
    private let queue = DispatchQueue(label: "todus.login-fixture")
    private let lock = NSLock()
    private var verified = false
    private var count = 0
    private var sendCount = 0
    private let token = "fixture.eyJleHAiOjQxMDI0NDQ4MDB9.signature"

    var verificationCount: Int { lock.withLock { count } }

    init() throws {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: 8787)
        listener = try NWListener(using: parameters)
    }

    func start(ready: @escaping @Sendable () -> Void) {
        listener.stateUpdateHandler = { state in
            if case .ready = state { ready() }
        }
        listener.newConnectionHandler = { [weak self] connection in
            guard let self else { return }
            connection.start(queue: self.queue)
            self.receive(connection, buffer: Data())
        }
        listener.start(queue: queue)
    }

    func stop() { listener.cancel() }

    private func receive(_ connection: NWConnection, buffer: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, done, error in
            guard let self else { connection.cancel(); return }
            var buffer = buffer
            if let data { buffer.append(data) }
            let request = String(decoding: buffer, as: UTF8.self)
            if let separator = request.range(of: "\r\n\r\n") {
                let headers = String(request[..<separator.lowerBound])
                let body = String(request[separator.upperBound...])
                let length = headers.components(separatedBy: "\r\n").first {
                    $0.lowercased().hasPrefix("content-length:")
                }.flatMap { Int($0.split(separator: ":").last!.trimmingCharacters(in: .whitespaces)) } ?? 0
                if body.utf8.count >= length {
                    self.respond(connection, headers: headers, body: body)
                    return
                }
            }
            if done || error != nil { connection.cancel(); return }
            self.receive(connection, buffer: buffer)
        }
    }

    private func respond(_ connection: NWConnection, headers: String, body: String) {
        let path = headers.split(separator: " ").dropFirst().first.map(String.init) ?? ""
        var status = 200
        var response = "{}"
        var delay = 0.0
        if path == "/api/auth/email-otp/send-verification-otp" {
            let firstSend = lock.withLock { sendCount += 1; return sendCount == 1 }
            delay = firstSend ? 2 : 0
            response = #"{"success":true}"#
        } else if path == "/api/auth/native-email-otp/verify" {
            let payload = (try? JSONSerialization.jsonObject(with: Data(body.utf8))) as? [String: Any]
            let correct = payload?["otp"] as? String == "123456"
            lock.withLock { count += 1; verified = correct }
            status = correct ? 200 : 400
            response = correct ? #"{"token":"fixture-session","user":{"id":"fixture-user","email":"login@example.com"}}"# : #"{"message":"Invalid code"}"#
        } else if path == "/api/auth/refresh-native-token" {
            let accepted = lock.withLock { verified }
            status = accepted ? 200 : 401
            response = accepted ? "{\"token\":\"\(token)\"}" : "{}"
        } else if path == "/api/auth/me" {
            let accepted = lock.withLock { verified }
            status = accepted ? 200 : 401
            response = accepted ? #"{"user":{"id":"fixture-user","email":"login@example.com"}}"# : "{}"
        }
        let data = Data(response.utf8)
        let header = "HTTP/1.1 \(status) Response\r\nContent-Type: application/json\r\nContent-Length: \(data.count)\r\nConnection: close\r\n\r\n"
        queue.asyncAfter(deadline: .now() + delay) {
            connection.send(content: Data(header.utf8) + data, completion: .contentProcessed { _ in connection.cancel() })
        }
    }
}
