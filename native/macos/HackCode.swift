import Cocoa
import WebKit

final class EditorDelegate: NSObject, NSApplicationDelegate {
    private var window: NSWindow!
    private let webView = WKWebView()

    func applicationDidFinishLaunching(_ notification: Notification) {
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1200, height: 800),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        window.title = "Hack Code"
        window.minSize = NSSize(width: 360, height: 480)
        window.contentView = webView
        window.center()
        window.makeKeyAndOrderFront(nil)
        webView.load(URLRequest(url: URL(string: "https://hack-code.hc50.hackclub.app/editor/?app=1")!))
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}

let app = NSApplication.shared
let delegate = EditorDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
