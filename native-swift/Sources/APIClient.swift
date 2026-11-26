import Foundation

enum APIError: LocalizedError {
    case signedOut, response(Int, String), invalidResponse(String)
    var errorDescription: String? {
        switch self {
        case .signedOut: String(localized: "Sign in again to sync your data.")
        case let .response(code, message): "\(ServerMessage.localized(message)) (\(code))"
        case let .invalidResponse(path): String(localized: "Server data could not be loaded at \(path).")
        }
    }
}

/// The backend answers in English. Known user-facing messages are translated here; anything else
/// (new server copy, provider details) is shown as sent.
enum ServerMessage {
    static func localized(_ message: String) -> String {
        let normalized = message.trimmingCharacters(in: .whitespacesAndNewlines.union(.init(charactersIn: "."))).lowercased()
        return switch normalized {
        case "request failed": String(localized: "Request failed")
        case "ai request failed": String(localized: "AI request failed")
        case "unauthorized": String(localized: "Your session expired. Sign in again.")
        case "unknown error": String(localized: "Something went wrong. Try again.")
        case "service temporarily unavailable": String(localized: "The service is temporarily unavailable. Try again in a moment.")
        case "the ai response took too long. please try again": String(localized: "The AI response took too long. Please try again.")
        case "the ai response was interrupted. please try again": String(localized: "The AI response was interrupted. Please try again.")
        case "this ai turn was superseded by a newer message": String(localized: "This reply was replaced by a newer message.")
        case "voice note transcoding timed out": String(localized: "The voice note took too long to process. Try again.")
        case "food search failed", "unexpected search failure": String(localized: "Unable to search foods right now. Try again.")
        case "you cannot add yourself": String(localized: "You can't add yourself.")
        case "invalid friend code": String(localized: "Invalid friend code.")
        case "friend code not found": String(localized: "No one has that friend code.")
        case "friend request already pending": String(localized: "A friend request is already pending.")
        case "already friends": String(localized: "You're already friends.")
        case "friend not found": String(localized: "Friend not found.")
        case "barcode must be an ean-8 or ean-13 value": String(localized: "Enter an 8, 12, or 13 digit barcode.")
        case "barcode lookup failed", "mfp barcode lookup failed", "mfp rejected the barcode", "barcode lookup is not configured":
            String(localized: "Barcode lookup failed. Try again or search by name.")
        case "invalid email or password": String(localized: "Invalid email or password.")
        case "invalid email": String(localized: "Enter a valid email.")
        case "invalid otp", "invalid code": String(localized: "Invalid code. Check it and try again.")
        case "otp expired", "code expired": String(localized: "The code expired. Request a new one.")
        case "too many attempts", "too many requests. please try again later": String(localized: "Too many attempts. Try again later.")
        case "user already exists", "user already exists. use another email": String(localized: "An account with that email already exists.")
        case "password too short": String(localized: "The password is too short.")
        case "password too long": String(localized: "The password is too long.")
        default: message
        }
    }
}

@MainActor
protocol SyncAPI {
    func bootstrap(userID: String) async throws -> BootstrapResponse
    func push(_ payload: PushRequest, userID: String) async throws -> PushResponse
}

