import AppKit
import Carbon

struct FillAccount {
    let vault, vaultName, id, title, username: String
}

final class NativeAutofill: NSObject {
    private weak var activeMenu:NSMenu?
    private var vaultEpoch=0
    func invalidateVault(){
        vaultEpoch += 1
        activeMenu?.cancelTrackingWithoutAnimation()
        forgetRecent()
    }
    private var hotKey: EventHotKeyRef?
    private var handler: EventHandlerRef?
    private let defaults = UserDefaults.standard
    var deferUntilReady: ((@escaping () -> Void) -> Bool)?
    var accounts: (String?) -> [FillAccount] = { _ in [] }
    var field: (FillAccount, String, String?) -> String? = { _,_,_ in nil }
    private var recent: (window:AXUIElement, pid:pid_t, site:String?, entry:FillAccount, time:TimeInterval)?
    private var focusObserver: AXObserver?
    private var expiration: Timer?
    func forgetRecent() {
        recent=nil
        expiration?.invalidate();expiration=nil
        if let observer=focusObserver {
            CFRunLoopRemoveSource(CFRunLoopGetMain(),AXObserverGetRunLoopSource(observer),.commonModes)
            focusObserver=nil
        }
    }
    private func remember(_ entry:FillAccount, window:AXUIElement, pid:pid_t, site:String?) {
        forgetRecent()
        var observer:AXObserver?
        let changed:AXObserverCallback = { _,_,_,context in
            guard let context else {return}
            Unmanaged<NativeAutofill>.fromOpaque(context).takeUnretainedValue().forgetRecent()
        }
        guard AXObserverCreate(pid,changed,&observer) == .success,let observer else {return}
        let target=AXUIElementCreateApplication(pid)
        guard AXObserverAddNotification(observer,target,kAXFocusedWindowChangedNotification as CFString,Unmanaged.passUnretained(self).toOpaque()) == .success else {return}
        if site != nil {
            // Navigation replaces the web area even when the browser window stays focused.
            var node=element(target,kAXFocusedUIElementAttribute)
            for _ in 0..<64 {
                guard let current=node else {return}
                if attribute(current,kAXRoleAttribute) as? String=="AXWebArea" {
                    guard AXObserverAddNotification(observer,current,kAXUIElementDestroyedNotification as CFString,Unmanaged.passUnretained(self).toOpaque()) == .success else {return}
                    break
                }
                node=element(current,kAXParentAttribute)
            }
        }
        focusObserver=observer
        CFRunLoopAddSource(CFRunLoopGetMain(),AXObserverGetRunLoopSource(observer),.commonModes)
        recent=(window,pid,site,entry,ProcessInfo.processInfo.systemUptime)
        expiration=Timer.scheduledTimer(withTimeInterval:30,repeats:false){[weak self] _ in self?.forgetRecent()}
    }
    private var selection: Int?
    private(set) var shortcutError = false

