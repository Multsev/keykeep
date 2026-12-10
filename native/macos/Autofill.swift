import AppKit
import Carbon

struct FillAccount {
    let vault, vaultName, id, title, username: String
    var hasOTP=false
    var site=""
}

private final class FillPicker: NSPanel, NSTableViewDataSource, NSTableViewDelegate, NSSearchFieldDelegate {
    private let table = NSTableView()
    private let search = NSSearchField()
    private let empty = NSTextField(labelWithString:"Ничего не найдено")
    private let searchable:Bool
    private var filteredIndices: [Int]
    private let labels: [String]
    private var complete: ((Int?) -> Void)?
    private var outside: Any?
    override var canBecomeKey: Bool { true }

    init(at point: NSPoint, title: String, labels: [String], searchable:Bool, complete: @escaping (Int?) -> Void) {
        self.filteredIndices=Array(labels.indices)
        self.searchable=searchable
        self.labels=labels
        self.complete=complete
        let screen=(NSScreen.screens.first{$0.frame.contains(point)} ?? NSScreen.main)?.visibleFrame ?? .zero
        let width=min(390,screen.width), height=CGFloat(44 + (labels.isEmpty || !searchable ? 0 : 32) + min(8,labels.count)*27)
        let y=point.y-height >= screen.minY ? point.y-height : min(point.y+32,screen.maxY-height)
        let rect=NSRect(x:min(max(point.x,screen.minX),screen.maxX-width),y:y,width:width,height:height)
        super.init(contentRect:rect,styleMask:[.borderless,.nonactivatingPanel],backing:.buffered,defer:false)
        self.title="KeyKeep"
        level=NSWindow.Level(rawValue:NSWindow.Level.popUpMenu.rawValue+1)
        collectionBehavior=[.canJoinAllSpaces,.fullScreenAuxiliary,.transient]
        hidesOnDeactivate=false
        isReleasedWhenClosed=false
        backgroundColor = .clear
        isOpaque=false
        let view=NSVisualEffectView(frame:NSRect(origin:.zero,size:rect.size))
        view.material = .popover
        view.state = .active
        view.wantsLayer=true
        view.layer?.cornerRadius=10
        contentView=view
        let heading=NSTextField(labelWithString:"KeyKeep · "+title)
        heading.frame=NSRect(x:12,y:height-32,width:width-24,height:21)
        heading.lineBreakMode = .byTruncatingTail
        heading.font = .boldSystemFont(ofSize:13)
        view.addSubview(heading)
        if !labels.isEmpty {
            search.frame=NSRect(x:8,y:height-63,width:width-16,height:24)
            search.placeholderString="Поиск записей"
            search.setAccessibilityLabel("Поиск записей")
            search.delegate=self
            if searchable {view.addSubview(search)}
            let scroll=NSScrollView(frame:NSRect(x:6,y:6,width:width-12,height:height-(searchable ? 76 : 44)))
            scroll.hasVerticalScroller=true
            scroll.drawsBackground=false
            let column=NSTableColumn(identifier:.init("account"))
            table.addTableColumn(column)
            table.headerView=nil
            table.rowHeight=25
            table.intercellSpacing=NSSize(width:0,height:2)
            table.backgroundColor = .clear
            table.columnAutoresizingStyle = .lastColumnOnlyAutoresizingStyle
            table.dataSource=self
            table.delegate=self
            table.target=self
            table.action=#selector(clicked)
            scroll.documentView=table
            table.frame.size.width=scroll.contentSize.width
            table.sizeLastColumnToFit()
            view.addSubview(scroll)
            empty.frame=NSRect(x:12,y:height-94,width:width-24,height:20)
            empty.textColor = .secondaryLabelColor
            empty.isHidden=true
            view.addSubview(empty)
            table.reloadData()
            table.selectRowIndexes(IndexSet(integer:0),byExtendingSelection:false)
        }
    }
    func showPicker() {
        orderFrontRegardless()
        makeKey()
        if !labels.isEmpty {makeFirstResponder(searchable ? search : table)}
        outside=NSEvent.addGlobalMonitorForEvents(matching:[.leftMouseDown,.rightMouseDown]){[weak self] _ in self?.finish(nil)}
    }
    func controlTextDidChange(_ notification:Notification) {
        let terms=search.stringValue.split(whereSeparator: { $0.isWhitespace }).map(String.init)
        filteredIndices=labels.indices.filter { index in terms.allSatisfy { labels[index].localizedCaseInsensitiveContains($0) } }
        table.reloadData()
        empty.isHidden = !filteredIndices.isEmpty
        if !filteredIndices.isEmpty {selectRow(0)}
    }
    private func selectRow(_ row:Int) {
        table.selectRowIndexes(IndexSet(integer:row),byExtendingSelection:false)
        table.scrollRowToVisible(row)
    }
    func numberOfRows(in tableView:NSTableView)->Int {filteredIndices.count}
    func tableView(_ tableView:NSTableView,objectValueFor tableColumn:NSTableColumn?,row:Int)->Any? {labels[filteredIndices[row]]}
    @objc private func clicked(){if filteredIndices.indices.contains(table.clickedRow) {finish(filteredIndices[table.clickedRow])}}
    override func sendEvent(_ event:NSEvent){
        if event.type == .keyDown, (search.currentEditor() as? NSTextView)?.hasMarkedText() != true {
            if event.keyCode==kVK_Escape {finish(nil);return}
            if event.keyCode==kVK_Return || event.keyCode==kVK_ANSI_KeypadEnter {
                if filteredIndices.indices.contains(table.selectedRow) {finish(filteredIndices[table.selectedRow])}
                else if labels.isEmpty {finish(nil)}
                return
            }
            if !filteredIndices.isEmpty && (event.keyCode==kVK_UpArrow || event.keyCode==kVK_DownArrow) {
                selectRow(min(filteredIndices.count-1,max(0,table.selectedRow+(event.keyCode==kVK_UpArrow ? -1:1))))
                return
            }
        }
        super.sendEvent(event)
    }
    override func resignKey(){super.resignKey();finish(nil)}
    func finish(_ index:Int?) {
        guard let callback=complete else{return}
        complete=nil
        if let outside {NSEvent.removeMonitor(outside);self.outside=nil}
        orderOut(nil)
        callback(index)
    }
}

