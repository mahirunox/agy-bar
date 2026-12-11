import AppKit
import Combine
import Foundation
import SwiftUI

// MARK: - Data Models

struct AgyConfig: Codable {
    var subscriptionMonthlyUsd: Double
    var currency: String
    var cnyRate: Double
    var budget5hUsd: Double
    var budget7dUsd: Double
    var contextWarnPct: Int
    var contextCritPct: Int
    var menubarMode: String
    var refreshIntervalSec: Int
}

struct TokenBucket: Codable {
    let calls: Int
    let inputTokens: Int
    let cacheReadTokens: Int
    let outputTokens: Int
    let totalTokens: Int
    let cacheHitRate: Double
    let costUsd: Double
    let cacheSavingsUsd: Double
    let uncachedCostUsd: Double
}

struct Rolling5hWindow: Codable {
    let calls: Int
    let totalTokens: Int
    let cacheHitRate: Double
    let costUsd: Double
    let cacheSavingsUsd: Double
    let budgetUsd: Double
    let budgetPct: Double
    let secondsUntilAgeOut: Int
}

struct Rolling7dWindow: Codable {
    let calls: Int
    let totalTokens: Int
    let cacheHitRate: Double
    let costUsd: Double
    let cacheSavingsUsd: Double
    let budgetUsd: Double
    let budgetPct: Double
}

struct MonthWindow: Codable {
    let calls: Int
    let totalTokens: Int
    let cacheHitRate: Double
    let costUsd: Double
    let cacheSavingsUsd: Double
    let subscriptionMonthlyUsd: Double
    let roiRatio: Double?
}

struct SnapshotWindows: Codable {
    let rolling5h: Rolling5hWindow
    let today: TokenBucket
    let rolling7d: Rolling7dWindow
    let month: MonthWindow
    let rolling30d: TokenBucket
    let allTime: TokenBucket
}

struct ContextInfo: Codable {
    let promptTokens: Int
    let inputTokens: Int
    let cacheReadTokens: Int
    let outputTokens: Int
    let limitTokens: Int
    let compactHintTokens: Int
    let cacheSweetSpotTokens: Int
    let usedPct: Double
    let cacheHitPct: Double
    let deltaPrompt: Int
    let remainingTokens: Int
    let health: String
}

struct SpeedInfo: Codable {
    let medianTokPerSec: Double?
    let medianDurationSec: Double?
    let sampleCount: Int
}

struct CompactionEvent: Codable {
    let stepIndex: Int
    let kind: String
    let beforeTokens: Int
    let afterTokens: Int
}

struct ActiveSession: Codable {
    let id: String
    let title: String
    let runState: String
    let modelLabel: String
    let modelShortLabel: String
    let context: ContextInfo
    let totals: TokenBucket
    let speed: SpeedInfo
    let compactions: [CompactionEvent]
}

struct ModelStat: Codable, Identifiable {
    let key: String
    let label: String
    let shortLabel: String
    let color: String
    let allTime: TokenBucket
    let rolling7d: TokenBucket
    let today: TokenBucket
    let speed: SpeedInfo
    var id: String { key }
}

struct RecentConversation: Codable, Identifiable {
    let id: String
    let title: String
    let runState: String
    let isSubagent: Bool
    let modelShortLabel: String
    let promptTokens: Int
    let usedPct: Double
    let costUsd: Double
    let compactionCount: Int
}

struct AgySnapshot: Codable {
    let ok: Bool
    let generatedAtMs: Int64
    let liveConnected: Bool
    let config: AgyConfig
    let activeSession: ActiveSession?
    let windows: SnapshotWindows
    let models: [ModelStat]
    let recentConversations: [RecentConversation]
}

struct MenubarConfig: Codable {
    let currency: String
    let cnyRate: Double
    let menubarMode: String
}

struct MenubarActive: Codable {
    let id: String
    let title: String
    let promptTokens: Int
    let limitTokens: Int
    let usedPct: Double
    let cacheHitPct: Double
    let health: String
}

struct MenubarSummary: Codable {
    let ok: Bool
    let generatedAtMs: Int64
    let liveConnected: Bool
    let config: MenubarConfig
    let active: MenubarActive?
    let todayCostUsd: Double
    let rolling5hCostUsd: Double
}

struct MenuBarDisplay: Equatable {
    let symbol: String
    let title: String
    let toolTip: String
}

// MARK: - Formatting Helpers

func fmtTokens(_ n: Int) -> String {
    let v = Double(n)
    if v >= 1_000_000_000 { return String(format: "%.2fB", v / 1_000_000_000) }
    if v >= 1_000_000 { return String(format: "%.2fM", v / 1_000_000) }
    if v >= 1_000 { return String(format: "%.1fk", v / 1_000) }
    return "\(n)"
}

func fmtMoney(_ usd: Double, currency: String, cnyRate: Double) -> String {
    let isCny = currency == "CNY"
    let val = isCny ? usd * cnyRate : usd
    let sym = isCny ? "¥" : "$"
    if val >= 100 { return String(format: "%@%.1f", sym, val) }
    if val >= 0.01 || val == 0 { return String(format: "%@%.2f", sym, val) }
    return String(format: "%@%.3f", sym, val)
}