@MainActor
final class APIClient: SyncAPI {
    typealias CookieProvider = @MainActor (String?, Bool) async throws -> String
    private let session: URLSession
    private let cookieProvider: CookieProvider
    let baseURL: URL
    init(baseURL: URL = AppConfiguration.backendURL, session: URLSession? = nil, cookieProvider: CookieProvider? = nil) {
        self.baseURL = baseURL; self.session = session ?? NativeAuth.makeSession()
        self.cookieProvider = cookieProvider ?? { try await NativeAuth.shared.cookie(expectedUserID: $0, refresh: $1) }
    }
    func request(_ path: String, method: String = "GET", body: Data? = nil,
                 authenticated: Bool = true, contentType: String = "application/json", expectedUserID: String? = nil,
                 refreshSession: Bool = false) async throws -> URLRequest {
        var request = URLRequest(url: baseURL.appendingPathComponent(path))
        request.httpMethod = method
        request.timeoutInterval = 120
        request.httpShouldHandleCookies = false
        request.httpBody = body
        if body != nil { request.setValue(contentType, forHTTPHeaderField: "Content-Type") }
        if authenticated {
            let cookie = try await cookieProvider(expectedUserID, refreshSession)
            request.setValue(cookie, forHTTPHeaderField: "Cookie")
        }
        return request
    }
    func send<T: Decodable & Sendable>(_ request: URLRequest, as: T.Type = T.self) async throws -> T {
        let (data, response) = try await session.data(for: request)
        try Self.validate(response, data: data)
        do { return try await Self.decode(T.self, from: data) }
        catch let error as DecodingError {
            let path: [CodingKey]
            switch error {
            case let .keyNotFound(key, context): path = context.codingPath + [key]
            case let .typeMismatch(_, context), let .valueNotFound(_, context), let .dataCorrupted(context): path = context.codingPath
            @unknown default: path = []
            }
            throw APIError.invalidResponse(path.isEmpty ? "response" : path.map(\.stringValue).joined(separator: "."))
        }
    }
    /// Large payloads (the whole diary on bootstrap) decode off the main thread.
    nonisolated private static func decode<T: Decodable & Sendable>(_ type: T.Type, from data: Data) async throws -> T {
        try JSONDecoder().decode(type, from: data)
    }
    func reauthenticate(_ request: URLRequest, userID: String?) async throws -> URLRequest {
        var refreshed = request
        refreshed.setValue(try await cookieProvider(userID, true), forHTTPHeaderField: "Cookie")
        return refreshed
    }
    private func sync<T: Decodable>(_ path: String, userID: String, body: Data? = nil) async throws -> T {
        let method = body == nil ? "GET" : "POST"
        let original = try await request(path, method: method, body: body, expectedUserID: userID)
        do { return try await send(original) }
        catch APIError.response(401, _) {
            // Revalidate/renew the Better Auth session once, retaining the original account.
            let refreshed = try await request(path, method: method, body: body, expectedUserID: userID, refreshSession: true)
            return try await send(refreshed)
        }
    }
    func bootstrap(userID: String) async throws -> BootstrapResponse { try await sync("sync/bootstrap", userID: userID) }
    func push(_ payload: PushRequest, userID: String) async throws -> PushResponse {
        try await sync("sync/push", userID: userID, body: JSONEncoder().encode(payload))
    }
    func search(_ query: String, provider: String) async throws -> [SearchFood] {
        try await searchPage(query, provider: provider, page: 1).foods
    }
    func searchPage(_ query: String, provider: String, page: Int) async throws -> SearchResponse {
        var components = URLComponents(url: baseURL.appendingPathComponent("search"), resolvingAgainstBaseURL: false)!
        components.queryItems = [URLQueryItem(name: "query", value: query), URLQueryItem(name: "provider", value: provider), URLQueryItem(name: "maxItems", value: "20"), URLQueryItem(name: "page", value: String(max(1, min(10, page))))]
        var result: SearchResponse = try await send(URLRequest(url: components.url!))
        result.foods = result.foods.filter { $0.nutrition != nil }
        return result
    }
    func barcode(_ code: String) async throws -> [SearchFood] {
        guard let normalized = BarcodeScanner.normalize(code) else { throw APIError.response(400, String(localized: "Enter an 8, 12, or 13 digit barcode.")) }
        do {
            let result: SearchResponse = try await send(URLRequest(url: baseURL.appendingPathComponent("search/barcode/\(normalized)")))
            return result.foods.filter { $0.nutrition != nil }
        } catch APIError.response(404, _) { return [] }
    }
    func authenticated<T: Decodable>(_ path: String, userID: String, method: String = "GET", body: Data? = nil, query: [URLQueryItem] = []) async throws -> T {
        func make(refresh: Bool) async throws -> URLRequest {
            var result = try await request(path, method: method, body: body, expectedUserID: userID, refreshSession: refresh)
            if !query.isEmpty {
                var components = URLComponents(url: result.url!, resolvingAgainstBaseURL: false)!
                components.queryItems = query; result.url = components.url
            }
            return result
        }
        do { return try await send(try await make(refresh: false)) }
        catch APIError.response(401, _) { return try await send(try await make(refresh: true)) }
    }
    func queueANMAT(_ query: String) async {
        struct Queue: Encodable { var query: String; var maxItems = 20 }
        do {
            let req = try await request("search/anmat-live", method: "POST", body: JSONEncoder().encode(Queue(query: query)), authenticated: false)
            _ = try await session.data(for: req)
        } catch { /* Background enrichment is best-effort, as in Expo. */ }
    }
    static func validate(_ response: URLResponse, data: Data = Data()) throws {
        guard let response = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        guard (200...299).contains(response.statusCode) else {
            let payload = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            throw APIError.response(response.statusCode, payload?["message"] as? String ?? payload?["error"] as? String ?? "Request failed")
        }
    }
}