final class NativeAutofill: NSObject {
    private var picker:FillPicker?
    private var vaultEpoch=0
    func invalidateVault(){
        vaultEpoch += 1
        picker?.finish(nil)
        forgetRecent()
    }
    private var hotKey: EventHotKeyRef?
    private var chooseKey:EventHotKeyRef?
    var isLocked:()->Bool={false}
    var requestUnlock:((@escaping ()->Void)->Void)?
    private var handler: EventHandlerRef?
    private let defaults = UserDefaults.standard
    var deferUntilReady: ((@escaping () -> Void) -> Bool)?
    var accounts: (String?) -> [FillAccount] = { _ in [] }
    var copyValue:(String,Bool)->Bool = { _,_ in false }
    var didFill: ((FillAccount,String,String?,String,String)->Void)?
    var field: (FillAccount, String, String?) -> String? = { _,_,_ in nil }
    private var recent: (window:AXUIElement, pid:pid_t, site:String?, page:AXUIElement?, tab:AXUIElement?, login:AXUIElement, vault:String, id:String, time:TimeInterval)?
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
    private func webArea(of input:AXUIElement)->AXUIElement? {
        var node:AXUIElement?=input
        for _ in 0..<64 {
            guard let current=node else{return nil}
            if attribute(current,kAXRoleAttribute) as? String=="AXWebArea" {return current}
            node=element(current,kAXParentAttribute)
        }
        return nil
    }
    // Only the browser chrome can identify a tab across a document replacement.
    private func selectedTab(_ window:AXUIElement)->AXUIElement? {
        var queue=[window], count=0
        while let node=queue.popLast(), count<450 {
            count+=1
            let role=attribute(node,kAXRoleAttribute) as? String
            if role=="AXWebArea" {continue}
            if attribute(node,kAXSubroleAttribute) as? String=="AXTabButton",
               (attribute(node,kAXSelectedAttribute) as? NSNumber)?.boolValue==true {return node}
            if role=="AXTabGroup",let children=attribute(node,kAXChildrenAttribute) as? [AXUIElement] {
                let selected=children.filter { tab in
                    let role=attribute(tab,kAXRoleAttribute) as? String
                    return ["AXRadioButton","AXTabButton"].contains(role) &&
                        ((attribute(tab,kAXValueAttribute) as? NSNumber)?.boolValue==true ||
                         (attribute(tab,kAXSelectedAttribute) as? NSNumber)?.boolValue==true)
                }
                if selected.count==1{return selected[0]}
            }
            if let children=attribute(node,kAXChildrenAttribute) as? [AXUIElement] {queue.append(contentsOf:children)}
        }
        return nil
    }
    private func remember(_ entry:FillAccount, input:AXUIElement, window:AXUIElement, pid:pid_t, site:String?) {
        forgetRecent()
        let page=site == nil ? nil : webArea(of:input)
        guard site == nil || page != nil else{return}
        let tab=site == nil ? nil : selectedTab(window)
        recent=(window,pid,site,page,tab,input,entry.vault,entry.id,ProcessInfo.processInfo.systemUptime)
        expiration=Timer.scheduledTimer(withTimeInterval:30,repeats:false){[weak self] _ in self?.forgetRecent()}

        var observer:AXObserver?
        let changed:AXObserverCallback = { _,_,_,context in
            guard let context else {return}
            Unmanaged<NativeAutofill>.fromOpaque(context).takeUnretainedValue().forgetRecent()
        }
        guard AXObserverCreate(pid,changed,&observer) == .success,let observer else{return}
        let context=Unmanaged.passUnretained(self).toOpaque()
        AXObserverAddNotification(observer,AXUIElementCreateApplication(pid),kAXFocusedWindowChangedNotification as CFString,context)
        if tab == nil, let page {AXObserverAddNotification(observer,page,kAXUIElementDestroyedNotification as CFString,context)}
        focusObserver=observer
        CFRunLoopAddSource(CFRunLoopGetMain(),AXObserverGetRunLoopSource(observer),.commonModes)
    }
    private(set) var shortcutError = false