func fmtMoney(_ usd: Double, cfg: AgyConfig) -> String {
    return fmtMoney(usd, currency: cfg.currency, cnyRate: cfg.cnyRate)
}

func fmtAgeOut(_ sec: Int) -> String {
    if sec <= 0 { return "窗口空闲" }
    let h = sec / 3600
    let m = (sec % 3600) / 60
    if h > 0 { return "最早 \(h)h\(m)m 后滑出" }
    return "最早 \(m)m 后滑出"
}

func colorFromHex(_ hex: String) -> Color {
    var clean = hex.trimmingCharacters(in: .whitespacesAndNewlines)
    if clean.hasPrefix("#") { clean.removeFirst() }
    guard clean.count == 6, let val = UInt64(clean, radix: 16) else { return .accentColor }
    let r = Double((val >> 16) & 0xFF) / 255.0
    let g = Double((val >> 8) & 0xFF) / 255.0
    let b = Double(val & 0xFF) / 255.0
    return Color(red: r, green: g, blue: b)
}

// MARK: - Store

final class AgyBarStore: ObservableObject {
    @Published var snapshot: AgySnapshot?
    /// Empty string means Auto-follow latest active conversation; non-empty means manually pinned.
    @Published var pinnedConvId: String = ""
    @Published var isLoading: Bool = false
    @Published var errorText: String?
    @Published var showSettings: Bool = false
    @Published var usingSidecarBridge: Bool = false

    private let agyHome: String
    private let cliPath: String
    private let nodePath: String
    private let bridgePath: String
    private let session: URLSession
    private var pollTimer: Timer?
    private var isPopoverOpen: Bool = false
    private var isAgyFrontmost: Bool = false
    private var isRefreshing: Bool = false
    private var lastFetchAt: Date = .distantPast
    private var lastCliFallbackAt: Date = .distantPast
    private var lastMenubarEtag: String = ""
    private var lastSnapshotEtag: String = ""
    private var lastDisplay: MenuBarDisplay?
    var onMenuBarDisplay: ((MenuBarDisplay) -> Void)?

    init() {
        let home = NSHomeDirectory()
        self.agyHome = ProcessInfo.processInfo.environment["AGY_BAR_HOME"] ?? "\(home)/.agy-bar"
        self.cliPath = "\(agyHome)/bin/agy-bar"
        self.bridgePath = "\(agyHome)/sidecar-bridge.json"
        self.nodePath = Self.resolveNodeBinary(agyHome: agyHome)

        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 1.8
        cfg.timeoutIntervalForResource = 2.5
        self.session = URLSession(configuration: cfg)

        self.isAgyFrontmost = Self.isAntigravityApp(NSWorkspace.shared.frontmostApplication)
        reschedulePolling()

        let nc = NSWorkspace.shared.notificationCenter
        nc.addObserver(
            forName: NSWorkspace.didWakeNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            self?.refresh(force: true)
        }
        nc.addObserver(
            forName: NSWorkspace.didActivateApplicationNotification,
            object: nil,
            queue: .main
        ) { [weak self] note in
            guard let self else { return }
            let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
            let nowFront = Self.isAntigravityApp(app)
            let changed = (nowFront != self.isAgyFrontmost)
            self.isAgyFrontmost = nowFront
            if changed {
                self.reschedulePolling()
                if nowFront && Date().timeIntervalSince(self.lastFetchAt) >= 4.0 {
                    self.refresh()
                }
            }
        }
    }

    private static func isAntigravityApp(_ app: NSRunningApplication?) -> Bool {
        guard let app else { return false }
        let name = (app.localizedName ?? "").lowercased()
        let bid = (app.bundleIdentifier ?? "").lowercased()
        return name.contains("antigravity") || bid.contains("antigravity")
    }

    private static func resolveNodeBinary(agyHome: String) -> String {
        let recordedPath = "\(agyHome)/node-path.txt"
        if let raw = try? String(contentsOfFile: recordedPath, encoding: .utf8) {
            let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty && FileManager.default.isExecutableFile(atPath: trimmed) {
                return trimmed
            }
        }
        let candidates = [
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node",
            "/usr/bin/node"
        ]
        for c in candidates where FileManager.default.isExecutableFile(atPath: c) {
            return c
        }
        return "/usr/bin/env"
    }

    func setPopoverOpen(_ open: Bool) {
        guard isPopoverOpen != open else { return }
        isPopoverOpen = open
        reschedulePolling()
        if open {
            refresh(force: true)
        }
    }

    private func reschedulePolling() {
        let interval: TimeInterval
        if isPopoverOpen {
            interval = 8.0
        } else if isAgyFrontmost {
            interval = 10.0
        } else {
            interval = 60.0
        }
        pollTimer?.invalidate()
        let t = Timer.scheduledTimer(withTimeInterval: interval, repeats: true) { [weak self] _ in
            self?.refresh()
        }
        t.tolerance = interval >= 30 ? 10.0 : 2.0
        pollTimer = t
    }

    private enum BridgeFetchResult {
        case notModified
        case ok(Data, String)
        case unavailable
    }

