import SwiftUI
import UIKit
import WebKit

/// Hosts the bundled web app (the same files as be-fierce.com/app) in a WKWebView.
/// Files load from the app bundle through the fiercebowl:// scheme, so the game works offline.
struct GameView: UIViewRepresentable {
    @ObservedObject var store: Store

    func makeCoordinator() -> Bridge { Bridge(store: store) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(BundleSchemeHandler(), forURLScheme: BundleSchemeHandler.scheme)
        config.mediaTypesRequiringUserActionForPlayback = []
        config.allowsInlineMediaPlayback = true
        let controller = WKUserContentController()
        controller.add(context.coordinator, name: "fb")
        controller.addUserScript(WKUserScript(source: "window.FBNative={platform:'ios'};", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        config.userContentController = controller

        let web = WKWebView(frame: .zero, configuration: config)
        web.isOpaque = false
        web.backgroundColor = UIColor(red: 0.090, green: 0.071, blue: 0.090, alpha: 1)
        web.scrollView.bounces = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.allowsLinkPreview = false
        web.navigationDelegate = context.coordinator
        web.uiDelegate = context.coordinator
        context.coordinator.web = web
        store.onChange = { [weak bridge = context.coordinator] in bridge?.pushState() }
        web.load(URLRequest(url: URL(string: "\(BundleSchemeHandler.scheme)://localhost/app/")!))
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {}
}

/// Messages from the web app: {type: "ready" | "buy" | "restore" | "manage" | "haptic" | "open", ...}
@MainActor
final class Bridge: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    let store: Store
    weak var web: WKWebView?
    private let haptic = UIImpactFeedbackGenerator(style: .medium)

    init(store: Store) { self.store = store }

    func pushState(_ extra: [String: Any] = [:]) {
        var state = store.state
        extra.forEach { state[$0.key] = $0.value }
        guard let data = try? JSONSerialization.data(withJSONObject: state), let json = String(data: data, encoding: .utf8) else { return }
        web?.evaluateJavaScript("window.FBApp && FBApp.nativeUpdate(\(json))")
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        Task {
            switch type {
            case "ready": pushState()
            case "buy": pushState(["outcome": await store.buy().rawValue])
            case "restore": pushState(["restored": await store.restore()])
            case "manage": await store.manage(); pushState()
            case "haptic":
                let ms = body["ms"] as? Double ?? 20
                haptic.impactOccurred(intensity: min(1, max(0.3, ms / 60)))
            case "open":
                if let s = body["url"] as? String, let url = URL(string: s), url.scheme == "https" { await UIApplication.shared.open(url) }
            default: break
            }
        }
    }

    /// Keep the app on its own pages; send everything else (be-fierce.com, Apple, email) to Safari.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        if url.scheme == BundleSchemeHandler.scheme {
            if url.path.hasPrefix("/app/") { return .allow }
            if let site = URL(string: "https://be-fierce.com" + url.path) { await UIApplication.shared.open(site) }
            return .cancel
        }
        if url.scheme == "https" || url.scheme == "mailto" { await UIApplication.shared.open(url) }
        return .cancel
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url, url.scheme == "https" { UIApplication.shared.open(url) }
        return nil
    }
}

/// Serves fiercebowl://localhost/app/... from the bundled "app" folder, and the picks feed from be-fierce.com.
@MainActor
final class BundleSchemeHandler: NSObject, WKURLSchemeHandler {
    nonisolated static let scheme = "fiercebowl"
    private var stopped = Set<ObjectIdentifier>()

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { return }
        if url.path == "/nfl/data.json" {
            let id = ObjectIdentifier(task)
            URLSession.shared.dataTask(with: URL(string: "https://be-fierce.com/nfl/data.json")!) { [weak self] data, response, _ in
                DispatchQueue.main.async {
                    guard let self, !self.stopped.contains(id) else { return }
                    guard let data, (response as? HTTPURLResponse)?.statusCode == 200 else {
                        task.didFailWithError(URLError(.notConnectedToInternet)); return
                    }
                    self.reply(task, url: url, data: data, type: "application/json")
                }
            }.resume()
            return
        }
        if url.path.hasPrefix("/assets/"), let file = Bundle.main.url(forResource: url.lastPathComponent, withExtension: nil),
           !url.lastPathComponent.contains(".."), let data = try? Data(contentsOf: file) {
            reply(task, url: url, data: data, type: Self.mime(url.path)); return
        }
        var path = url.path
        if path.hasSuffix("/") { path += "index.html" }
        guard path.hasPrefix("/app/"), !path.contains(".."),
              let root = Bundle.main.resourceURL?.appendingPathComponent("app"),
              let data = try? Data(contentsOf: root.appendingPathComponent(String(path.dropFirst(5)))) else {
            task.didFailWithError(URLError(.fileDoesNotExist)); return
        }
        reply(task, url: url, data: data, type: Self.mime(path))
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) { stopped.insert(ObjectIdentifier(task)) }

    private func reply(_ task: WKURLSchemeTask, url: URL, data: Data, type: String) {
        let headers = ["Content-Type": type, "Content-Length": String(data.count), "Cache-Control": "no-cache"]
        task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!)
        task.didReceive(data)
        task.didFinish()
    }

    static func mime(_ path: String) -> String {
        switch (path as NSString).pathExtension.lowercased() {
        case "html": return "text/html; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "js": return "text/javascript; charset=utf-8"
        case "json", "webmanifest": return "application/json"
        case "png": return "image/png"
        case "webp": return "image/webp"
        case "jpg", "jpeg": return "image/jpeg"
        case "svg": return "image/svg+xml"
        default: return "application/octet-stream"
        }
    }
}
