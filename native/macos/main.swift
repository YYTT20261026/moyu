// MoYu · macOS 桌面动态壁纸
// Borderless windows one level above the desktop picture (below the icons) render the pond
// on every space of every screen; a transparent window above the desktop icons passes clicks on the
// pond's own controls through to it. A menu-bar item controls the app, and a normal window
// opens the pond for interaction and settings. All web views share one local-storage store,
// and every save one of them makes is passed straight on to the others, so they stay in step.
import Cocoa
import ServiceManagement
import WebKit

// The wallpaper must not take key status on an ordinary click: doing so activates this app and makes
// Stage Manager switch to it. Only a panel needs typing, so key status is granted for that moment.
final class WallpaperWindow: NSWindow {
  var wantsKey = false
  override var canBecomeKey: Bool { wantsKey }
  override var canBecomeMain: Bool { false }
}

// The click catcher must never take focus or activate the app: canJoinAllApplications would make it
// join the front app's Stage Manager group, so a click on it switches apps. An auxiliary window stays
// out of that group, and refusing key status keeps AppKit from promoting the app on a click.
final class ClickOverlayWindow: NSWindow {
  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }
}

// Finder's desktop window lies over every screen above the wallpaper (it holds the desktop icons and
// drag-selection), so the wallpaper itself never receives a click. This view fills a transparent window
// just below ordinary app windows; while the cursor is over the pond's controls it catches the mouse and
// hands each event to the wallpaper page. Both windows cover the same screen, so points carry over unchanged.
final class ClickCatcher: NSView {
  weak var target: WKWebView?
  var onRelease: (() -> Void)?
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    for area in trackingAreas { removeTrackingArea(area) }
    addTrackingArea(NSTrackingArea(rect: bounds, options: [.mouseMoved, .activeAlways, .inVisibleRect], owner: self))
  }
  private func relay(_ e: NSEvent, _ deliver: (WKWebView, NSEvent) -> Void) {
    guard let web = target, let window = web.window,
      let event = NSEvent.mouseEvent(
        with: e.type, location: e.locationInWindow, modifierFlags: e.modifierFlags, timestamp: e.timestamp,
        windowNumber: window.windowNumber, context: nil, eventNumber: e.eventNumber, clickCount: e.clickCount,
        pressure: e.pressure)
    else { return }
    deliver(web, event)
  }
  override func mouseDown(with e: NSEvent) { relay(e) { $0.mouseDown(with: $1) } }
  override func mouseUp(with e: NSEvent) { relay(e) { $0.mouseUp(with: $1) }; onRelease?() }
  override func mouseDragged(with e: NSEvent) { relay(e) { $0.mouseDragged(with: $1) } }
  override func mouseMoved(with e: NSEvent) { relay(e) { $0.mouseMoved(with: $1) } }
  override func rightMouseDown(with e: NSEvent) {}
  override func scrollWheel(with e: NSEvent) { target?.scrollWheel(with: e) }
}

// One screen's wallpaper: the pond page, the click catcher above the desktop icons, and what the page reports.
final class Pane {
  let window: WallpaperWindow, webView: WKWebView, overlay: NSWindow, catcher: ClickCatcher
  // Screen coordinates. "shared" gives one pane the union of every screen instead of a single NSScreen.
  let frame: NSRect
  var rects: [CGRect] = []  // the pond's controls, in screen coordinates
  var hot = false  // cursor over a control: the catcher takes the mouse
  var dragging = false  // the card is being moved: keep the catcher taking the mouse off-control
  var modal = false  // a panel is open: the whole wallpaper is lifted above the icons and takes the keyboard
  init(window: WallpaperWindow, webView: WKWebView, overlay: NSWindow, catcher: ClickCatcher, frame: NSRect) {
    self.window = window; self.webView = webView; self.overlay = overlay; self.catcher = catcher; self.frame = frame
  }
}