    private func fetchViaSidecarBridgeSync(path: String, targetConv: String, etag: String, force: Bool) -> BridgeFetchResult {
        guard let raw = try? Data(contentsOf: URL(fileURLWithPath: bridgePath)),
              let obj = try? JSONSerialization.jsonObject(with: raw) as? [String: Any],
              let baseUrl = obj["url"] as? String else {
            return .unavailable
        }
        let uiToken = (obj["uiToken"] as? String) ?? ""
        var queryItems: [String] = []
        if !targetConv.isEmpty,
           let encoded = targetConv.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) {
            queryItems.append("conv=\(encoded)")
        }
        if force {
            queryItems.append("force=1")
        }
        let urlStr = queryItems.isEmpty ? "\(baseUrl)\(path)" : "\(baseUrl)\(path)?\(queryItems.joined(separator: "&"))"
        guard let url = URL(string: urlStr) else { return .unavailable }

        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.cachePolicy = .reloadIgnoringLocalCacheData
        if !uiToken.isEmpty {
            req.setValue(uiToken, forHTTPHeaderField: "X-Sidecar-Token")
        }
        if !force && !etag.isEmpty {
            req.setValue(etag, forHTTPHeaderField: "If-None-Match")
        }

        let sem = DispatchSemaphore(value: 0)
        var outcome: BridgeFetchResult = .unavailable
        let task = session.dataTask(with: req) { data, response, error in
            if error == nil, let http = response as? HTTPURLResponse {
                if http.statusCode == 304 {
                    outcome = .notModified
                } else if http.statusCode == 200, let data, !data.isEmpty {
                    let respEtag = http.value(forHTTPHeaderField: "ETag") ?? ""
                    outcome = .ok(data, respEtag)
                }
            }
            sem.signal()
        }
        task.resume()
        _ = sem.wait(timeout: .now() + 2.0)
        return outcome
    }

    private func emitDisplayIfChanged(_ display: MenuBarDisplay) {
        if lastDisplay != display {
            lastDisplay = display
            onMenuBarDisplay?(display)
        }
    }

    func refresh(pinConvId: String? = nil, force: Bool = false) {
        if let pinConvId {
            pinnedConvId = pinConvId
            lastMenubarEtag = ""
            lastSnapshotEtag = ""
        }
        guard !isRefreshing else { return }
        isRefreshing = true
        lastFetchAt = Date()
        let needFullSnapshot = isPopoverOpen || (snapshot == nil && force)
        if needFullSnapshot {
            DispatchQueue.main.async { self.isLoading = true }
        }

        let targetConv = pinnedConvId
        let node = nodePath
        let cli = cliPath
        let home = agyHome
        let curMenubarEtag = lastMenubarEtag
        let curSnapshotEtag = lastSnapshotEtag

        DispatchQueue.global(qos: .utility).async { [weak self] in
            defer {
                DispatchQueue.main.async {
                    self?.isRefreshing = false
                    self?.isLoading = false
                }
            }
            guard let self else { return }

            // 1. Popover closed -> ultra-light /api/menubar with ETag 304 (near-zero CPU & memory)
            if !needFullSnapshot {
                switch self.fetchViaSidecarBridgeSync(
                    path: "/api/menubar",
                    targetConv: targetConv,
                    etag: curMenubarEtag,
                    force: force
                ) {
                case .notModified:
                    return
                case .ok(let data, let respEtag):
                    if let summary = try? JSONDecoder().decode(MenubarSummary.self, from: data) {
                        DispatchQueue.main.async {
                            self.errorText = nil
                            self.usingSidecarBridge = true
                            self.lastMenubarEtag = respEtag
                            self.emitDisplayIfChanged(Self.makeDisplay(from: summary, isPinned: !targetConv.isEmpty))
                        }
                        return
                    }
                case .unavailable:
                    // Avoid spawning Node CLI frequently while Antigravity is closed and popover is closed
                    if !force && Date().timeIntervalSince(self.lastCliFallbackAt) < 60.0 {
                        return
                    }
                }
            } else {
                // 2. Popover open -> full /api/snapshot with ETag 304
                switch self.fetchViaSidecarBridgeSync(
                    path: "/api/snapshot",
                    targetConv: targetConv,
                    etag: curSnapshotEtag,
                    force: force
                ) {
                case .notModified:
                    return
                case .ok(let data, let respEtag):
                    if let decoded = try? JSONDecoder().decode(AgySnapshot.self, from: data) {
                        DispatchQueue.main.async {
                            self.errorText = nil
                            self.usingSidecarBridge = true
                            self.lastSnapshotEtag = respEtag
                            self.snapshot = decoded
                            self.emitDisplayIfChanged(Self.makeDisplay(from: decoded, isPinned: !targetConv.isEmpty))
                        }
                        return
                    }
                case .unavailable:
                    break
                }
            }

            // 3. Fallback: direct CLI scan when Antigravity / Sidecar is not running
            self.lastCliFallbackAt = Date()
            let proc = Process()
            if node == "/usr/bin/env" {
                proc.executableURL = URL(fileURLWithPath: "/usr/bin/env")
                var args = ["node", cli, "snapshot", "--json", "--fast"]
                if !targetConv.isEmpty { args.append(contentsOf: ["--conv", targetConv]) }
                proc.arguments = args
            } else {
                proc.executableURL = URL(fileURLWithPath: node)
                var args = [cli, "snapshot", "--json", "--fast"]
                if !targetConv.isEmpty { args.append(contentsOf: ["--conv", targetConv]) }
                proc.arguments = args
            }

            var env = ProcessInfo.processInfo.environment
            env["AGY_BAR_HOME"] = home
            proc.environment = env

            let outPipe = Pipe()
            let errPipe = Pipe()
            proc.standardOutput = outPipe
            proc.standardError = errPipe

            do {
                try proc.run()
                let data = outPipe.fileHandleForReading.readDataToEndOfFile()
                proc.waitUntilExit()

                guard proc.terminationStatus == 0, !data.isEmpty else {
                    let errData = errPipe.fileHandleForReading.readDataToEndOfFile()
                    let errMsg = String(data: errData, encoding: .utf8) ?? "Snapshot failed"
                    DispatchQueue.main.async { self.errorText = errMsg.trimmingCharacters(in: .whitespacesAndNewlines) }
                    return
                }

                let decoded = try JSONDecoder().decode(AgySnapshot.self, from: data)
                DispatchQueue.main.async {
                    self.errorText = nil
                    self.usingSidecarBridge = false
                    self.snapshot = decoded
                    self.emitDisplayIfChanged(Self.makeDisplay(from: decoded, isPinned: !targetConv.isEmpty))
                }
            } catch {
                DispatchQueue.main.async {
                    self.errorText = error.localizedDescription
                }
            }
        }
    }

    func updateConfig(_ pairs: [(String, String)]) {
        let node = nodePath
        let cli = cliPath
        let home = agyHome

        DispatchQueue.global(qos: .utility).async { [weak self] in
            let proc = Process()
            var args = [cli, "config", "--json"]
            for (k, v) in pairs {
                args.append("--set")
                args.append("\(k)=\(v)")
            }
            if node == "/usr/bin/env" {
                proc.executableURL = URL(fileURLWithPath: "/usr/bin/env")
                proc.arguments = ["node"] + args
            } else {
                proc.executableURL = URL(fileURLWithPath: node)
                proc.arguments = args
            }
            var env = ProcessInfo.processInfo.environment
            env["AGY_BAR_HOME"] = home
            proc.environment = env
            try? proc.run()
            proc.waitUntilExit()
            DispatchQueue.main.async {
                self?.lastMenubarEtag = ""
                self?.lastSnapshotEtag = ""
                self?.refresh(force: true)
            }
        }
    }

    func openFullDashboard() {
        let bridgePath = "\(agyHome)/sidecar-bridge.json"
        if let data = try? Data(contentsOf: URL(fileURLWithPath: bridgePath)),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let urlStr = obj["url"] as? String {
            let tok = (obj["uiToken"] as? String) ?? ""
            let fullUrlStr = tok.isEmpty ? "\(urlStr)/?view=full" : "\(urlStr)/?view=full&token=\(tok)"
            if let url = URL(string: fullUrlStr) {
                NSWorkspace.shared.open(url)
                return
            }
        }
        // Fallback: open via CLI standalone server in background
        let proc = Process()
        if nodePath == "/usr/bin/env" {
            proc.executableURL = URL(fileURLWithPath: "/usr/bin/env")
            proc.arguments = ["node", cliPath, "open-dashboard"]
        } else {
            proc.executableURL = URL(fileURLWithPath: nodePath)
            proc.arguments = [cliPath, "open-dashboard"]
        }
        var env = ProcessInfo.processInfo.environment
        env["AGY_BAR_HOME"] = agyHome
        proc.environment = env
        try? proc.run()
    }

    private static func makeDisplay(from summary: MenubarSummary, isPinned: Bool) -> MenuBarDisplay {
        let cfg = summary.config
        let act = summary.active
        let pct = Int(round(act?.usedPct ?? 0))
        let health = act?.health ?? "healthy"
        let todayMoney = fmtMoney(summary.todayCostUsd, currency: cfg.currency, cnyRate: cfg.cnyRate)
        let fiveHMoney = fmtMoney(summary.rolling5hCostUsd, currency: cfg.currency, cnyRate: cfg.cnyRate)

        let symbol: String
        switch health {
        case "critical": symbol = "exclamationmark.triangle.fill"
        case "warning": symbol = "gauge.with.dots.needle.67percent"
        default: symbol = "gauge.with.dots.needle.33percent"
        }

        let title: String
        switch cfg.menubarMode {
        case "ctx_and_5h":
            title = " \(pct)% · \(fiveHMoney)"
        case "today_cost":
            title = " \(todayMoney)"
        case "ctx_only":
            title = " \(pct)%"
        default:
            title = " \(pct)% · \(todayMoney)"
        }

        let modeTag = isPinned ? "已锁定会话" : "自动跟随"
        let sessionLine = act.map {
            "[\(modeTag)] \($0.title)\n上下文: \(fmtTokens($0.promptTokens)) / \(fmtTokens($0.limitTokens)) (\(String(format: "%.1f", $0.usedPct))%) · 缓存 \(String(format: "%.0f", $0.cacheHitPct))%"
        } ?? "暂无活跃会话"
        let tip = "AGY Bar\n\(sessionLine)\n今日等效 API: \(todayMoney) · 5h: \(fiveHMoney)"
        return MenuBarDisplay(symbol: symbol, title: title, toolTip: tip)
    }

    private static func makeDisplay(from snap: AgySnapshot, isPinned: Bool) -> MenuBarDisplay {
        let cfg = snap.config
        let act = snap.activeSession
        let pct = Int(round(act?.context.usedPct ?? 0))
        let health = act?.context.health ?? "healthy"
        let todayMoney = fmtMoney(snap.windows.today.costUsd, cfg: cfg)
        let fiveHMoney = fmtMoney(snap.windows.rolling5h.costUsd, cfg: cfg)

        let symbol: String
        switch health {
        case "critical": symbol = "exclamationmark.triangle.fill"
        case "warning": symbol = "gauge.with.dots.needle.67percent"
        default: symbol = "gauge.with.dots.needle.33percent"
        }

        let title: String
        switch cfg.menubarMode {
        case "ctx_and_5h":
            title = " \(pct)% · \(fiveHMoney)"
        case "today_cost":
            title = " \(todayMoney)"
        case "ctx_only":
            title = " \(pct)%"
        default:
            title = " \(pct)% · \(todayMoney)"
        }

        let modeTag = isPinned ? "已锁定会话" : "自动跟随"
        let sessionLine = act.map {
            "[\(modeTag)] \($0.title)\n上下文: \(fmtTokens($0.context.promptTokens)) / \(fmtTokens($0.context.limitTokens)) (\(String(format: "%.1f", $0.context.usedPct))%) · 缓存 \(String(format: "%.0f", $0.context.cacheHitPct))%"
        } ?? "暂无活跃会话"
        let tip = "AGY Bar\n\(sessionLine)\n今日等效 API: \(todayMoney) · 5h: \(fiveHMoney)"
        return MenuBarDisplay(symbol: symbol, title: title, toolTip: tip)
    }
}