    var shortcut: String { defaults.string(forKey: "autofillShortcut") ?? "off" }
    func configure(_ choice: String) {
        let letters = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZ")
        let codes = [kVK_ANSI_A, kVK_ANSI_B, kVK_ANSI_C, kVK_ANSI_D, kVK_ANSI_E, kVK_ANSI_F, kVK_ANSI_G, kVK_ANSI_H, kVK_ANSI_I, kVK_ANSI_J, kVK_ANSI_K, kVK_ANSI_L, kVK_ANSI_M, kVK_ANSI_N, kVK_ANSI_O, kVK_ANSI_P, kVK_ANSI_Q, kVK_ANSI_R, kVK_ANSI_S, kVK_ANSI_T, kVK_ANSI_U, kVK_ANSI_V, kVK_ANSI_W, kVK_ANSI_X, kVK_ANSI_Y, kVK_ANSI_Z]
        let combinations = ["cmdOption":cmdKey | optionKey, "ctrlOption":controlKey | optionKey, "cmdShift":cmdKey | shiftKey]
        let modifiers = combinations[String(choice.dropLast())]
        let index = choice.last.flatMap { letters.firstIndex(of:$0) }
        guard choice == "off" || (modifiers != nil && index != nil) else { return }
        if choice == shortcut && hotKey != nil { shortcutError=false; return }
        shortcutError = false
        if choice == "off" {
            if let hotKey { UnregisterEventHotKey(hotKey) }
            hotKey=nil;forgetRecent();defaults.set(choice,forKey:"autofillShortcut");return
        }
        if handler == nil {
            var event = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
            InstallEventHandler(GetApplicationEventTarget(), { _,event,context in
                guard let context, let event else { return OSStatus(eventNotHandledErr) }
                var id = EventHotKeyID()
                guard GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), nil, MemoryLayout<EventHotKeyID>.size, nil, &id) == noErr, id.signature == 0x4B4B464C else { return OSStatus(eventNotHandledErr) }
                Unmanaged<NativeAutofill>.fromOpaque(context).takeUnretainedValue().show()
                return noErr
            }, 1, &event, Unmanaged.passUnretained(self).toOpaque(), &handler)
        }
        guard let modifiers, let index else { return }
        var replacement: EventHotKeyRef?
        shortcutError = handler == nil || RegisterEventHotKey(UInt32(codes[index]), UInt32(modifiers), EventHotKeyID(signature: 0x4B4B464C,id: 1), GetApplicationEventTarget(), 0, &replacement) != noErr
        if !shortcutError {
            if let hotKey { UnregisterEventHotKey(hotKey) }
            hotKey=replacement;defaults.set(choice,forKey:"autofillShortcut")
        }
    }

    private func attribute(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element,key as CFString,&value) == .success else { return nil }
        return value
    }
    private func element(_ node: AXUIElement, _ key: String) -> AXUIElement? {
        guard let raw = attribute(node,key), CFGetTypeID(raw) == AXUIElementGetTypeID() else { return nil }
        return (raw as! AXUIElement)
    }
    private func message(_ text: String) {
        let menu = NSMenu()
        menu.addItem(withTitle: text, action: nil, keyEquivalent: "")
        menu.popUp(positioning: nil, at: NSEvent.mouseLocation, in: nil)
    }
    @objc private func choose(_ sender: NSMenuItem) { selection = sender.tag }

    private enum FieldScope: Equatable {
        case application
        case website(String)
    }

    private func scope(of input: AXUIElement, in window: AXUIElement) -> FieldScope? {
        var parent: AXUIElement? = input
        var scope = FieldScope.application
        for _ in 0..<64 {
            guard let node = parent else { return nil }
            if CFEqual(node,window) { return scope }
            if attribute(node,kAXRoleAttribute) as? String == "AXWebArea" {
                guard let url = attribute(node,kAXURLAttribute) as? URL,
                      url.scheme?.lowercased() == "https", let origin = BrowserProfiles.origin(url.absoluteString)
                else { return nil }
                if case let .website(inner) = scope, inner != origin { return nil }
                scope = .website(origin)
            }
            parent = element(node,kAXParentAttribute)
        }
        return nil
    }

    private func orderedAccounts(_ origin:String?,_ bundle:String,_ previous:[String]?) -> [FillAccount] {
        let bindings=Set(defaults.stringArray(forKey:"autofillApps."+bundle) ?? [])
        return accounts(origin).sorted { a,b in
            let boundA=bindings.contains(a.vault+"/"+a.id), boundB=bindings.contains(b.vault+"/"+b.id)
            if boundA != boundB {return boundA}
            let first = previous == [a.vault,a.id], second = previous == [b.vault,b.id]
            if first != second { return first }
            return a.title.localizedStandardCompare(b.title) == .orderedAscending
        }
    }
    private func accountMenu(_ entries:[FillAccount],_ previous:[String]?,_ secret:Bool,_ destination:String) -> NSMenu {
        let menu = NSMenu()
        menu.addItem(withTitle: (secret ? "Пароль" : "Логин") + " · " + destination, action:nil,keyEquivalent:"")
        for (index,entry) in entries.enumerated() {
            let item = menu.addItem(withTitle: [entry.title,entry.username,entry.vaultName].filter{ !$0.isEmpty }.joined(separator:" · "),action:#selector(choose(_:)),keyEquivalent:"")
            item.target = self; item.tag = index
            if previous == [entry.vault,entry.id] { item.state = .on }
        }
        return menu
    }
    #if UI_TEST
    func measureMenu() -> [String:Any] {
        var samples=[Double]()
        var count=0
        for _ in 0..<100 {
            let started=ProcessInfo.processInfo.systemUptime
            let entries=orderedAccounts(nil,"keykeep.fixture",nil)
            count=entries.count
            let menu=accountMenu(entries,nil,false,"Fixture")
            let timer=Timer(timeInterval:0.001,repeats:false){_ in
                samples.append(1000*(ProcessInfo.processInfo.systemUptime-started))
                menu.cancelTrackingWithoutAnimation()
            }
            RunLoop.main.add(timer,forMode:.eventTracking)
            menu.popUp(positioning:nil,at:NSPoint(x:30,y:30),in:nil)
            timer.invalidate()
        }
        guard samples.count==100 else{return ["error":"Меню не открылось 100 раз"]}
        return ["count":count,"p95":samples.sorted()[94],"max":samples.max() ?? 0]
    }
    #endif
    private func show() {
        let generation=vaultEpoch
        guard AXIsProcessTrusted() else { message("Разрешите KeyKeep универсальный доступ"); return }
        guard let app = NSWorkspace.shared.frontmostApplication, let bundle = app.bundleIdentifier,
              app.processIdentifier != ProcessInfo.processInfo.processIdentifier else { return }
        let target = AXUIElementCreateApplication(app.processIdentifier)
        guard let input = element(target,kAXFocusedUIElementAttribute), let window = element(input,kAXWindowAttribute),
              attribute(input,kAXRoleAttribute) as? String == kAXTextFieldRole else { message("Выберите поле входа"); return }
        guard let destination = scope(of:input,in:window) else { message("Не удалось подтвердить адрес поля"); return }
        if deferUntilReady?({ [weak self] in
            guard let self,NSWorkspace.shared.frontmostApplication?.processIdentifier==app.processIdentifier,
                  let focused=self.element(target,kAXFocusedUIElementAttribute),CFEqual(focused,input),
                  self.scope(of:focused,in:window)==destination else{return}
            self.show()
        }) == true {return}
        let origin: String?
        if case let .website(site) = destination { origin = site } else { origin = nil }
        var writable = DarwinBoolean(false)
        guard AXUIElementIsAttributeSettable(input,kAXValueAttribute as CFString,&writable) == .success, writable.boolValue else { message("Приложение защищает это поле от ввода"); return }
        let secret = attribute(input,kAXSubroleAttribute) as? String == kAXSecureTextFieldSubrole
        let key = "autofillBinding." + bundle
        let previous = defaults.stringArray(forKey:key)
        let entries = orderedAccounts(origin,bundle,previous)
        guard !entries.isEmpty else { message(origin == nil ? "Откройте хранилище KeyKeep с записями" : "В открытых хранилищах нет записи для этого сайта"); return }
        let remembered=recent
        forgetRecent()
        var picked:Int?
        if secret, let last=remembered, ProcessInfo.processInfo.systemUptime-last.time<30, last.pid==app.processIdentifier,
           CFEqual(last.window,window), last.site==origin {
            picked=entries.firstIndex { $0.id==last.entry.id && $0.vault==last.entry.vault }
        }
        if picked==nil {
            let menu = accountMenu(entries,previous,secret,origin ?? app.localizedName ?? bundle)
            activeMenu=menu
            selection = nil
            menu.popUp(positioning:nil,at:NSEvent.mouseLocation,in:nil)
            activeMenu=nil
            picked=selection
        }
        guard let index = picked, entries.indices.contains(index) else { return }
        let entry = entries[index]
        func insert(){
            guard generation==vaultEpoch else{return}
            guard NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier,
                  let current = element(target,kAXFocusedUIElementAttribute), CFEqual(input,current),
                  let focusedWindow = element(target,kAXFocusedWindowAttribute), CFEqual(window,focusedWindow),
                  scope(of:current,in:window) == destination,
                  (attribute(current,kAXSubroleAttribute) as? String == kAXSecureTextFieldSubrole) == secret,
                  let value = field(entry,secret ? "password" : "username", origin) else { return }
            if AXUIElementSetAttributeValue(input,kAXValueAttribute as CFString,value as CFString) == .success {
                if !secret {remember(entry,window:window,pid:app.processIdentifier,site:origin)}
                defaults.set([entry.vault,entry.id],forKey:key)
            } else { message("Приложение отклонило ввод") }
        }
        if deferUntilReady?(insert) != true {insert()}
    }

    func settings(_ args:[String:Any], reply: @escaping ([String:Any])->Void) {
        if let choice = args["shortcut"] as? String { configure(choice) }
        if args["forget"] as? Bool == true {
            forgetRecent()
            for key in defaults.dictionaryRepresentation().keys where key.hasPrefix("autofillBinding.") || key.hasPrefix("autofillApps.") { defaults.removeObject(forKey:key) }
        }
        if args["requestAccess"] as? Bool == true {
            _ = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt":true] as CFDictionary)
        }
        if let seconds=args["clipboard"] as? Int,[15,30,60].contains(seconds) {defaults.set(seconds,forKey:"clipboardSeconds")}
        if let enabled=args["screenLockAll"] as? Bool {defaults.set(enabled,forKey:"screenLockAll")}
        reply(["value":["clipboard":defaults.object(forKey:"clipboardSeconds") as? Int ?? 30,"screenLockAll":defaults.object(forKey:"screenLockAll") as? Bool ?? true,"access":AXIsProcessTrusted(),"shortcut":shortcut,"shortcutError":shortcutError]])
    }
}