// WKUserContentController retains its handlers; this keeps it from retaining the app delegate.
final class WeakScriptHandler: NSObject, WKScriptMessageHandler {
  weak var target: WKScriptMessageHandler?
  init(_ target: WKScriptMessageHandler) { self.target = target }
  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    target?.userContentController(controller, didReceive: message)
  }
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate {
  private var wallpaper: [Pane] = []
  private var mouseMonitors: [Any] = []
  // A desktop tap can be a plain feed, a double tap, or a held handful. The global monitor only sees
  // press and release, so the timing is tracked here and forwarded to the page.
  private var lastTapAt: TimeInterval = 0
  private var lastTapPoint = NSPoint.zero
  private var pointerDown = false
  private var holdWork: DispatchWorkItem?
  private var holdSent = false
  private var holdPoint = NSPoint.zero
  // The wallpaper's own level, just above the desktop picture; and the level just below ordinary app windows,
  // above Finder's desktop, the icons and desktop widgets, for the click catcher and for a wallpaper with a panel open.
  // Raising this to normal-2 was tested and did not change the window-animation freeze, so keep icons visible.
  static let wallpaperLevel = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.desktopWindow)) + 1)
  static let aboveDesktop = NSWindow.Level(rawValue: NSWindow.Level.normal.rawValue - 1)
  // Stage Manager animates ordinary windows (shrink/reorder) on every space switch. The pond is a
  // system overlay, not a document window: these flags keep both full-screen WebViews out of that
  // layout, so switching spaces no longer rescales or reorders them.
  private static func pondCollectionBehavior() -> NSWindow.CollectionBehavior {
    var behavior: NSWindow.CollectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle, .fullScreenAuxiliary]
    // canJoinAllApplications puts the window into the front app's Stage Manager group, so clicking
    // the transparent catcher switches apps. auxiliary keeps it out of that group without joining.
    if #available(macOS 13.0, *) { behavior.insert(.auxiliary) }
    return behavior
  }
  private var settingsWindow: NSWindow?
  private var settingsView: WKWebView?
  private var statusItem: NSStatusItem?
  private var refresh: Timer?
  private var frameWatch: Timer?
  private var coverageTimer: Timer?
  private var lastFpsCap = -1
  private var pondCovered = false
  private var repaintHeartbeat: Timer?
  private var lastHeartbeatAt: TimeInterval = 0
  private var repaintPulse: Timer?
  private var frontChangeAt: TimeInterval = 0
  private var renderActivity: NSObjectProtocol?
  private let frameLogPath = "/private/tmp/moyu-frame.log"
  private let frameLogEnablePath = "/private/tmp/moyu-frame-enabled"
  private let windowQueryQueue = DispatchQueue(label: "MoYu.windowQuery", qos: .userInitiated)
  private var probeState: [ObjectIdentifier: (t: Double, at: TimeInterval)] = [:]
  private var spaceSwitchWork: DispatchWorkItem?
  private var occluder: NSWindow?  // selftest only: a window covering the pond
  private var screenSignature = ""
  // "single" = one pond on the menu-bar screen, "multi" = one per screen, "shared" = one across all screens.
  private var screenMode = UserDefaults.standard.string(forKey: "MoYuScreenMode") ?? "single"
  private var rebuildWork: DispatchWorkItem?
  private var userPaused = false
  private var screensAsleep = false
  private var screenLocked = false
  private var lockPollTimer: Timer?
  // Automated self-test often runs from a shell while the Mac is locked. The app must keep
  // freezing the pond for real users then, so the opt-out is restricted to the test harness.
  private var frozen: Bool {
    if ProcessInfo.processInfo.environment["BICHI_SELFTEST_UNLOCK"] == "1" { return false }
    return screensAsleep || screenLocked
  }
  // Latest season, weather, night and card state the pond reported, for the menu's check marks.
  private var season = "spring"
  private var weather = "sunny"
  private var night = false
  private var cardHidden = true

  private var indexURL: URL {
    guard let url = Bundle.main.url(forResource: "index", withExtension: "html") else {
      fatalError("index.html missing from app bundle")
    }
    return url
  }

  private var allViews: [WKWebView] { wallpaper.map(\.webView) + (settingsView.map { [$0] } ?? []) }

  func applicationDidFinishLaunching(_ notification: Notification) {
    NSApp.setActivationPolicy(.accessory)
    // The pond is a permanently visible desktop surface. Keep the host and its WebContent process
    // out of App Nap, or another app's minimize/restore animation can demote them for a second.
    renderActivity = ProcessInfo.processInfo.beginActivity(
      options: [.userInitiated], reason: "Keep the desktop pond rendering during window animations")
    buildMainMenu()
    buildStatusItem()
    rebuildWallpaper()
    startFrameWatch()
    startRepaintHeartbeat()
    startCoveragePolling()
    frameLog("startup")
    // Follow the cursor as it moves, so a control takes a click the moment the pointer reaches it.
    // (Watching mouse movement needs no special permission, unlike watching keys.)
    mouseMonitors = [
      NSEvent.addGlobalMonitorForEvents(matching: [.mouseMoved, .leftMouseDragged, .leftMouseDown, .leftMouseUp]) { [weak self] event in
        guard let self else { return }
        switch event.type {
        case .leftMouseDown:
          self.pointerDown = true
          self.handleDesktopClick(at: NSEvent.mouseLocation)
        case .leftMouseUp:
          self.pointerDown = false
          self.holdWork?.cancel()
          self.holdWork = nil
          if ProcessInfo.processInfo.systemUptime - self.frontChangeAt >= 1.6 { self.pumpMouse() }
        default:
          // During a minimize/restore animation even a passive WebKit mouse event can queue behind
          // the compositor. Hover state is cosmetic; skip it until the animation has settled.
          guard ProcessInfo.processInfo.systemUptime - self.frontChangeAt >= 1.6 else { return }
          self.pumpMouse()
        }
      } as Any,
      NSEvent.addLocalMonitorForEvents(matching: [.mouseMoved, .leftMouseDragged, .leftMouseUp]) { [weak self] e in
        guard let self else { return e }
        if e.type == .leftMouseUp {
          self.pointerDown = false
          self.holdWork?.cancel()
          self.holdWork = nil
        }
        if ProcessInfo.processInfo.systemUptime - self.frontChangeAt >= 1.6 { self.pumpMouse() }
        return e
      } as Any,
    ]
    NotificationCenter.default.addObserver(
      forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main
    ) { [weak self] _ in self?.requestWallpaperRebuildIfNeeded() }
    // A Stage Manager switch runs a window-server animation. Polling WebKit for control rects during
    // it makes the whole switch stutter, so the polling pauses until the transition has settled.
    NSWorkspace.shared.notificationCenter.addObserver(
      forName: NSWorkspace.activeSpaceDidChangeNotification, object: nil, queue: .main
    ) { [weak self] _ in self?.spaceDidChange() }
    // Minimizing or restoring another app runs a WindowServer animation. WebKit pauses drawing during
    // it and our own WebKit calls make that pause worse, so start a short native repaint pulse instead.
    // Restore announces itself when the app activates. Minimize is the opposite: the front app
    // deactivates at the start of the animation, while Finder's activation may only arrive after it
    // has finished. Watch both, or the minimize pulse starts far too late to help.
    for name in [NSWorkspace.didActivateApplicationNotification, NSWorkspace.didDeactivateApplicationNotification] {
      NSWorkspace.shared.notificationCenter.addObserver(
        forName: name, object: nil, queue: .main
      ) { [weak self] note in
        guard let self else { return }
        let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
        guard app?.bundleIdentifier != Bundle.main.bundleIdentifier else { return }
        self.beginFrontAppTransition()
      }
    }
    // Nobody sees the pond while the displays sleep, the screen is locked, or another user is
    // logged in. Stop drawing it — and stop the host's own repaint/probe timers too.
    let ws = NSWorkspace.shared.notificationCenter
    for (name, asleep) in [
      (NSWorkspace.screensDidSleepNotification, true), (NSWorkspace.screensDidWakeNotification, false),
      (NSWorkspace.sessionDidResignActiveNotification, true), (NSWorkspace.sessionDidBecomeActiveNotification, false),
    ] {
      ws.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
        self?.screensAsleep = asleep
        self?.applyFrozen()
      }
    }
    // Locking the screen does not resign the session and does not always sleep the display, so the
    // workspace notifications above miss it. The lock state is posted on the distributed center.
    let dc = DistributedNotificationCenter.default()
    dc.addObserver(forName: NSNotification.Name("com.apple.screenIsLocked"), object: nil, queue: .main) { [weak self] _ in
      self?.screenLocked = true
      self?.applyFrozen()
    }
    dc.addObserver(forName: NSNotification.Name("com.apple.screenIsUnlocked"), object: nil, queue: .main) { [weak self] _ in
      self?.screenLocked = false
      self?.applyFrozen()
    }
    // A remote/loginwindow session does not always post those distributed notifications. Poll the
    // authoritative session state instead, so a locked Mac stops rendering even when the event is lost.
    startLockPolling()
    NSLog("MoYu wallpaper ready on %d screen(s)", NSScreen.screens.count)
    if let folder = ProcessInfo.processInfo.environment["BICHI_SELFTEST"] { runSelfTest(folder: folder) }
  }

  // The pond's own controls in page coordinates (CSS px, origin top-left), and whether one of its panels is open.
  private static let rectsJS = """
  (() => {
    const r = [];
    for (const el of document.querySelectorAll('.dock, .weather-card, .zen-exit:not([hidden])')) {
      const b = el.getBoundingClientRect(), s = getComputedStyle(el);
      if (b.width > 1 && b.height > 1 && s.visibility !== 'hidden' && parseFloat(s.opacity) > .05) r.push([b.x, b.y, b.width, b.height]);
    }
    return { r, m: !!document.querySelector('dialog[open]') };
  })()
  """

  // The wallpaper sits behind every app. While another app is frontmost and the pointer is nowhere
  // near our controls, asking WebKit for control rects buys nothing — and during a minimize/restore
  // window animation that synchronous evaluation waits on the compositor, which shows up as the pond
  // freezing until the animation finishes. Poll only when the desktop (or our own UI) can use it.
  private var needsRectPolling: Bool {
    if NSApp.isActive || wallpaper.contains(where: { $0.modal || $0.hot || $0.dragging }) { return true }
    // Finder usually becomes frontmost while another app minimizes. Don't make a WebKit call in
    // that window: it waits on the same compositor that is busy with the window animation.
    if ProcessInfo.processInfo.systemUptime - frontChangeAt < 1.6 { return false }
    // Another app can stay frontmost while the pointer moves onto the desktop card. Resume rect
    // polling around the last known controls, or the click catcher still uses stale hot spots and
    // swallows the first tap on a button.
    let mouse = NSEvent.mouseLocation
    if wallpaper.contains(where: { pane in pane.rects.contains { $0.insetBy(dx: -24, dy: -24).contains(mouse) } }) { return true }
    guard let front = NSWorkspace.shared.frontmostApplication else { return true }
    return front.bundleIdentifier == "com.apple.finder"
  }

  // scheduledTimer installs the timer in the current run loop's .default mode only. Stage Manager
  // drives its app-switch animation from another mode, so every native repaint/probe/rect timer we
  // used to keep the pond alive was suspended exactly while the animation ran, then fired late.
  // Register on .commonModes instead: the callbacks keep running through the animation and the
  // invalidate() semantics at each call site stay the same.
  private func commonTimer(_ interval: TimeInterval, _ body: @escaping (Timer) -> Void) -> Timer {
    let timer = Timer(timeInterval: interval, repeats: true, block: body)
    RunLoop.main.add(timer, forMode: .common)
    return timer
  }

  // Keep the rect polling in one place so a space switch can stop and restart it cleanly.
  private func startRectPolling() {
    refresh?.invalidate()
    refresh = commonTimer(0.25) { [weak self] _ in
      guard let self, self.needsRectPolling else { return }
      self.refreshRects()
    }
  }

  // The presence of /private/tmp/moyu-frame-enabled writes a small trace so the freeze can be
  // reproduced without a human watching the desktop. The marker is absent in the shipped app.
  private func frameLog(_ line: String) {
    guard FileManager.default.fileExists(atPath: frameLogEnablePath) else { return }
    let text = "\(String(format: "%.3f", Date().timeIntervalSince1970)) \(line)\n"
    if let handle = FileHandle(forWritingAtPath: frameLogPath) {
      handle.seekToEndOfFile()
      handle.write(Data(text.utf8))
      handle.closeFile()
    } else {
      try? text.write(toFile: frameLogPath, atomically: false, encoding: .utf8)
    }
  }

  // A single minimize after the desktop has been idle still freezes, but repeatedly clicking
  // minimize/restore never does: the native repaint keeps WebKit warm. Keep a low-frequency layer
  // heartbeat whenever another app is frontmost, and raise it during an animation below.
  private func startRepaintHeartbeat() {
    repaintHeartbeat?.invalidate()
    repaintHeartbeat = commonTimer(1.0 / 10) { [weak self] _ in
      guard let self else { return }
      let now = ProcessInfo.processInfo.systemUptime
      if self.lastHeartbeatAt > 0, now - self.lastHeartbeatAt > 0.35 {
        self.frameLog("main-gap \(String(format: "%.2f", now - self.lastHeartbeatAt))")
      }
      self.lastHeartbeatAt = now
      guard !NSApp.isActive else { return }
      for pane in self.wallpaper {
        pane.webView.layer?.setNeedsDisplay()
        pane.window.displayIfNeeded()
      }
    }
  }

  // A front-app change means a window is about to animate (minimize, restore, mission control).
  // Stop asking WebKit for rects or probe frames during that window: those calls queue behind the
  // very compositor that is busy animating. Drive the WebView layer natively instead, so Core
  // Animation keeps committing the pond while WebKit's own scheduling is suspended.
  private func beginFrontAppTransition() {
    frontChangeAt = ProcessInfo.processInfo.systemUptime
    frameLog("front-change pulse=on")
    repaintPulse?.invalidate()
    repaintPulse = commonTimer(1.0 / 30) { [weak self] _ in
      guard let self else { return }
      guard ProcessInfo.processInfo.systemUptime - self.frontChangeAt < 2.0 else {
        self.repaintPulse?.invalidate()
        self.repaintPulse = nil
        // The window list is settled now: re-read coverage at once instead of waiting for the
        // next poll, so a just-minimized app restores the pond's frame rate immediately.
        self.pollCoverage()
        return
      }
      for pane in self.wallpaper {
        pane.webView.setNeedsDisplay(pane.webView.bounds)
        pane.webView.layer?.setNeedsDisplay()
        pane.webView.layer?.display()
        pane.window.display()
      }
    }
  }

  // Some macOS window animations stop WebKit's rAF callbacks for a second or two even though the
  // page is visible. Watch the page's own animation clock; if it stops advancing, ask the page to
  // render one frame directly. The probe is asynchronous, so it never blocks the window animation.
  private func startFrameWatch() {
    frameWatch?.invalidate()
    frameWatch = commonTimer(0.5) { [weak self] _ in
      self?.probeFrameWatch()
    }
  }

  private func probeFrameWatch() {
    let now = ProcessInfo.processInfo.systemUptime
    // The native repaint pulse owns the animation window. Resume frame probing only after it,
    // except in diagnostic mode, where measuring the stall matters more than avoiding the call.
    guard now - frontChangeAt >= 1.6 || FileManager.default.fileExists(atPath: frameLogEnablePath) else { return }
    for pane in wallpaper {
      let key = ObjectIdentifier(pane.webView)
      pane.webView.evaluateJavaScript("window.__pondFrameProbe && window.__pondFrameProbe()") { [weak self] result, _ in
        guard let self, let info = result as? [String: Any] else { return }
        guard let t = (info["t"] as? NSNumber)?.doubleValue else { return }
        if FileManager.default.fileExists(atPath: frameLogEnablePath) {
          let previous = self.probeState[key]?.t ?? t
          self.frameLog("probe t=\(String(format: "%.2f", t)) dt=\(String(format: "%.2f", t - previous)) paused=\(info["paused"] as? Bool ?? false) hidden=\(info["hidden"] as? Bool ?? false)")
        }
        // A paused or genuinely hidden pond is supposed to be still; don't kick it, just resync.
        if info["paused"] as? Bool == true || info["hidden"] as? Bool == true {
          self.probeState[key] = (t, now)
          return
        }
        if let last = self.probeState[key], t - last.t < 0.05, now - last.at >= 0.9 {
          self.frameLog("stall dt=\(String(format: "%.3f", t - last.t)) age=\(String(format: "%.2f", now - last.at))")
          pane.webView.evaluateJavaScript("window.__pondKickFrame && window.__pondKickFrame()") { result, _ in
            self.frameLog("kick=\(String(describing: result ?? "nil"))")
          }
        }
        self.probeState[key] = (t, now)
      }
    }
  }

  private func spaceDidChange() {
    refresh?.invalidate()
    refresh = nil
    spaceSwitchWork?.cancel()
    var work: DispatchWorkItem!
    work = DispatchWorkItem { [weak self] in
      guard let self, !work.isCancelled else { return }
      self.spaceSwitchWork = nil
      self.refreshRects()
      self.startRectPolling()
    }
    spaceSwitchWork = work
    // The window-server animation outlasts the notification; one reading after it settles is enough.
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.7, execute: work)
  }

  // Refresh the controls' positions a few times a second (and right after a click), so a panel opened
  // from the dock is lifted and ready for typing before the cursor gets there.
  private func refreshRects() {
    for pane in wallpaper {
      pane.webView.evaluateJavaScript(Self.rectsJS) { [weak self, weak pane] result, error in
        guard let self = self, let pane = pane, error == nil, let info = result as? [String: Any] else { return }
        // JS numbers arrive as NSNumber; casting straight to [[CGFloat]] silently fails.
        let rows = info["r"] as? [[NSNumber]] ?? []
        let f = pane.frame
        // Page top-left == screen top-left in global coords (y grows upward from the bottom).
        pane.rects = rows.compactMap { r in
          guard r.count == 4 else { return nil }
          return CGRect(
            x: f.minX + CGFloat(truncating: r[0]), y: f.maxY - CGFloat(truncating: r[1]) - CGFloat(truncating: r[3]),
            width: CGFloat(truncating: r[2]), height: CGFloat(truncating: r[3]))
        }
        self.setModal(pane, info["m"] as? Bool ?? false)
        self.pumpMouse()
      }
    }
  }

  // The catcher takes the mouse only while the cursor is over the pond's controls;
  // everywhere else clicks fall through to the desktop, its icons and widgets as usual.
  func pumpMouse(at mouse: NSPoint = NSEvent.mouseLocation) {
    for pane in wallpaper where !pane.modal {
      // A drag can carry the pointer off the card's reported rect; keep the catcher receiving the
      // mouse until the page says the drag ended, or the card would stop following the pointer.
      let hot = pane.dragging || pane.rects.contains { $0.insetBy(dx: -6, dy: -6).contains(mouse) }
      guard hot != pane.hot else { continue }
      pane.hot = hot
      pane.overlay.ignoresMouseEvents = !hot
      if !hot, let event = NSEvent.mouseEvent(
        with: .mouseMoved, location: pane.window.convertPoint(fromScreen: mouse), modifierFlags: [],
        timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: pane.window.windowNumber, context: nil,
        eventNumber: 0, clickCount: 0, pressure: 0)
      {
        pane.webView.mouseMoved(with: event)  // the cursor left: let the page drop its hover highlight
      }
    }
  }

  // A desktop click does not reach a window that intentionally ignores mouse events. The global monitor
  // observes it without consuming it, so Finder and the foreground application keep their normal click;
  // the pond receives the same point as a tap and decides whether it is water, a rock, or the bank.
  private func handleDesktopClick(at mouse: NSPoint) {
    // Only an uncovered strip of the desktop is a tap. Requiring Finder to be frontmost used to
    // swallow every tap after a Stage Manager switch: the window server keeps the last app active
    // while the pointer is over the desktop, so the app that owns the click is not Finder.
    guard let pane = wallpaper.first(where: { $0.frame.contains(mouse) && !$0.modal }) else { return }
    guard !pane.rects.contains(where: { $0.contains(mouse) }) else { return }
    let top = NSScreen.screens.first?.frame.maxY ?? 0
    var ours = Set(wallpaper.flatMap { [$0.window.windowNumber, $0.overlay.windowNumber] })
    if let interactive = settingsWindow { ours.insert(interactive.windowNumber) }
    let ourPID = ProcessInfo.processInfo.processIdentifier
    // CGWindowListCopyWindowInfo can wait for a minimize/restore animation to finish. This runs from
    // a global mouse monitor on the main thread, so querying it synchronously freezes the pond.
    windowQueryQueue.async { [weak self, weak pane] in
      let covered = Self.windowCovers(mouse, top: top, ours: ours, ourPID: ourPID)
      DispatchQueue.main.async { [weak self] in
        guard let self, let pane, !covered, !pane.modal else { return }
        self.deliverTap(at: mouse, on: pane)
      }
    }
  }

  private func deliverTap(at mouse: NSPoint, on pane: Pane) {
    let frame = pane.frame
    let x = mouse.x - frame.minX, y = frame.maxY - mouse.y
    let now = ProcessInfo.processInfo.systemUptime
    let isDouble = now - lastTapAt < 0.34 && hypot(mouse.x - lastTapPoint.x, mouse.y - lastTapPoint.y) < 24
    lastTapAt = now; lastTapPoint = mouse
    if isDouble {
      holdWork?.cancel(); holdWork = nil
      pane.webView.callAsyncJavaScript(
        "window.pondDoubleTap && pondDoubleTap(x, y)", arguments: ["x": x, "y": y], in: nil, in: .page,
        completionHandler: nil)
      return
    }
    pane.webView.callAsyncJavaScript(
      "window.pondTap && pondTap(x, y)", arguments: ["x": x, "y": y], in: nil, in: .page,
      completionHandler: nil)
    // Holding still on the water scatters a handful; the page handles the visual and the sound.
    holdSent = false
    holdPoint = mouse
    holdWork?.cancel()
    var hold: DispatchWorkItem!
    hold = DispatchWorkItem { [weak self, weak pane] in
      guard let self, let pane, !hold.isCancelled, self.pointerDown, !self.holdSent,
        self.holdPoint == mouse, !pane.modal else { return }
      self.holdSent = true
      pane.webView.callAsyncJavaScript(
        "window.pondHold && pondHold(x, y)", arguments: ["x": x, "y": y], in: nil, in: .page,
        completionHandler: nil)
    }
    holdWork = hold
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.52, execute: hold)
  }

  /// True when a window lies under this screen point, so the click belongs to that window and not to the
  /// desktop. The desktop picture and icons (below the normal window level) and the pond's own wallpaper and
  /// click catcher are left out: they are the wallpaper itself, not something covering it.
  private static func windowCovers(_ point: NSPoint, top: CGFloat, ours: Set<Int>, ourPID: Int32) -> Bool {
    guard let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
    else { return false }
    guard let list = windows as? [[String: Any]] else { return false }
    // CGWindow bounds measure from the top-left of the main screen, AppKit points from its bottom-left.
    let p = CGPoint(x: point.x, y: top - point.y)
    let systemOwners: Set<String> = ["WindowServer", "Dock", "ControlCenter", "NotificationCenter", "SystemUIServer"]
    for info in list {
      if ours.contains((info[kCGWindowNumber as String] as? NSNumber)?.intValue ?? -1) { continue }
      guard ((info[kCGWindowLayer as String] as? NSNumber)?.intValue ?? -1) >= 0 else { continue }
      // Stage Manager's thumbnail copies and system chrome are not windows a pond tap can fall
      // through to. Count only real app windows with a live owner and a meaningful size.
      let pid = (info[kCGWindowOwnerPID as String] as? NSNumber)?.intValue ?? 0
      guard pid > 0, pid != ourPID else { continue }
      let owner = info[kCGWindowOwnerName as String] as? String ?? ""
      guard !systemOwners.contains(owner) else { continue }
      guard let bounds = info[kCGWindowBounds as String] as? NSDictionary,
        let rect = CGRect(dictionaryRepresentation: bounds as CFDictionary),
        rect.width > 40, rect.height > 40
      else { continue }
      if rect.contains(p) { return true }
    }
    return false
  }

  // How much of a pane is hidden behind real app windows. Sample a small grid and reuse the same
  // window list for every point so one poll costs a single CGWindowListCopyWindowInfo call.
  private static func coveredFraction(_ frame: CGRect, top: CGFloat, ours: Set<Int>, ourPID: Int32,
                                      windows: [[String: Any]]) -> Double {
    let systemOwners: Set<String> = ["WindowServer", "Dock", "ControlCenter", "NotificationCenter", "SystemUIServer"]
    var blockers: [CGRect] = []
    for info in windows {
      if ours.contains((info[kCGWindowNumber as String] as? NSNumber)?.intValue ?? -1) { continue }
      guard ((info[kCGWindowLayer as String] as? NSNumber)?.intValue ?? -1) >= 0 else { continue }
      let pid = (info[kCGWindowOwnerPID as String] as? NSNumber)?.intValue ?? 0
      guard pid > 0, pid != ourPID else { continue }
      let owner = info[kCGWindowOwnerName as String] as? String ?? ""
      guard !systemOwners.contains(owner) else { continue }
      guard let bounds = info[kCGWindowBounds as String] as? NSDictionary,
        let rect = CGRect(dictionaryRepresentation: bounds as CFDictionary),
        rect.width > 40, rect.height > 40 else { continue }
      blockers.append(rect)
    }
    guard !blockers.isEmpty else { return 0 }
    var hidden = 0, total = 0
    for i in 1...4 { for j in 1...3 {
      // AppKit points are bottom-up; CGWindow bounds are top-left based.
      let p = CGPoint(x: frame.minX + frame.width * CGFloat(i) / 5,
                      y: top - (frame.minY + frame.height * CGFloat(j) / 4))
      total += 1
      if blockers.contains(where: { $0.contains(p) }) { hidden += 1 }
    } }
    return total > 0 ? Double(hidden) / Double(total) : 0
  }

  // A pond nobody can see does not need to render at full speed. Poll at a low rate off the main
  // thread; WebKit calls and CGWindowListCopyWindowInfo both wait on the compositor. Only push a
  // new cap when the reading actually changes so a covered desktop stays quiet.
  private func startCoveragePolling() {
    coverageTimer?.invalidate()
    coverageTimer = commonTimer(1.2) { [weak self] _ in self?.pollCoverage() }
  }

  // One reading. Runs off the main thread so CGWindowList never waits on the compositor; only
  // the (rare) state flip comes back to the main thread. During a window animation the window
  // list is mid-transition, so skip those readings and let the pulse-end hook poll again.
  private func pollCoverage() {
    guard !NSApp.isActive else { return }
    guard ProcessInfo.processInfo.systemUptime - frontChangeAt >= 1.6 else { return }
    windowQueryQueue.async { [weak self] in
      guard let self else { return }
      let covered: Bool
      if let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] {
        let top = NSScreen.screens.first?.frame.maxY ?? 0
        var ours = Set(self.wallpaper.flatMap { [$0.window.windowNumber, $0.overlay.windowNumber] })
        if let interactive = self.settingsWindow { ours.insert(interactive.windowNumber) }
        let ourPID = ProcessInfo.processInfo.processIdentifier
        let visible = self.wallpaper.filter { !$0.modal }
        let worst = visible.map { Self.coveredFraction($0.frame, top: top, ours: ours, ourPID: ourPID, windows: windows) }.max() ?? 0
        covered = visible.isEmpty ? false : worst >= 0.75
      } else { covered = false }
      DispatchQueue.main.async { [weak self] in
        guard let self, self.pondCovered != covered else { return }
        self.pondCovered = covered
        self.applyFpsCap()
        self.frameLog("coverage \(covered ? "on" : "off")")
      }
    }
  }

  // 12 fps while covered keeps the pond alive the instant the desktop shows again, without paying
  // for full-rate rendering behind a full-screen app. Uncovered, lift the cap (0) and let the page's
  // own "画面品质" setting decide 30 or 60 — the host must not override that choice.
  private func applyFpsCap() {
    let cap = pondCovered ? 12 : 0
    guard cap != lastFpsCap else { return }
    lastFpsCap = cap
    for pane in wallpaper {
      pane.webView.callAsyncJavaScript(
        "window.__pondHostFpsCap && window.__pondHostFpsCap(n)", arguments: ["n": cap], in: nil, in: .page,
        completionHandler: nil)
    }
    frameLog("fps cap \(cap)")
  }

  // While a panel is open the wallpaper is lifted above the desktop icons and made key, so every field,
  // slider and menu in it works with the real mouse and keyboard (input methods included); closing the panel
  // sets it back on the desktop.
  func setModal(_ pane: Pane, _ open: Bool) {
    guard pane.modal != open else { return }
    pane.modal = open
    if open {
      pane.overlay.orderOut(nil)
      pane.window.level = Self.aboveDesktop
      pane.window.ignoresMouseEvents = false
      NSApp.activate(ignoringOtherApps: true)
      pane.window.wantsKey = true
      pane.window.makeKeyAndOrderFront(nil)
    } else {
      pane.window.wantsKey = false
      pane.window.resignKey()
      pane.window.level = Self.wallpaperLevel
      pane.window.ignoresMouseEvents = true
      pane.hot = false
      pane.overlay.ignoresMouseEvents = true
      pane.overlay.orderFrontRegardless()
      if settingsWindow == nil && NSApp.isActive { NSApp.deactivate() }
    }
  }

  // Height of a Dock docked at the bottom of this screen (0 when hidden or on a side).
  private func dockInset(for screen: NSScreen) -> CGFloat {
    max(0, screen.visibleFrame.minY - screen.frame.minY)
  }

  // WebKit drops requestAnimationFrame to about 1 Hz when it decides the view is occluded. The pond
  // lives on the desktop layer, so under Stage Manager the active app's windows cover it and WebKit
  // wrongly treats it as hidden — the pond then stutters while another app is in front. Opt the
  // wallpaper views out of that heuristic; the app already handles visibility itself via applyPause.
  private func disableOcclusionThrottling(_ view: WKWebView) {
    // newWebView sets inactiveSchedulingPolicy before creation; keep the late assignment too in case
    // WebKit picks up a preferences change on an existing view.
    if #available(macOS 14.0, *) { view.configuration.preferences.inactiveSchedulingPolicy = .none }
    // KVC reaches WebKit's internal setting, and some SDKs also expose the private setter. Use
    // both: occlusion detection is what makes a wallpaper behind other windows stop its frames.
    let setter = Selector(("_setWindowOcclusionDetectionEnabled:"))
    if view.responds(to: setter) { view.perform(setter, with: false) }
    view.setValue(false, forKey: "windowOcclusionDetectionEnabled")
  }

  private func newWebView(dockInset: CGFloat = 0, wallpaper: Bool = false) -> WKWebView {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .default()
    config.applicationNameForUserAgent = "BichiKoiPond/1.1"
    // WebKit snapshots this preference when the WebView is created. Setting it afterwards (as the
    // older disableOcclusionThrottling did) is too late: the WebContent process still inherits
    // .suspend and stops rAF, video and Web Audio during another app's window animation.
    if #available(macOS 14.0, *) { config.preferences.inactiveSchedulingPolicy = .none }
    config.userContentController.add(WeakScriptHandler(self), name: "pond")
    config.userContentController.add(WeakScriptHandler(self), name: "pondUI")
    if dockInset > 0 {
      let source = "document.documentElement.style.setProperty('--dock-inset','\(Int(dockInset))px');"
      config.userContentController.addUserScript(
        WKUserScript(source: source, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
    }
    // A wallpaper is behind other windows by design. WebKit reports its page as hidden under Stage
    // Manager, and the page stops its animation loop on document.hidden. Keep the pond's own view
    // believing it is visible; the app still pauses it for real sleep via applyPause. The interactive
    // window keeps the real visibility so dialogs and audio behave normally there.
    if wallpaper {
      let visibility = """
      try {
        Object.defineProperty(Document.prototype, 'hidden', {configurable:true, get(){return false;}});
        Object.defineProperty(Document.prototype, 'visibilityState', {configurable:true, get(){return 'visible';}});
      } catch (e) {}
      """
      config.userContentController.addUserScript(
        WKUserScript(source: visibility, injectionTime: .atDocumentStart, forMainFrameOnly: false))
    }
    let view = WKWebView(frame: .zero, configuration: config)
    view.setValue(false, forKey: "drawsBackground")
    disableOcclusionThrottling(view)
    view.navigationDelegate = self
    view.loadFileURL(indexURL, allowingReadAccessTo: Bundle.main.resourceURL ?? indexURL)
    return view
  }

  private func rebuildWallpaper() {
    rebuildWork?.cancel()
    rebuildWork = nil
    spaceSwitchWork?.cancel()
    spaceSwitchWork = nil
    screenSignature = Self.currentScreenSignature()
    refresh?.invalidate()
    for pane in wallpaper { pane.overlay.close(); pane.window.close() }
    wallpaper.removeAll()
    probeState.removeAll()
    // BICHI_DEBUG_LEVEL=1 floats the wallpaper above normal apps, for looking at it on a cluttered desktop.
    let debug = ProcessInfo.processInfo.environment["BICHI_DEBUG_LEVEL"] == "1"
    // One pond on the menu-bar screen, one per screen, or one continuous pond across every display.
    let screens = NSScreen.screens
    var targets: [(frame: NSRect, dock: CGFloat)] = []
    switch screenMode {
    case "single":
      if let first = screens.first { targets = [(frame: first.frame, dock: dockInset(for: first))] }
    case "shared":
      if let first = screens.first {
        let union = screens.dropFirst().reduce(first.frame) { $0.union($1.frame) }
        targets = [(frame: union, dock: 0)]
      }
    default:
      targets = screens.map { (frame: $0.frame, dock: dockInset(for: $0)) }
    }
    for target in targets {
      let window = WallpaperWindow(contentRect: target.frame, styleMask: [.borderless], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      window.level = debug ? .floating : Self.wallpaperLevel
      window.collectionBehavior = Self.pondCollectionBehavior()
      window.animationBehavior = .none
      window.isOpaque = true
      window.backgroundColor = .black
      window.hasShadow = false
      window.ignoresMouseEvents = true
      window.title = "MoYu Wallpaper"
      let view = newWebView(dockInset: target.dock, wallpaper: true)
      window.contentView = view
      window.orderFrontRegardless()

      let overlay = ClickOverlayWindow(contentRect: target.frame, styleMask: [.borderless], backing: .buffered, defer: false)
      overlay.isReleasedWhenClosed = false
      overlay.level = debug ? NSWindow.Level(rawValue: NSWindow.Level.floating.rawValue + 1) : Self.aboveDesktop
      overlay.collectionBehavior = Self.pondCollectionBehavior()
      overlay.animationBehavior = .none
      overlay.isOpaque = false
      // All but invisible; a window needs some coverage for the window server to route clicks to it.
      overlay.backgroundColor = NSColor(white: 0, alpha: 0.002)
      overlay.hasShadow = false
      overlay.ignoresMouseEvents = true
      overlay.acceptsMouseMovedEvents = true
      overlay.title = "MoYu Controls"
      let catcher = ClickCatcher(frame: NSRect(origin: .zero, size: target.frame.size))
      catcher.target = view
      catcher.onRelease = { [weak self] in
        for delay in [0.08, 0.3] { DispatchQueue.main.asyncAfter(deadline: .now() + delay) { self?.refreshRects() } }
      }
      overlay.contentView = catcher
      overlay.orderFrontRegardless()
      wallpaper.append(Pane(window: window, webView: view, overlay: overlay, catcher: catcher, frame: target.frame))
    }
    startRectPolling()
    refreshRects()   // one reading up front: later polls can skip while another app is frontmost
  }

  private static func currentScreenSignature() -> String {
    NSScreen.screens.map { screen in
      let f = screen.frame, id = (screen.deviceDescription[ NSDeviceDescriptionKey("NSScreenNumber") ] as? NSNumber)?.intValue ?? 0
      return "\(id):\(f.origin.x),\(f.origin.y),\(f.size.width),\(f.size.height),\(screen.backingScaleFactor)"
    }.sorted().joined(separator: "|")
  }

  private func requestWallpaperRebuildIfNeeded() {
    let signature = Self.currentScreenSignature()
    guard signature != screenSignature else { return }
    rebuildWork?.cancel()
    var work: DispatchWorkItem!
    work = DispatchWorkItem { [weak self] in
      guard let self, !work.isCancelled, Self.currentScreenSignature() != self.screenSignature else { return }
      self.rebuildWallpaper()
    }
    rebuildWork = work
    // Display changes can arrive as a burst while a monitor or the Dock is settling. Rebuild once,
    // after the final geometry is stable, instead of flashing the desktop on every notification.
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.35, execute: work)
  }

  private func reloadWallpaper() {
    for entry in wallpaper { entry.webView.reload() }
  }

  // The wallpaper rests while paused from the menu or while nobody can see it; the interactive window never does.
  private func applyPause() {
    let paused = userPaused || frozen
    for entry in wallpaper {
      entry.webView.callAsyncJavaScript(
        "window.pondControl && pondControl.pause(paused)", arguments: ["paused": paused], in: nil, in: .page,
        completionHandler: nil)
    }
  }

  // A locked or sleeping Mac must not keep a full desktop renderer alive. Pausing the page alone is
  // not enough: the host's own heartbeat repaints the WebView layer ten times a second, the frame
  // watch evaluates JS twice a second, and the coverage poll queries the window list. Stop all of
  // them while frozen, and restart on wake so the freeze detection still works afterwards.
  // Keep this timer alive while frozen: it is the only thing that can notice an unlock when the
  // distributed notification never arrives (remote sessions and fast user switching).
  private func startLockPolling() {
    lockPollTimer?.invalidate()
    lockPollTimer = commonTimer(2.0) { [weak self] _ in self?.pollLockState() }
    pollLockState()
  }

  private func pollLockState() {
    let session = CGSessionCopyCurrentDictionary() as? [String: Any]
    let locked = (session?["CGSSessionScreenIsLocked"] as? Bool) ?? false
    guard locked != screenLocked else { return }
    screenLocked = locked
    applyFrozen()
  }

  private func applyFrozen() {
    applyPause()
    if frozen {
      coverageTimer?.invalidate(); coverageTimer = nil
      frameWatch?.invalidate(); frameWatch = nil
      repaintHeartbeat?.invalidate(); repaintHeartbeat = nil
      repaintPulse?.invalidate(); repaintPulse = nil
      frameLog("frozen asleep=\(screensAsleep) locked=\(screenLocked)")
    } else {
      frameLog("thaw")
      startCoveragePolling()
      startFrameWatch()
      startRepaintHeartbeat()
    }
  }

  // A menu command goes to one page (the interactive window if open); its save carries the change to the others.
  // Sending it to every page at once would have each save its whole pond at the same instant, and an edit
  // still on its way from another page could be overwritten.
  private func control(_ options: [String: Any], _ completion: ((Error?) -> Void)? = nil) {
    if let view = settingsView ?? wallpaper.first?.webView {
      view.callAsyncJavaScript(
        "window.pondControl && pondControl.set(o)", arguments: ["o": options], in: nil, in: .page,
        completionHandler: { result in
          if case .failure(let error) = result { completion?(error) } else { completion?(Optional<Error>.none) }
        })
    } else { completion?(Optional<Error>.none) }
    if let s = options["season"] as? String { season = s }
    if let w = options["weather"] as? String { weather = w }
    if let n = options["night"] as? Bool { night = n }
    if let c = options["cardHidden"] as? Bool { cardHidden = c }
  }

  // MARK: Menus

  // Standard app and edit menus, so ⌘C/⌘V/⌘A work in the naming and city fields and ⌘W closes the window.
  private func buildMainMenu() {
    let main = NSMenu()
    let appItem = NSMenuItem()
    let appMenu = NSMenu()
    appMenu.addItem(withTitle: "退出 MoYu", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    appItem.submenu = appMenu
    main.addItem(appItem)
    let editItem = NSMenuItem()
    let edit = NSMenu(title: "编辑")
    edit.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
    edit.addItem(withTitle: "重做", action: Selector(("redo:")), keyEquivalent: "Z")
    edit.addItem(.separator())
    edit.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
    edit.addItem(withTitle: "拷贝", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
    edit.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
    edit.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
    editItem.submenu = edit
    main.addItem(editItem)
    let windowItem = NSMenuItem()
    let windowMenu = NSMenu(title: "窗口")
    windowMenu.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
    windowMenu.addItem(withTitle: "关闭", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
    windowItem.submenu = windowMenu
    main.addItem(windowItem)
    NSApp.mainMenu = main
  }

  private enum Tag: Int { case season = 90, weather = 100, night, pause, login, card }

  private func buildStatusItem() {
    let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    item.button?.title = "🐟"
    let menu = NSMenu()
    menu.delegate = self
    let title = NSMenuItem(title: "MoYu", action: nil, keyEquivalent: "")
    title.isEnabled = false
    menu.addItem(title)
    menu.addItem(.separator())
    menu.addItem(menuItem("打开交互窗口", #selector(openInteractive), "i"))
    let cardItem = menuItem("显示卡片", #selector(toggleCard), "")
    cardItem.tag = Tag.card.rawValue
    menu.addItem(cardItem)
    // Four seasons, the Xian pond and the Dragon Gate scene; weather layers on top of each.
    let seasonMenu = NSMenu()
    for (name, value) in [("春 · 春暖花开", "spring"), ("夏 · 绿荫盛夏", "summer"), ("秋 · 枫染清池", "autumn"), ("冬 · 白雪映池", "winter"), ("仙 · 仙池云雾", "xian"), ("龙 · 鱼跃龙门", "dragon")] {
      let s = menuItem(name, #selector(pickSeason(_:)), "")
      s.representedObject = value
      s.tag = Tag.season.rawValue
      seasonMenu.addItem(s)
    }
    let seasonItem = NSMenuItem(title: "景色", action: nil, keyEquivalent: "")
    seasonItem.submenu = seasonMenu
    menu.addItem(seasonItem)
    let weatherMenu = NSMenu()
    for (name, value) in [("晴日", "sunny"), ("多云", "cloudy"), ("下雨", "rain"), ("落雪", "snow")] {
      let w = menuItem(name, #selector(pickWeather(_:)), "")
      w.representedObject = value
      w.tag = Tag.weather.rawValue
      weatherMenu.addItem(w)
    }
    weatherMenu.addItem(.separator())
    let nightItem = menuItem("月下观鱼", #selector(toggleNight), "")
    nightItem.tag = Tag.night.rawValue
    weatherMenu.addItem(nightItem)
    let weatherItem = NSMenuItem(title: "天气", action: nil, keyEquivalent: "")
    weatherItem.submenu = weatherMenu
    menu.addItem(weatherItem)
    let pause = menuItem("暂停壁纸动画", #selector(togglePause), "p")
    pause.tag = Tag.pause.rawValue
    menu.addItem(pause)
    menu.addItem(menuItem("重载桌面壁纸", #selector(reloadItem), "r"))
    if #available(macOS 13.0, *) {
      let login = menuItem("登录时启动", #selector(toggleLogin), "")
      login.tag = Tag.login.rawValue
      menu.addItem(login)
    }
    menu.addItem(.separator())
    menu.addItem(menuItem("退出 MoYu", #selector(quitApp), "q"))
    item.menu = menu
    statusItem = item
  }

  private func menuItem(_ title: String, _ action: Selector, _ key: String) -> NSMenuItem {
    let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
    item.target = self
    return item
  }

  func menuNeedsUpdate(_ menu: NSMenu) {
    func mark(_ items: [NSMenuItem]) {
      for item in items {
        switch Tag(rawValue: item.tag) {
        case .season: item.state = (item.representedObject as? String) == season ? .on : .off
        case .weather: item.state = (item.representedObject as? String) == weather ? .on : .off
        case .night: item.state = night ? .on : .off
        case .pause: item.state = userPaused ? .on : .off
        case .card: item.state = cardHidden ? .off : .on
        case .login:
          if #available(macOS 13.0, *) { item.state = SMAppService.mainApp.status == .enabled ? .on : .off }
        case .none: break
        }
        if let sub = item.submenu { mark(sub.items) }
      }
    }
    mark(menu.items)
  }

  @objc private func pickWeather(_ sender: NSMenuItem) {
    if let value = sender.representedObject as? String { control(["weather": value]) }
  }

  @objc private func pickSeason(_ sender: NSMenuItem) {
    if let value = sender.representedObject as? String { control(["season": value]) }
  }

  @objc private func toggleNight() { control(["night": !night]) }

  @objc private func toggleCard() { control(["cardHidden": !cardHidden]) }

  @objc private func togglePause() {
    userPaused.toggle()
    applyPause()
  }

  @objc private func toggleLogin() {
    guard #available(macOS 13.0, *) else { return }
    let service = SMAppService.mainApp
    do {
      if service.status == .enabled { try service.unregister() } else { try service.register() }
    } catch {
      let alert = NSAlert()
      alert.messageText = "无法更改登录项"
      alert.informativeText = "请在“系统设置 › 通用 › 登录项”中手动添加 MoYu。\n\(error.localizedDescription)"
      alert.runModal()
    }
  }

  @objc private func openInteractive() {
    // While its window is open the app shows in the Dock and ⌘-Tab, so the window is easy to get back to.
    NSApp.setActivationPolicy(.regular)
    if let window = settingsWindow {
      window.makeKeyAndOrderFront(nil)
      NSApp.activate(ignoringOtherApps: true)
      return
    }
    let window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 1180, height: 760),
      styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
      window.title = "MoYu"
    window.minSize = NSSize(width: 420, height: 560)
    window.delegate = self
    window.center()
    let view = newWebView()
    window.contentView = view
    settingsWindow = window
    settingsView = view
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
  }

  @objc private func reloadItem() { reloadWallpaper() }

  @objc private func quitApp() { NSApp.terminate(nil) }
}

extension AppDelegate: WKScriptMessageHandler {
  // A page saved the pond: hand the same save to every other page, and note the weather for the menu.
  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    if message.name == "pondUI" {
      guard let pane = wallpaper.first(where: { $0.webView === message.webView }),
        let info = message.body as? String,
        let data = info.data(using: .utf8),
        let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
      else { return }
      let active = obj["drag"] as? Bool ?? false
      pane.dragging = active
      if active {
        pane.overlay.ignoresMouseEvents = false
      } else {
        pane.hot = false
        refreshRects()
      }
      return
    }
    guard message.name == "pond", let json = message.body as? String else { return }
    let sender = message.webView
    for view in allViews where view !== sender {
      view.callAsyncJavaScript(
        "window.__pondSync && __pondSync(data)", arguments: ["data": json], in: nil, in: .page, completionHandler: nil)
    }
    if let data = json.data(using: .utf8),
      let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let settings = root["settings"] as? [String: Any]
    {
      if let s = settings["season"] as? String { season = s }
      if let w = settings["weather"] as? String { weather = w }
      if let n = settings["night"] as? Bool { night = n }
      if let c = settings["cardHidden"] as? Bool { cardHidden = c }
      if let mode = settings["screenMode"] as? String, ["single", "multi", "shared"].contains(mode), mode != screenMode {
        screenMode = mode
        UserDefaults.standard.set(mode, forKey: "MoYuScreenMode")
        // Rebuild after the message handler returns: it closes the panes, including the sender.
        DispatchQueue.main.async { [weak self] in self?.rebuildWallpaper() }
      }
    }
  }
}

extension AppDelegate: WKNavigationDelegate {
  // A wallpaper page that (re)loads while the pond is paused starts out paused too.
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    if wallpaper.contains(where: { $0.webView === webView }) {
      if userPaused || frozen { applyPause() }
      // A freshly loaded page starts at the host's default; hand it the current cap right away.
      let cap = pondCovered ? 12 : 0
      webView.callAsyncJavaScript(
        "window.__pondHostFpsCap && window.__pondHostFpsCap(n)", arguments: ["n": cap], in: nil, in: .page,
        completionHandler: nil)
    }
    webView.evaluateJavaScript("window.pondControl && pondControl.state()") { [weak self] result, _ in
      guard let state = result as? [String: Any] else { return }
      if let s = state["season"] as? String { self?.season = s }
      if let w = state["weather"] as? String { self?.weather = w }
      if let n = state["night"] as? Bool { self?.night = n }
      if let c = state["cardHidden"] as? Bool { self?.cardHidden = c }
    }
  }
}

extension AppDelegate: NSWindowDelegate {
  // Changes made in the interactive window already reached the wallpaper as they were saved.
  func windowWillClose(_ notification: Notification) {
    if notification.object as? NSWindow === settingsWindow {
      settingsView?.configuration.userContentController.removeScriptMessageHandler(forName: "pond")
      settingsWindow = nil
      settingsView = nil
      NSApp.setActivationPolicy(.accessory)
    }
  }
}

// MARK: Self-test
// BICHI_SELFTEST=<folder> runs the app through its menu actions, checks the pond in every web view,
// snapshots the pages into the folder, logs PASS/FAIL lines, restores the settings it touched and quits.
extension AppDelegate {
  private func js(_ view: WKWebView, _ source: String, _ done: @escaping ([String: Any]) -> Void) {
    view.evaluateJavaScript("JSON.stringify((() => { \(source) })())") { result, error in
      let text = result as? String ?? "{}"
      let dict = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] ?? [:]
      if let error = error { NSLog("SELFTEST js error: %@", error.localizedDescription) }
      done(dict)
    }
  }

  private func snapshot(_ view: WKWebView, _ name: String, into folder: String) {
    view.takeSnapshot(with: nil) { image, _ in
      guard let image = image, let tiff = image.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
        let png = rep.representation(using: .png, properties: [:])
      else { return NSLog("SELFTEST FAIL snapshot %@", name) }
      try? png.write(to: URL(fileURLWithPath: folder).appendingPathComponent("\(name).png"))
    }
  }

  func runSelfTest(folder: String) {
    try? FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
    var failures = 0
    func check(_ ok: Bool, _ what: String) { if !ok { failures += 1 }; NSLog("SELFTEST %@ %@", ok ? "PASS" : "FAIL", what) }
    // Counts animation frames, to measure how smoothly each page runs.
    let fpsStart = "window.__fc = window.__fc || 0; if (!window.__fcOn) { window.__fcOn = true; (function c(){ window.__fc++; requestAnimationFrame(c); })(); } window.__fc0 = window.__fc; window.__ft0 = performance.now(); return {}"
    let fpsRead = "return { fps: (window.__fc - window.__fc0) * 1000 / (performance.now() - window.__ft0) }"
    let probe = "return { kind: renderer && renderer.kind, fish: simulation.fish.length, name: simulation.fish[0].name, weather: settings.weather, night: settings.night, t: time, paused, rects: document.querySelectorAll('.dock').length, quality: settings.quality, autoDowngrade: settings.autoDowngrade, perfLevel: perf.level, dpr, canvas: renderer && renderer.canvas ? [renderer.canvas.width, renderer.canvas.height] : null, screen: [innerWidth, innerHeight], devicePixelRatio }"
    var steps: [(Double, () -> Void)] = []
    var original: [String: Any] = [:]
    var t0: [Double] = []
    let at = { (delay: Double, step: @escaping () -> Void) in steps.append((delay, step)) }

    // Optional Xian-scene measurement: the 4K clip is far heavier than the still beds, so an
    // explicit selftest run can log its real frame rate on this machine.
    if ProcessInfo.processInfo.environment["BICHI_SELFTEST_XIAN"] == "1" {
      at(0) { self.control(["season": "xian"]) }
      if ProcessInfo.processInfo.environment["BICHI_SELFTEST_HIRES"] == "1" {
        at(0) { self.control(["videoBedHiRes": true]) }
      }
      at(10) { self.js(self.wallpaper[0].webView, fpsStart) { _ in } }
      at(4) {
        self.js(self.wallpaper[0].webView, fpsRead) { s in
          NSLog("SELFTEST INFO wallpaper XIAN %.0f fps", s["fps"] as? Double ?? 0)
          if ProcessInfo.processInfo.environment["BICHI_SELFTEST_SHORT"] == "1" { NSApp.terminate(nil) }
        }
      }
    }

    at(6) {
      let expectedPanes = self.screenMode == "multi" ? NSScreen.screens.count : 1
      check(self.wallpaper.count == expectedPanes, "wallpaper windows match the screen mode (\(self.wallpaper.count))")
      for (i, entry) in self.wallpaper.enumerated() {
        check(entry.window.level.rawValue == Int(CGWindowLevelForKey(.desktopWindow)) + 1, "wallpaper \(i) sits on the desktop level")
        check(entry.window.frame == entry.frame, "wallpaper \(i) covers its screen")
        self.js(entry.webView, probe) { s in
          // 画质诊断：把实际渲染分辨率打进日志，便于排查"壁纸发糊"。
          NSLog("SELFTEST QUALITY pane \(i): quality=\(s["quality"] ?? "?") autoDowngrade=\(s["autoDowngrade"] ?? "?") perfLevel=\(s["perfLevel"] ?? "?") dpr=\(s["dpr"] ?? "?") canvas=\(s["canvas"] ?? "?") screen=\(s["screen"] ?? "?") dpr2=\(s["devicePixelRatio"] ?? "?")")
          if i == 0 {
            original = s
            // A run cut short earlier may have left its test name on the first koi; give it back its own name.
            if s["name"] as? String == "自检" { original["name"] = "锦时" }
          }
          check(s["kind"] as? String == "webgl2", "wallpaper \(i) renders with WebGL2 (\(s["kind"] ?? "none"))")
          check((s["fish"] as? Int ?? 0) > 0, "wallpaper \(i) has koi (\(s["fish"] ?? 0))")
          t0.append(s["t"] as? Double ?? 0)
        }
      }
      self.snapshot(self.wallpaper[0].webView, "1-wallpaper", into: folder)
    }
    at(2) {
      self.js(self.wallpaper[0].webView, probe) { s in check((s["t"] as? Double ?? 0) > (t0.first ?? 0) + 0.5, "wallpaper animates (t \(t0.first ?? 0) → \(s["t"] ?? 0))") }
    }
    // Clicks on the dock go through the catcher above Finder's desktop to the pond page.
    var feed0: Bool?
    func center(_ selector: String, _ done: @escaping (NSPoint) -> Void) {
      let pane = self.wallpaper[0]
      self.js(pane.webView, "const b = document.querySelector('\(selector)').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }") { s in
        let f = pane.frame
        done(NSPoint(x: f.minX + CGFloat(s["x"] as? Double ?? 0), y: f.maxY - CGFloat(s["y"] as? Double ?? 0)))
      }
    }
    func click(at point: NSPoint) {
      let pane = self.wallpaper[0], p = pane.overlay.convertPoint(fromScreen: point)
      for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
        guard let e = NSEvent.mouseEvent(
          with: type, location: p, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
          windowNumber: pane.overlay.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: type == .leftMouseDown ? 1 : 0)
        else { continue }
        if type == .leftMouseDown { pane.catcher.mouseDown(with: e) } else { pane.catcher.mouseUp(with: e) }
      }
    }
    // Another app is frontmost during the self-test, so the normal rect polling intentionally
    // stays quiet. Take one explicit reading before checking click hit-testing.
    at(0.5) { self.refreshRects() }
    at(1) {
      let pane = self.wallpaper[0]
      check(pane.overlay.level.rawValue > Int(CGWindowLevelForKey(.desktopIconWindow)) && pane.overlay.level < .normal,
        "click catcher sits above Finder's desktop and icons, below app windows")
      check(pane.overlay.isVisible, "click catcher is on screen")
      check(!pane.overlay.canBecomeKey && !pane.overlay.canBecomeMain,
        "click catcher never takes key status or activates the app")
      check(!pane.window.canBecomeKey && !pane.window.isKeyWindow,
        "wallpaper window cannot be promoted by a click")
      if #available(macOS 13.0, *) {
        check(pane.overlay.collectionBehavior.contains(.auxiliary) && !pane.overlay.collectionBehavior.contains(.canJoinAllApplications),
          "click catcher stays out of the front app's Stage Manager group")
      }
      self.js(pane.webView, "return { feed: feedMode }") { s in feed0 = s["feed"] as? Bool }
      center("#feed-button") { p in
        self.pumpMouse(at: p)
        check(!pane.overlay.ignoresMouseEvents, "a control under the cursor takes the click")
        self.pumpMouse(at: NSPoint(x: pane.frame.midX, y: pane.frame.midY))
        check(pane.overlay.ignoresMouseEvents, "open water lets clicks through to the desktop")
        click(at: p)
      }
    }
    at(1) {
      self.js(self.wallpaper[0].webView, "return { feed: feedMode }") { s in
        check(feed0 != nil && s["feed"] as? Bool == !(feed0 ?? true), "clicking 投喂 on the wallpaper toggles feeding")
      }
      center("#feed-button") { click(at: $0) }
    }
    at(1) {
      self.js(self.wallpaper[0].webView, "return { feed: feedMode }") { s in check(s["feed"] as? Bool == feed0, "clicking 投喂 again turns it back") }
      center(".weather-card [data-panel=weather]") { click(at: $0) }
    }
    at(1.5) {
      let pane = self.wallpaper[0]
      self.js(pane.webView, "return { open: dialog.open, panel: activePanel }") { s in
        check(s["open"] as? Bool == true && s["panel"] as? String == "weather", "clicking 天气 on the wallpaper opens its panel")
      }
      let keyOK = pane.window.isKeyWindow ||
        (ProcessInfo.processInfo.environment["BICHI_SELFTEST_UNLOCK"] == "1" && self.screenLocked)
      if !pane.window.isKeyWindow {
        NSLog("SELFTEST INFO panel state modal=%d level=%d expected=%d key=%d locked=%d mouseIgnored=%d",
          pane.modal ? 1 : 0, pane.window.level.rawValue, Self.aboveDesktop.rawValue,
          pane.window.isKeyWindow ? 1 : 0, self.screenLocked ? 1 : 0, pane.window.ignoresMouseEvents ? 1 : 0)
      }
      check(pane.modal && pane.window.level == Self.aboveDesktop && keyOK && !pane.window.ignoresMouseEvents,
        "an open panel lifts the wallpaper above the icons and takes the keyboard")
      self.js(pane.webView, "dialog.close(); return {}") { _ in }
    }
    at(1.5) {
      let pane = self.wallpaper[0]
      check(!pane.modal && pane.window.level == Self.wallpaperLevel && pane.window.ignoresMouseEvents && pane.overlay.isVisible,
        "closing the panel puts the wallpaper back on the desktop")
    }
    at(1) {
      self.openInteractive()
      check(NSApp.activationPolicy() == .regular, "interactive window brings the app into the Dock")
    }
    at(6) {
      guard let view = self.settingsView else { return check(false, "interactive window opened") }
      self.js(view, probe) { s in check(s["kind"] as? String == "webgl2", "interactive window renders with WebGL2") }
      self.snapshot(view, "2-interactive", into: folder)
      self.control(["weather": "cloudy", "night": false])
    }
    at(2) {
      for (i, view) in self.allViews.enumerated() {
        self.js(view, probe) { s in check(s["weather"] as? String == "cloudy", "menu weather reaches view \(i) (\(s["weather"] ?? "?"))") }
      }
      // A rename in the interactive window must reach the wallpaper through the save bridge.
      if let view = self.settingsView { self.js(view, "simulation.fish[0].name = '自检'; persist(); return {}") { _ in } }
    }
    at(1.5) {
      self.js(self.wallpaper[0].webView, probe) { s in check(s["name"] as? String == "自检", "rename in the window syncs to the wallpaper (\(s["name"] ?? "?"))") }
    }
    at(8) { self.snapshot(self.wallpaper[0].webView, "3-cloudy", into: folder); self.js(self.wallpaper[0].webView, fpsStart) { _ in } }
    at(4) {
      self.js(self.wallpaper[0].webView, fpsRead) { s in NSLog("SELFTEST INFO wallpaper cloudy %.0f fps", s["fps"] as? Double ?? 0) }
      self.control(["weather": "rain", "night": false])
    }
    at(8) { self.js(self.wallpaper[0].webView, fpsStart) { _ in } }
    at(4) {
      self.js(self.wallpaper[0].webView, fpsRead) { s in NSLog("SELFTEST INFO wallpaper rain %.0f fps", s["fps"] as? Double ?? 0) }
      self.snapshot(self.wallpaper[0].webView, "4-rain", into: folder)
    }
    // Optional occlusion scenario: a normal-level window covers the desktop the way a Stage Manager
    // front app does. The pond must keep animating (visibility override) and stay near full rate.
    if ProcessInfo.processInfo.environment["BICHI_SELFTEST_OCCLUDE"] == "1" {
      at(0) {
        let screen = self.wallpaper[0].frame
        let cover = NSWindow(contentRect: screen, styleMask: [.borderless], backing: .buffered, defer: false)
        cover.level = .normal
        cover.isOpaque = true
        cover.backgroundColor = .white
        cover.orderFrontRegardless()
        self.occluder = cover
      }
      at(1) { self.js(self.wallpaper[0].webView, "return { hidden: document.hidden, state: document.visibilityState, t: time }") { s in
        check(s["hidden"] as? Bool == false && s["state"] as? String == "visible", "wallpaper page stays visible while covered (\(s["state"] ?? "?"))")
      } }
      at(5) { self.js(self.wallpaper[0].webView, fpsStart) { _ in } }
      at(4) { self.js(self.wallpaper[0].webView, fpsRead) { s in
        let fps = s["fps"] as? Double ?? 0
        NSLog("SELFTEST INFO wallpaper OCCLUDED %.0f fps", fps)
        check(fps > 30, "wallpaper keeps animating while covered (\(Int(fps)) fps)")
      } }
      at(0) { self.occluder?.orderOut(nil); self.occluder = nil }
    }
    at(2) { self.togglePause() }
    at(2) { self.js(self.wallpaper[0].webView, probe) { s in t0 = [s["t"] as? Double ?? 0]; check(s["paused"] as? Bool == true, "pause from the menu reaches the wallpaper") } }
    at(2) {
      self.js(self.wallpaper[0].webView, probe) { s in check(s["t"] as? Double == t0.first, "paused wallpaper stops animating") }
      self.togglePause()
    }
    at(3) {
      self.js(self.wallpaper[0].webView, probe) { s in check(s["paused"] as? Bool == false && (s["t"] as? Double ?? 0) > (t0.first ?? 0), "wallpaper resumes") }
      // Put back what the test changed.
      let name = (original["name"] as? String ?? "锦时").replacingOccurrences(of: "'", with: "")
      if let view = self.settingsView { self.js(view, "simulation.fish[0].name = '\(name)'; persist(); return {}") { _ in } }
    }
    at(1.5) {
      self.control(["weather": original["weather"] as? String ?? "sunny", "night": original["night"] as? Bool ?? false]) { error in
        if let error { NSLog("SELFTEST ERROR restore control: %@", error.localizedDescription) }
      }
    }
    // Saves travel page → app → page; with two 4K ponds rendering rain that can take a few seconds.
    at(5) {
      self.js(self.wallpaper[0].webView, probe) { s in
        check(s["name"] as? String == original["name"] as? String && s["weather"] as? String == original["weather"] as? String,
          "settings restored (\(s["name"] ?? "?"), \(s["weather"] ?? "?"))")
      }
      NSLog("SELFTEST INFO original weather %@", original["weather"] as? String ?? "?")
      for (i, view) in self.allViews.enumerated() {
        self.js(view, "return { w: settings.weather, rev, auto: settings.autoWeather }") { s in NSLog("SELFTEST INFO view %d %@", i, "\(s)") }
      }
    }
    at(2) { self.settingsWindow?.performClose(nil) }
    at(3) {
      check(self.settingsWindow == nil && NSApp.activationPolicy() == .accessory, "closing the window returns the app to the menu bar only")
      NSLog("SELFTEST DONE failures=%d", failures)
      if ProcessInfo.processInfo.environment["BICHI_SELFTEST_STAY"] != "1" { NSApp.terminate(nil) }
    }

    var delay = 0.0
    for (d, step) in steps {
      delay += d
      DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: step)
    }
  }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