// MARK: - SwiftUI Views

struct SegmentedHorizonBar: View {
    let context: ContextInfo

    var body: some View {
        GeometryReader { geo in
            let w = max(1, geo.size.width)
            let denom = max(1.0, Double(context.limitTokens))
            let cacheW = min(w, w * Double(context.cacheReadTokens) / denom)
            let freshW = min(w - cacheW, w * Double(context.inputTokens) / denom)
            let outW = min(w - cacheW - freshW, w * Double(context.outputTokens) / denom)
            let sweetX = min(w - 2, w * Double(context.cacheSweetSpotTokens) / denom)
            let compactX = min(w - 2, w * Double(context.compactHintTokens) / denom)

            ZStack(alignment: .leading) {
                RoundedRectangle(cornerRadius: 4)
                    .fill(Color.primary.opacity(0.08))
                HStack(spacing: 0) {
                    Rectangle().fill(Color(red: 0.12, green: 0.76, blue: 0.56)).frame(width: cacheW)
                    Rectangle().fill(Color(red: 0.23, green: 0.53, blue: 0.96)).frame(width: freshW)
                    Rectangle().fill(Color(red: 0.48, green: 0.50, blue: 0.96)).frame(width: outW)
                }
                .clipShape(RoundedRectangle(cornerRadius: 4))

                Rectangle()
                    .fill(Color.primary.opacity(0.35))
                    .frame(width: 1.2)
                    .offset(x: sweetX)
                Rectangle()
                    .fill(Color.orange.opacity(0.85))
                    .frame(width: 1.5)
                    .offset(x: compactX)
            }
        }
        .frame(height: 11)
    }
}

