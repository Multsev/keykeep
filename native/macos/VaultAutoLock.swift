import Cocoa

/// One timer shared by all unlocked vaults. System input in any app counts as activity.
final class VaultAutoLock {
    private let defaults: UserDefaults
    private let now: () -> Date
    private let idle: () -> TimeInterval
    private let lock: () -> Void
    private var timer: Timer?
    private var started: Date?
    private var sleepDeadline: Date?

    init(defaults: UserDefaults = .standard, now: @escaping () -> Date = Date.init,
         idle: @escaping () -> TimeInterval = {
             CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: CGEventType(rawValue: UInt32.max)!)
         }, lock: @escaping () -> Void) {
        self.defaults = defaults
        self.now = now
        self.idle = idle
        self.lock = lock
    }

    var enabled: Bool { defaults.bool(forKey: "idleLockEnabled") }
    var minutes: Int { defaults.object(forKey: "idleLockMinutes") as? Int ?? 15 }

    func configure(enabled: Bool?, minutes: Int?) {
        if let enabled { defaults.set(enabled, forKey: "idleLockEnabled") }
        if let minutes { defaults.set(minutes, forKey: "idleLockMinutes") }
        if started != nil { unlocked() }
    }

    func unlocked() {
        stop()
        started = now()
        check()
    }

    func stop() {
        timer?.invalidate()
        timer = nil
        started = nil
        sleepDeadline = nil
    }

    private func remaining(since start: Date) -> TimeInterval {
        let inactive = max(0, min(idle(), now().timeIntervalSince(start)))
        return Double(minutes) * 60 - inactive
    }

    func check() {
        timer?.invalidate()
        guard enabled, let started, sleepDeadline == nil else { return }
        let delay = remaining(since: started)
        if delay <= 0 {
            stop()
            lock()
        } else {
            let next = Timer(timeInterval: min(delay, 86400), repeats: false) { [weak self] _ in self?.check() }
            timer = next
            RunLoop.main.add(next, forMode: .common)
        }
    }

    func willSleep() {
        guard enabled, let started else { return }
        sleepDeadline = now().addingTimeInterval(remaining(since: started))
        timer?.invalidate()
    }

    func didWake() {
        guard let deadline = sleepDeadline else { return }
        sleepDeadline = nil
        if now() >= deadline {
            stop()
            lock()
        } else {
            check()
        }
    }
}