    var shortcut: String { defaults.string(forKey: "autofillShortcut") ?? "off" }
    private static let keys: [Character:Int] = Dictionary(uniqueKeysWithValues: zip(
        "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
        [kVK_ANSI_A,kVK_ANSI_B,kVK_ANSI_C,kVK_ANSI_D,kVK_ANSI_E,kVK_ANSI_F,kVK_ANSI_G,kVK_ANSI_H,kVK_ANSI_I,kVK_ANSI_J,kVK_ANSI_K,kVK_ANSI_L,kVK_ANSI_M,kVK_ANSI_N,kVK_ANSI_O,kVK_ANSI_P,kVK_ANSI_Q,kVK_ANSI_R,kVK_ANSI_S,kVK_ANSI_T,kVK_ANSI_U,kVK_ANSI_V,kVK_ANSI_W,kVK_ANSI_X,kVK_ANSI_Y,kVK_ANSI_Z,kVK_ANSI_0,kVK_ANSI_1,kVK_ANSI_2,kVK_ANSI_3,kVK_ANSI_4,kVK_ANSI_5,kVK_ANSI_6,kVK_ANSI_7,kVK_ANSI_8,kVK_ANSI_9]))
    private static let modifiers: [(NSEvent.ModifierFlags,String,Int)] = [
        (.control,"ctrl",controlKey),(.command,"cmd",cmdKey),(.option,"option",optionKey),(.shift,"shift",shiftKey)
    ]
    private static func prefix(_ flags:NSEvent.ModifierFlags)->String {
        let names=modifiers.filter{flags.contains($0.0)}.map{$0.1}
        return (names.first ?? "")+names.dropFirst().map{$0.capitalized}.joined()
    }
    private var keyMonitor:Any?
    private var resignObserver:NSObjectProtocol?
    private var recordingReply:((String?)->Void)?
    func endRecording(_ choice:String?=nil){
        if let keyMonitor{NSEvent.removeMonitor(keyMonitor);self.keyMonitor=nil}
        if let resignObserver{NotificationCenter.default.removeObserver(resignObserver);self.resignObserver=nil}
        let done=recordingReply;recordingReply=nil;done?(choice)
    }
    func record(in window:NSWindow,done:@escaping(String?)->Void){
        endRecording()
        guard window.isKeyWindow else{done(nil);return}
        recordingReply=done
        resignObserver=NotificationCenter.default.addObserver(forName:NSWindow.didResignKeyNotification,object:window,queue:.main){[weak self] _ in self?.endRecording()}
        keyMonitor=NSEvent.addLocalMonitorForEvents(matching:.keyDown){[weak self,weak window] event in
            guard let self,let window,window.isKeyWindow,event.window==nil || event.window===window else{return event}
            if event.keyCode==kVK_Escape{self.endRecording();return nil}
            if event.keyCode==kVK_Tab{self.endRecording();return event}
            if event.isARepeat{return nil}
            let flags=event.modifierFlags
            guard !flags.intersection([.command,.control,.option]).isEmpty,
                  let key=Self.keys.first(where:{$0.value==Int(event.keyCode)})?.key else{
                self.endRecording("invalid");return nil
            }
            self.endRecording(Self.prefix(flags)+String(key));return nil
        }
    }
    func configure(_ choice: String) {
        let prefix=String(choice.dropLast())
        var flags=NSEvent.ModifierFlags()
        var modifiers=0
        for (flag,name,mask) in Self.modifiers where prefix.lowercased().contains(name){
            flags.insert(flag);modifiers |= mask
        }
        let code=choice.last.flatMap{Self.keys[$0]}
        guard choice=="off" || (code != nil && Self.prefix(flags)==prefix && modifiers & (cmdKey|optionKey|controlKey) != 0) else{return}
        if choice == shortcut && hotKey != nil { shortcutError=false; return }
        shortcutError = false
        if choice == "off" {
            if let hotKey { UnregisterEventHotKey(hotKey) }
            if let chooseKey {UnregisterEventHotKey(chooseKey)}
            chooseKey=nil;hotKey=nil;forgetRecent();defaults.set(choice,forKey:"autofillShortcut");return
        }
        if handler == nil {
            var event = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
            InstallEventHandler(GetApplicationEventTarget(), { _,event,context in
                guard let context, let event else { return OSStatus(eventNotHandledErr) }
                var id = EventHotKeyID()
                guard GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), nil, MemoryLayout<EventHotKeyID>.size, nil, &id) == noErr, id.signature == 0x4B4B464C else { return OSStatus(eventNotHandledErr) }
                let owner=Unmanaged<NativeAutofill>.fromOpaque(context).takeUnretainedValue()
                if owner.recordingReply != nil {owner.endRecording(owner.shortcut)}else if id.id==1 {owner.showGlobalSearch()}else{owner.show(forceChoice:true)}
                return noErr
            }, 1, &event, Unmanaged.passUnretained(self).toOpaque(), &handler)
        }
        guard let code else { return }
        // Re-register the pair together so changing just Shift can swap the bindings.
        let oldChoice=shortcut, restore=hotKey != nil && choice != shortcut
        if let hotKey {UnregisterEventHotKey(hotKey);self.hotKey=nil}
        if let chooseKey {UnregisterEventHotKey(chooseKey);self.chooseKey=nil}
        var replacement: EventHotKeyRef?
        shortcutError = handler == nil || RegisterEventHotKey(UInt32(code), UInt32(modifiers), EventHotKeyID(signature: 0x4B4B464C,id: 1), GetApplicationEventTarget(), 0, &replacement) != noErr
        if !shortcutError {
            _ = RegisterEventHotKey(UInt32(code),UInt32(modifiers ^ shiftKey),EventHotKeyID(signature:0x4B4B464C,id:2),GetApplicationEventTarget(),0,&chooseKey)
        }
        if shortcutError {
            if let replacement {UnregisterEventHotKey(replacement)}
            if restore {configure(oldChoice);shortcutError=true}
        } else {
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
    private func anchor(beside input: AXUIElement?) -> NSPoint {
        var position = NSEvent.mouseLocation
        if let input, let screen = NSScreen.screens.first,
           let rawPosition = attribute(input,kAXPositionAttribute),
           let rawSize = attribute(input,kAXSizeAttribute),
           CFGetTypeID(rawPosition) == AXValueGetTypeID(), CFGetTypeID(rawSize) == AXValueGetTypeID() {
            var point = CGPoint.zero, size = CGSize.zero
            if AXValueGetValue(rawPosition as! AXValue,.cgPoint,&point),
               AXValueGetValue(rawSize as! AXValue,.cgSize,&size), size.width > 0, size.height > 0 {
                let edge = NSPoint(x:point.x+4,y:screen.frame.maxY-point.y-size.height-3)
                if NSScreen.screens.contains(where:{$0.frame.contains(edge)}) {position=edge}
            }
        }
        return position
    }
    private func present(_ title:String, labels:[String]=[], beside input:AXUIElement?, searchable:Bool=true, centered:Bool=false, completion:@escaping (Int?)->Void={_ in}) {
        picker?.finish(nil)
        let position=anchor(beside:input)
        let panel=FillPicker(at:position,title:title,labels:labels,searchable:searchable){[weak self] index in
            self?.picker=nil
            DispatchQueue.main.async {completion(index)}
        }
        if centered,let frame=(NSScreen.screens.first{$0.frame.contains(position)} ?? NSScreen.main)?.visibleFrame {
            panel.setFrameOrigin(NSPoint(x:frame.midX-panel.frame.width/2,y:frame.midY-panel.frame.height/2))
        }
        picker=panel
        panel.showPicker()
    }
    private func message(_ text:String, beside input:AXUIElement?=nil){present(text,beside:input)}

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
    private func labels(_ entries:[FillAccount])->[String] {
        entries.map {[$0.title,$0.username,$0.vaultName].filter{!$0.isEmpty}.joined(separator:" · ")}
    }
    #if UI_TEST
    func measureMenu() -> [String:Any] {
        var samples=[Double](), count=0
        for _ in 0..<100 {
            let start=ProcessInfo.processInfo.systemUptime
            let entries=orderedAccounts(nil,"keykeep.fixture",nil)
            count=entries.count
            present("Fixture",labels:labels(entries),beside:nil)
            samples.append(1000*(ProcessInfo.processInfo.systemUptime-start))
            picker?.finish(nil)
        }
        return ["count":count,"p95":samples.sorted()[94],"max":samples.max() ?? 0]
    }
    #endif
    func showGlobalSearch() {
        if let picker { picker.finish(nil);return }
        if deferUntilReady?({[weak self] in self?.showGlobalSearch()}) == true {return}
        let epoch=vaultEpoch
        let entries=accounts(nil).sorted {$0.title.localizedStandardCompare($1.title) == .orderedAscending}
        guard !entries.isEmpty else {
            if isLocked(),let requestUnlock {
                let previous=NSWorkspace.shared.frontmostApplication
                present("Хранилище заблокировано",labels:["Разблокировать"],beside:nil,searchable:false,centered:true){[weak self] choice in
                    guard choice != nil,let self,epoch==self.vaultEpoch else{return}
                    requestUnlock {
                        previous?.activate(options:[])
                        DispatchQueue.main.async {self.showGlobalSearch()}
                    }
                }
            }else{present("Нет записей в открытых хранилищах",beside:nil,centered:true)}
            return
        }
        let titles=entries.map {[$0.title,$0.username,$0.site,$0.vaultName].filter{!$0.isEmpty}.joined(separator:" · ")}
        present("Поиск паролей",labels:titles,beside:nil,centered:true){[weak self] choice in
            guard let self,let choice,epoch==self.vaultEpoch else{return}
            let entry=entries[choice]
            let fields=[("Логин","username"),("Пароль","password")]+(entry.hasOTP ? [("Одноразовый код","otp")] : [])
            self.present(entry.title+" · Скопировать",labels:fields.map{$0.0},beside:nil,searchable:false,centered:true){ index in
                guard let index,epoch==self.vaultEpoch else{return}
                let kind=fields[index].1
                let copy={
                    guard epoch==self.vaultEpoch else{return}
                    guard let text=self.field(entry,kind,nil),!text.isEmpty else{
                        self.present("Поле пусто или недоступно",beside:nil,centered:true);return
                    }
                    if !self.copyValue(text,kind != "username"){self.present("Не удалось скопировать",beside:nil,centered:true)}
                }
                if self.deferUntilReady?(copy) != true {copy()}
            }
        }
    }

    private func show(forceChoice:Bool=false) {
        let generation=vaultEpoch
        guard AXIsProcessTrusted() else { message("Разрешите KeyKeep универсальный доступ"); return }
        guard let app = NSWorkspace.shared.frontmostApplication, let bundle = app.bundleIdentifier,
              app.processIdentifier != ProcessInfo.processInfo.processIdentifier else { return }
        let target = AXUIElementCreateApplication(app.processIdentifier)
        guard let input = element(target,kAXFocusedUIElementAttribute), let window = element(input,kAXWindowAttribute),
              attribute(input,kAXRoleAttribute) as? String == kAXTextFieldRole else { message("Выберите поле входа"); return }
        guard let destination = scope(of:input,in:window) else { message("Не удалось подтвердить адрес поля",beside:input); return }
        if deferUntilReady?({ [weak self] in
            guard let self,NSWorkspace.shared.frontmostApplication?.processIdentifier==app.processIdentifier,
                  let focused=self.element(target,kAXFocusedUIElementAttribute),CFEqual(focused,input),
                  self.scope(of:focused,in:window)==destination else{return}
            self.show(forceChoice:forceChoice)
        }) == true {return}
        let origin: String?
        if case let .website(site) = destination { origin = site } else { origin = nil }
        var writable = DarwinBoolean(false)
        guard AXUIElementIsAttributeSettable(input,kAXValueAttribute as CFString,&writable) == .success, writable.boolValue else { message("Приложение защищает это поле от ввода",beside:input); return }
        let secret = attribute(input,kAXSubroleAttribute) as? String == kAXSecureTextFieldSubrole
        let key = "autofillBinding." + bundle + (origin.map{"|"+$0} ?? "")
        let previous = defaults.stringArray(forKey:key)
        let matches = orderedAccounts(origin,bundle,previous)
        var entries=matches
        if origin != nil {
            let matchedIDs=Set(matches.map{[$0.vault,$0.id]})
            entries += orderedAccounts(nil,bundle,previous).filter{!matchedIDs.contains([$0.vault,$0.id])}
        }
        guard !entries.isEmpty else {
            if isLocked(),let requestUnlock {
                present("Хранилище заблокировано",labels:["Разблокировать"],beside:input,searchable:false){ choice in
                    guard choice != nil else{return}
                    requestUnlock {
                        app.activate(options:[])
                        DispatchQueue.main.asyncAfter(deadline:.now()+0.22){
                            guard NSWorkspace.shared.frontmostApplication?.processIdentifier==app.processIdentifier,
                                  self.element(target,kAXFocusedWindowAttribute)==window,
                                  self.element(target,kAXFocusedUIElementAttribute)==input,
                                  self.scope(of:input,in:window)==destination else{return}
                            self.show(forceChoice:forceChoice)
                        }
                    }
                }
            } else {message("Нет доступных записей",beside:input)}
            return
        }
        let remembered=recent
        forgetRecent()
        var picked:Int?
        let hints=[kAXTitleAttribute,kAXDescriptionAttribute,kAXHelpAttribute,"AXPlaceholderValue","AXIdentifier","AXDOMIdentifier"].compactMap{attribute(input,$0) as? String}.joined(separator:" ").lowercased()
        let ambiguous=["одноразов","код","новый пароль","повторите пароль","подтвердите пароль","otp","one-time","verification","new-password","new password","confirm password"].contains(where:hints.contains)
        if secret, !forceChoice, !ambiguous, let last=remembered, ProcessInfo.processInfo.systemUptime-last.time<30, last.pid==app.processIdentifier,
           CFEqual(last.window,window), last.site==origin,
           origin == nil || (last.page != nil && last.page == webArea(of:input)) || (last.tab != nil && last.tab == selectedTab(window)) {
            let login=attribute(last.login,kAXValueAttribute) as? String
            picked=entries.firstIndex { $0.id==last.id && $0.vault==last.vault && (login == nil || login==$0.username) }
        }
        func apply(_ picked:Int?){
            guard let index=picked,entries.indices.contains(index) else{return}
            let entry = entries[index]
            // A manual choice also covers the following password field on this same page.
            let manualWebsiteChoice = origin != nil && index >= matches.count
            func insert(_ kind:String){
                guard generation==vaultEpoch else{return}
                guard NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier,
                      let current = element(target,kAXFocusedUIElementAttribute), CFEqual(input,current),
                      let focusedWindow = element(target,kAXFocusedWindowAttribute), CFEqual(window,focusedWindow),
                      scope(of:current,in:window) == destination,
                      (attribute(current,kAXSubroleAttribute) as? String == kAXSecureTextFieldSubrole) == secret,
                      let value = field(entry,kind, manualWebsiteChoice ? nil : origin) else { return }
                if AXUIElementSetAttributeValue(input,kAXValueAttribute as CFString,value as CFString) == .success {
                    didFill?(entry,kind,origin,bundle,app.localizedName ?? bundle)
                    if kind=="username" {remember(entry,input:input,window:window,pid:app.processIdentifier,site:origin)}
                    defaults.set([entry.vault,entry.id],forKey:key)
                } else { message("Приложение отклонило ввод",beside:input) }
            }
            func submit(_ kind:String){if deferUntilReady?({insert(kind)}) != true {insert(kind)}}
            if ambiguous || forceChoice {
                let kinds=entry.hasOTP ? ["username","password","otp"] : ["username","password"]
                present("Что заполнить",labels:["Логин","Пароль"]+(entry.hasOTP ? ["Одноразовый код"]:[]),beside:input,searchable:false){i in
                    if let i,kinds.indices.contains(i){submit(kinds[i])}
                }
            } else {submit(secret ? "password":"username")}
        }
        if let picked {apply(picked)} else {
            let heading=(secret ? "Пароль" : "Логин")+" · "+(origin ?? app.localizedName ?? bundle)
            present(heading,labels:labels(entries),beside:input,completion:apply)
        }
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
        reply(["value":["clipboard":defaults.object(forKey:"clipboardSeconds") as? Int ?? 30,"access":AXIsProcessTrusted(),"alternate":chooseKey != nil,"shortcut":shortcut,"shortcutError":shortcutError]])
    }
}