struct BurnProgressRow: View {
    let label: String
    let valueText: String
    let leftMeta: String
    let rightMeta: String
    let pct: Double

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(label).font(.system(size: 11.5, weight: .medium))
                Spacer()
                Text(valueText).font(.system(size: 11.5, design: .monospaced)).foregroundColor(.primary)
            }
            GeometryReader { geo in
                let clamped = min(1.0, max(0.0, pct / 100.0))
                let fillColor: Color = pct >= 100 ? .red : (pct >= 75 ? .orange : .accentColor)
                ZStack(alignment: .leading) {
                    RoundedRectangle(cornerRadius: 3).fill(Color.primary.opacity(0.09))
                    RoundedRectangle(cornerRadius: 3).fill(fillColor).frame(width: geo.size.width * clamped)
                }
            }
            .frame(height: 6)
            HStack {
                Text(leftMeta).font(.system(size: 10.5, design: .monospaced)).foregroundColor(.secondary)
                Spacer()
                Text(rightMeta).font(.system(size: 10.5, design: .monospaced)).foregroundColor(.secondary)
            }
        }
    }
}

struct PopoverContentView: View {
    @ObservedObject var store: AgyBarStore
    @State private var modelRange: String = "allTime"

    var body: some View {
        VStack(spacing: 0) {
            headerBar
            Divider()
            if store.showSettings, let cfg = store.snapshot?.config {
                SettingsInlineView(store: store, initial: cfg)
            } else if let snap = store.snapshot {
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        summaryStrip(snap)
                        activeSessionSection(snap)
                        rollingBurnSection(snap)
                        modelsSection(snap)
                    }
                    .padding(12)
                }
            } else if let err = store.errorText {
                VStack(spacing: 8) {
                    Text("无法读取遥测数据").font(.headline)
                    Text(err).font(.caption).foregroundColor(.secondary).multilineTextAlignment(.center)
                    Button("重试") { store.refresh() }
                }
                .padding(20)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ProgressView("正在读取本地会话日志…")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            Divider()
            footerBar
        }
        .frame(width: 390, height: 550)
    }

    private var headerBar: some View {
        HStack(spacing: 8) {
            Circle()
                .fill(Color(red: 0.23, green: 0.53, blue: 0.96))
                .frame(width: 8, height: 8)
            Text("AGY Bar")
                .font(.system(size: 13, weight: .semibold))
            Text(store.usingSidecarBridge && (store.snapshot?.liveConnected == true) ? "已连 AGY" : "本地只读")
                .font(.system(size: 10))
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(
                    store.usingSidecarBridge && (store.snapshot?.liveConnected == true)
                        ? Color(red: 0.12, green: 0.76, blue: 0.56).opacity(0.15)
                        : Color.primary.opacity(0.07)
                )
                .cornerRadius(99)
                .foregroundColor(
                    store.usingSidecarBridge && (store.snapshot?.liveConnected == true)
                        ? Color(red: 0.12, green: 0.76, blue: 0.56)
                        : .secondary
                )
            Spacer()
            if let cfg = store.snapshot?.config {
                Button(cfg.currency == "CNY" ? "CNY ¥" : "USD $") {
                    let next = cfg.currency == "CNY" ? "USD" : "CNY"
                    store.updateConfig([("currency", next)])
                }
                .buttonStyle(.borderless)
                .font(.system(size: 11, design: .monospaced))
            }
            Button {
                store.refresh(force: true)
            } label: {
                Image(systemName: "arrow.clockwise")
                    .font(.system(size: 11.5))
            }
            .buttonStyle(.borderless)
            .help("立即刷新")

            Button {
                store.showSettings.toggle()
            } label: {
                Image(systemName: store.showSettings ? "xmark" : "slider.horizontal.3")
                    .font(.system(size: 11.5))
            }
            .buttonStyle(.borderless)
            .help("预算与菜单栏设置")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
    }

    private func summaryStrip(_ snap: AgySnapshot) -> some View {
        let cfg = snap.config
        let w = snap.windows
        return HStack(spacing: 0) {
            metricBox(
                title: "今日费用",
                value: fmtMoney(w.today.costUsd, cfg: cfg),
                sub: "\(fmtTokens(w.today.totalTokens)) tok"
            )
            Divider().frame(height: 36)
            metricBox(
                title: "近 7 天",
                value: fmtMoney(w.rolling7d.costUsd, cfg: cfg),
                sub: "\(w.rolling7d.calls) 次"
            )
            Divider().frame(height: 36)
            metricBox(
                title: "本月价值",
                value: fmtMoney(w.month.costUsd, cfg: cfg),
                sub: w.month.roiRatio.map { "回本 \(String(format: "%.1f", $0))×" } ?? "\(w.month.calls) 次"
            )
            Divider().frame(height: 36)
            metricBox(
                title: "缓存已省",
                value: fmtMoney(w.allTime.cacheSavingsUsd, cfg: cfg),
                sub: "命中 \(String(format: "%.0f", w.allTime.cacheHitRate))%",
                accent: Color(red: 0.12, green: 0.76, blue: 0.56)
            )
        }
        .padding(.vertical, 8)
        .background(Color.primary.opacity(0.04))
        .cornerRadius(8)
    }

    private func metricBox(title: String, value: String, sub: String, accent: Color? = nil) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).font(.system(size: 10)).foregroundColor(.secondary)
            Text(value)
                .font(.system(size: 13.5, weight: .semibold, design: .monospaced))
                .foregroundColor(accent ?? .primary)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
            Text(sub).font(.system(size: 9.5, design: .monospaced)).foregroundColor(.secondary).lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 8)
    }

    private func activeSessionSection(_ snap: AgySnapshot) -> some View {
        let cfg = snap.config
        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Picker("会话", selection: Binding(
                    get: { store.pinnedConvId },
                    set: { newId in store.refresh(pinConvId: newId) }
                )) {
                    Text("自动跟随：\(snap.activeSession?.title ?? "最近活跃会话")").tag("")
                    Divider()
                    ForEach(snap.recentConversations.prefix(15)) { conv in
                        Text("\(conv.title) (\(Int(round(conv.usedPct)))%)").tag(conv.id)
                    }
                }
                .labelsHidden()
                .controlSize(.small)

                if !store.pinnedConvId.isEmpty {
                    Button("自动") {
                        store.refresh(pinConvId: "")
                    }
                    .buttonStyle(.borderless)
                    .font(.system(size: 10.5, weight: .medium))
                    .foregroundColor(.accentColor)
                    .help("恢复自动跟随最新活跃会话")
                }

                if let health = snap.activeSession?.context.health {
                    let badgeText = health == "critical" ? "建议压缩" : (health == "warning" ? "留意水位" : "健康")
                    let badgeColor: Color = health == "critical" ? .red : (health == "warning" ? .orange : Color(red: 0.12, green: 0.76, blue: 0.56))
                    Text(badgeText)
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundColor(badgeColor)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(badgeColor.opacity(0.14))
                        .cornerRadius(99)
                }
            }

            if let act = snap.activeSession {
                HStack(alignment: .firstTextBaseline) {
                    Text(fmtTokens(act.context.promptTokens))
                        .font(.system(size: 20, weight: .bold, design: .monospaced))
                    Text("/ \(fmtTokens(act.context.limitTokens))")
                        .font(.system(size: 11.5, design: .monospaced))
                        .foregroundColor(.secondary)
                    Text(String(format: "%.1f%%", act.context.usedPct))
                        .font(.system(size: 12, weight: .semibold, design: .monospaced))
                        .foregroundColor(.accentColor)
                    Spacer()
                    Text(act.modelShortLabel)
                        .font(.system(size: 11, weight: .medium))
                        .foregroundColor(.secondary)
                }

                SegmentedHorizonBar(context: act.context)

                HStack(spacing: 10) {
                    Text("缓存 \(String(format: "%.0f", act.context.cacheHitPct))%")
                    Text("本会 \(fmtMoney(act.totals.costUsd, cfg: cfg))")
                    Text("速率 \(act.speed.medianTokPerSec.map { String(format: "%.0f tok/s", $0) } ?? "--")")
                    Spacer()
                    Text("压缩 \(act.compactions.count)")
                }
                .font(.system(size: 10.5, design: .monospaced))
                .foregroundColor(.secondary)
            } else {
                Text("暂无本地会话记录").font(.caption).foregroundColor(.secondary)
            }
        }
        .padding(10)
        .background(Color.primary.opacity(0.04))
        .cornerRadius(8)
    }

    private func rollingBurnSection(_ snap: AgySnapshot) -> some View {
        let cfg = snap.config
        let r5 = snap.windows.rolling5h
        let r7 = snap.windows.rolling7d
        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("滚动窗口消耗").font(.system(size: 12, weight: .semibold))
                Spacer()
                Text("本机参考预算").font(.system(size: 10)).foregroundColor(.secondary)
            }
            BurnProgressRow(
                label: "近 5 小时",
                valueText: "\(fmtMoney(r5.costUsd, cfg: cfg)) / \(fmtMoney(r5.budgetUsd, cfg: cfg)) (\(Int(round(r5.budgetPct)))%)",
                leftMeta: "\(fmtTokens(r5.totalTokens)) tok · \(r5.calls) 次",
                rightMeta: fmtAgeOut(r5.secondsUntilAgeOut),
                pct: r5.budgetPct
            )
            BurnProgressRow(
                label: "近 7 天",
                valueText: "\(fmtMoney(r7.costUsd, cfg: cfg)) / \(fmtMoney(r7.budgetUsd, cfg: cfg)) (\(Int(round(r7.budgetPct)))%)",
                leftMeta: "\(fmtTokens(r7.totalTokens)) tok · \(r7.calls) 次",
                rightMeta: "缓存省 \(fmtMoney(r7.cacheSavingsUsd, cfg: cfg))",
                pct: r7.budgetPct
            )
        }
        .padding(10)
        .background(Color.primary.opacity(0.04))
        .cornerRadius(8)
    }

    private func modelsSection(_ snap: AgySnapshot) -> some View {
        let cfg = snap.config
        let items: [(ModelStat, TokenBucket)] = snap.models.compactMap { m in
            let b = modelRange == "today" ? m.today : (modelRange == "rolling7d" ? m.rolling7d : m.allTime)
            return b.calls > 0 ? (m, b) : nil
        }.sorted { $0.1.costUsd > $1.1.costUsd }

        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("模型拆解与速率").font(.system(size: 12, weight: .semibold))
                Spacer()
                Picker("", selection: $modelRange) {
                    Text("累计").tag("allTime")
                    Text("7天").tag("rolling7d")
                    Text("今日").tag("today")
                }
                .pickerStyle(.segmented)
                .controlSize(.mini)
                .frame(width: 130)
            }
            if items.isEmpty {
                Text("当前时间范围无记录").font(.caption).foregroundColor(.secondary)
            } else {
                ForEach(items.prefix(6), id: \.0.id) { (m, b) in
                    HStack(spacing: 8) {
                        Circle().fill(colorFromHex(m.color)).frame(width: 7, height: 7)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(m.shortLabel).font(.system(size: 11.5, weight: .medium))
                            Text("\(b.calls)次 · \(fmtTokens(b.totalTokens)) · 缓存\(Int(round(b.cacheHitRate)))%")
                                .font(.system(size: 10, design: .monospaced))
                                .foregroundColor(.secondary)
                        }
                        Spacer()
                        VStack(alignment: .trailing, spacing: 1) {
                            Text(fmtMoney(b.costUsd, cfg: cfg))
                                .font(.system(size: 11.5, weight: .semibold, design: .monospaced))
                            Text(m.speed.medianTokPerSec.map { "\(Int(round($0))) tok/s" } ?? "--")
                                .font(.system(size: 10, design: .monospaced))
                                .foregroundColor(.secondary)
                        }
                    }
                    .padding(.vertical, 2)
                }
            }
        }
        .padding(10)
        .background(Color.primary.opacity(0.04))
        .cornerRadius(8)
    }

    private var footerBar: some View {
        HStack {
            Button {
                store.openFullDashboard()
            } label: {
                Label("打开完整网页看板", systemImage: "macwindow")
                    .font(.system(size: 11.5))
            }
            .buttonStyle(.borderless)
            Spacer()
            Button("退出") {
                NSApplication.shared.terminate(nil)
            }
            .buttonStyle(.borderless)
            .font(.system(size: 11.5))
            .foregroundColor(.secondary)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
    }
}

