import AppKit

final class TrayController: NSObject, NSApplicationDelegate {
    private let projectRoot: String
    private let controlScript: String
    private let logsDir: String

    private var statusItem: NSStatusItem!
    private var toggleItem: NSMenuItem!
    private var statusInfoItem: NSMenuItem!
    private var pollTimer: Timer?
    private var botRunning = false

    init(projectRoot: String) {
        self.projectRoot = projectRoot
        self.controlScript = projectRoot + "/scripts/bot-control.sh"
        self.logsDir = projectRoot + "/logs"
        super.init()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        updateIcon(running: false)

        let menu = NSMenu()
        statusInfoItem = NSMenuItem(title: "Status: checking…", action: nil, keyEquivalent: "")
        statusInfoItem.isEnabled = false
        menu.addItem(statusInfoItem)

        menu.addItem(.separator())

        toggleItem = NSMenuItem(title: "Turn Bot On", action: #selector(toggleBot), keyEquivalent: "")
        toggleItem.target = self
        menu.addItem(toggleItem)

        let restartItem = NSMenuItem(title: "Restart Bot", action: #selector(restartBot), keyEquivalent: "r")
        restartItem.target = self
        menu.addItem(restartItem)

        menu.addItem(.separator())

        let logsItem = NSMenuItem(title: "Open Logs", action: #selector(openLogs), keyEquivalent: "l")
        logsItem.target = self
        menu.addItem(logsItem)

        menu.addItem(.separator())

        let quitItem = NSMenuItem(title: "Quit Menu Bar", action: #selector(quitTray), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)

        if let button = statusItem.button {
            button.menu = menu
            button.action = nil
            button.sendAction(on: [])
        }

        refreshStatus()
        pollTimer = Timer.scheduledTimer(withTimeInterval: 3.0, repeats: true) { [weak self] _ in
            self?.refreshStatus()
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        pollTimer?.invalidate()
    }

    @objc private func toggleBot() {
        runControl(botRunning ? "stop" : "start")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [weak self] in
            self?.refreshStatus()
        }
    }

    @objc private func restartBot() {
        runControl("restart")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { [weak self] in
            self?.refreshStatus()
        }
    }

    @objc private func openLogs() {
        NSWorkspace.shared.open(URL(fileURLWithPath: logsDir, isDirectory: true))
    }

    @objc private func quitTray() {
        NSApp.terminate(nil)
    }

    private func refreshStatus() {
        let status = runControl("status").trimmingCharacters(in: .whitespacesAndNewlines)
        botRunning = (status == "running")
        let loaded = (status == "loaded")

        if botRunning {
            statusInfoItem.title = "Status: Running"
            toggleItem.title = "Turn Bot Off"
        } else if loaded {
            statusInfoItem.title = "Status: Loaded (not running)"
            toggleItem.title = "Turn Bot Off"
        } else {
            statusInfoItem.title = "Status: Stopped"
            toggleItem.title = "Turn Bot On"
        }

        updateIcon(running: botRunning)
        statusItem.button?.toolTip = botRunning ? "Telegram bot is on" : "Telegram bot is off"
    }

    private func updateIcon(running: Bool) {
        guard let button = statusItem.button else { return }
        let symbol = running ? "paperplane.circle.fill" : "paperplane.circle"
        if let image = NSImage(systemSymbolName: symbol, accessibilityDescription: "Telegram bot") {
            image.isTemplate = true
            button.image = image
            button.title = ""
        } else {
            button.image = nil
            button.title = running ? "🤖" : "💤"
        }
    }

    @discardableResult
    private func runControl(_ action: String) -> String {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/bash")
        process.arguments = [controlScript, action]

        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = pipe

        do {
            try process.run()
            process.waitUntilExit()
            let data = pipe.fileHandleForReading.readDataToEndOfFile()
            return String(data: data, encoding: .utf8) ?? ""
        } catch {
            return ""
        }
    }
}

let projectRoot = ProcessInfo.processInfo.environment["TELEGRAM_BOT_PROJECT"]
    ?? "/Users/fe.tony/reviewcode/my2026/june/telegram-open-terminal"

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate = TrayController(projectRoot: projectRoot)
app.delegate = delegate
app.run()