struct SettingsInlineView: View {
    @ObservedObject var store: AgyBarStore
    @State private var menubarMode: String
    @State private var currency: String
    @State private var subUsd: String
    @State private var budget5h: String
    @State private var budget7d: String

    init(store: AgyBarStore, initial: AgyConfig) {
        self.store = store
        _menubarMode = State(initialValue: initial.menubarMode)
        _currency = State(initialValue: initial.currency)
        _subUsd = State(initialValue: String(format: "%.0f", initial.subscriptionMonthlyUsd))
        _budget5h = State(initialValue: String(format: "%.0f", initial.budget5hUsd))
        _budget7d = State(initialValue: String(format: "%.0f", initial.budget7dUsd))
    }

    var body: some View {
        Form {
            Picker("菜单栏显示", selection: $menubarMode) {
                Text("上下文% + 今日费用").tag("ctx_and_today")
                Text("上下文% + 5h费用").tag("ctx_and_5h")
                Text("仅今日费用").tag("today_cost")
                Text("仅上下文%").tag("ctx_only")
            }
            Picker("显示币种", selection: $currency) {
                Text("美元 (USD $)").tag("USD")
                Text("人民币 (CNY ¥)").tag("CNY")
            }
            TextField("月订阅费 (USD)", text: $subUsd)
            TextField("5h 参考预算 (USD)", text: $budget5h)
            TextField("7d 参考预算 (USD)", text: $budget7d)
            HStack {
                Spacer()
                Button("取消") { store.showSettings = false }
                Button("保存") {
                    store.updateConfig([
                        ("menubarMode", menubarMode),
                        ("currency", currency),
                        ("subscriptionMonthlyUsd", subUsd),
                        ("budget5hUsd", budget5h),
                        ("budget7dUsd", budget7d)
                    ])
                    store.showSettings = false
                }
                .keyboardShortcut(.defaultAction)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

// MARK: - AppDelegate

final class AppDelegate: NSObject, NSApplicationDelegate, NSPopoverDelegate {
    private var statusItem: NSStatusItem!
    private var popover: NSPopover!
    private let store = AgyBarStore()
    private var eventMonitor: Any?

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)

        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let btn = statusItem.button {
            btn.image = NSImage(systemSymbolName: "gauge.with.dots.needle.33percent", accessibilityDescription: "AGY Bar")
            btn.imagePosition = .imageLeading
            btn.title = " AGY"
            btn.font = NSFont.monospacedDigitSystemFont(ofSize: 12, weight: .medium)
            btn.action = #selector(togglePopover(_:))
            btn.target = self
        }

        popover = NSPopover()
        popover.contentSize = NSSize(width: 390, height: 550)
        popover.behavior = .transient
        popover.delegate = self
        popover.contentViewController = NSHostingController(rootView: PopoverContentView(store: store))

        store.onMenuBarDisplay = { [weak self] disp in
            guard let btn = self?.statusItem.button else { return }
            btn.image = NSImage(systemSymbolName: disp.symbol, accessibilityDescription: "AGY Bar")
            btn.title = disp.title
            btn.toolTip = disp.toolTip
        }
        store.refresh()
    }

    @objc private func togglePopover(_ sender: Any?) {
        guard let btn = statusItem.button else { return }
        if popover.isShown {
            popover.performClose(sender)
        } else {
            store.setPopoverOpen(true)
            popover.show(relativeTo: btn.bounds, of: btn, preferredEdge: .minY)
            NSApp.activate(ignoringOtherApps: true)
            startOutsideClickMonitor()
        }
    }

    func popoverDidClose(_ notification: Notification) {
        store.setPopoverOpen(false)
        stopOutsideClickMonitor()
    }

    private func startOutsideClickMonitor() {
        stopOutsideClickMonitor()
        eventMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in
            if self?.popover.isShown == true {
                self?.popover.performClose(nil)
            }
        }
    }

    private func stopOutsideClickMonitor() {
        if let m = eventMonitor {
            NSEvent.removeMonitor(m)
            eventMonitor = nil
        }
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.run()
