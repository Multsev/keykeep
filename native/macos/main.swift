import Carbon
import Cocoa
import UniformTypeIdentifiers
import LocalAuthentication
import Security
import WebKit

struct PlatformFailure: Error {}

private func deviceKeyQuery(_ account:String) -> [String: Any] { [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "com.max.keykeep.device",
        kSecAttrAccount as String: account
    ] }
func deviceKey(for path: URL, account:String, replacing: Bool = false) throws -> Data {
    let query = deviceKeyQuery(account)
    var lookup = query
    lookup[kSecReturnData as String] = true
    var result: CFTypeRef?
    let status = SecItemCopyMatching(lookup as CFDictionary, &result)
    if status == errSecSuccess, let data = result as? Data, data.count == 32 { return data }
    guard status == errSecItemNotFound, replacing || path.pathExtension.lowercased()=="kdbx" || !FileManager.default.fileExists(atPath: path.path) else { throw PlatformFailure() }
    var data = Data(count: 32)
    let generated = data.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 32, $0.baseAddress!) }
    guard generated == errSecSuccess else { throw PlatformFailure() }
    var item = query
    item[kSecValueData as String] = data
    item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
    guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { throw PlatformFailure() }
    return data
}

private final class VaultWebView: WKWebView {
    // AppKit supplies the actual finger release separately from momentum scrolling.
    private var trackingBack = false
    private var origin = CGPoint.zero
    private var travel = CGPoint.zero
    private var horizontal = false
    func observeTrackpad() {
        NSEvent.addLocalMonitorForEvents(matching: .scrollWheel) { [weak self] event in
            self?.trackScroll(event)
            return event
        }
    }
    private func trackScroll(_ event: NSEvent) {
        guard event.window === window, event.hasPreciseScrollingDeltas,
              event.momentumPhase.isEmpty, !event.phase.isEmpty else { return }
        if event.phase.contains(.began) {
            let point = convert(event.locationInWindow, from: nil)
            trackingBack = bounds.contains(point) && !event.modifierFlags.contains(.control)
            origin = CGPoint(x:point.x, y:isFlipped ? point.y : bounds.height-point.y)
            travel = .zero
            horizontal = false
        }
        guard trackingBack else { return }
        let direction: CGFloat = event.isDirectionInvertedFromDevice ? 1 : -1
        travel.x += event.scrollingDeltaX * direction
        travel.y += event.scrollingDeltaY
        if !horizontal && max(abs(travel.x),abs(travel.y)) >= 5 {
            guard travel.x > abs(travel.y)*1.3 else { trackingBack=false; return }
            horizontal=true
            evaluateJavaScript("window.keykeepSwipe?.('begin',\(origin.x),\(origin.y))")
        }
        let ended = event.phase.contains(.ended) || event.phase.contains(.cancelled)
        if horizontal {
            let phase = event.phase.contains(.cancelled) ? "cancel" : ended ? "end" : "move"
            evaluateJavaScript("window.keykeepSwipe?.('\(phase)',\(travel.x),0)")
        }
        if ended { trackingBack=false }
    }
    var openFiles:(([URL])->Void)?
    private func files(_ board:NSPasteboard)->[URL]{
        guard board.types?.contains(.fileURL)==true else{return []}
        let urls=board.readObjects(forClasses:[NSURL.self],options:[.urlReadingFileURLsOnly:true]) as? [URL] ?? []
        return urls.filter{$0.pathExtension.lowercased()=="kdbx"}
    }
    override func draggingEntered(_ sender:NSDraggingInfo)->NSDragOperation {
        files(sender.draggingPasteboard).isEmpty ? super.draggingEntered(sender) : .copy
    }
    override func draggingUpdated(_ sender:NSDraggingInfo)->NSDragOperation {
        files(sender.draggingPasteboard).isEmpty ? super.draggingUpdated(sender) : .copy
    }
    override func performDragOperation(_ sender:NSDraggingInfo)->Bool {
        acceptFiles(sender.draggingPasteboard) || super.performDragOperation(sender)
    }
    func acceptFiles(_ board:NSPasteboard)->Bool {
        let urls=files(board)
        guard !urls.isEmpty else{return false}
        openFiles?(urls);return true
    }
}
final class Desktop: NSObject, NSApplicationDelegate, WKScriptMessageHandlerWithReply, WKNavigationDelegate {
    #if UI_TEST
    let testClipboard=NSPasteboard.withUniqueName()
    var testRoot: URL?
    var testStarted = false
    var testProgress: DispatchWorkItem?
    #endif
    var session: VaultWorker?
    private var epoch=0
    private var waitingToQuit=false
    private var busy=false
    private var delayed=[()->Void]()
    private var attachmentFiles=[String:URL]()
    private struct AccountIndex {
        let version: UInt64
        let accounts: [FillAccount]
        let sites: [String: [FillAccount]]
    }
    private var fillCache = [String: AccountIndex]()
    private var resumeFill:(date:Date,action:()->Void)?
    var fingerprint: Fingerprint!
    var prompt: LAContext?
    #if UI_TEST
    var mcpEnabled=false
    #else
    var mcpEnabled:Bool {
        get {UserDefaults.standard.bool(forKey:"mcpEnabled")}
        set {UserDefaults.standard.set(newValue,forKey:"mcpEnabled")}
    }
    #endif
    let nativeAutofill = NativeAutofill()
    private func fillValue(_ vault: String, _ args: [String:Any]) -> Any? {
        guard !busy,let handle=vault==activeID ? session : parked[vault] else{return nil}
        return handle.call(args).response["value"]
    }
    private func copyToClipboard(_ text:String,sensitive:Bool)->Bool {
        #if UI_TEST
        let board=testClipboard
        #else
        let board = NSPasteboard.general
        #endif
        let item = NSPasteboardItem()
        item.setString(text, forType:.string)
        if sensitive {
            item.setData(Data(), forType:NSPasteboard.PasteboardType("org.nspasteboard.ConcealedType"))
            item.setData(Data(), forType:NSPasteboard.PasteboardType("org.nspasteboard.TransientType"))
        }
        board.clearContents()
        guard board.writeObjects([item]) else {return false}
        if sensitive {
            let change = board.changeCount
            let seconds=UserDefaults.standard.object(forKey:"clipboardSeconds") as? Int ?? 30
            DispatchQueue.main.asyncAfter(deadline:.now()+Double(seconds)) {
                if board.changeCount == change { board.clearContents() }
            }
        }
        return true
    }
    private func fillAccounts(origin:String?=nil)->[FillAccount]{
        guard !busy else{return []}
        var workers=parked
        if let session{workers[activeID]=session}
        return workers.flatMap { id,worker -> [FillAccount] in
            let revision=worker.withHandle { kk_index_version($0) }
            guard revision != 0 else{fillCache[id]=nil;return []}
            if fillCache[id]?.version != revision {
                guard let name=(try? catalog.items())?.first(where:{$0["id"]==id})?["name"],
                      let rows=worker.call(["op":"autofillCandidates"]).response["value"] as? [[String:String]] else{return []}
                var all=[FillAccount]()
                var sites=[String:[FillAccount]]()
                for row in rows {
                    guard let key=row["id"],let title=row["title"],let username=row["username"] else{continue}
                    let entry=FillAccount(vault:id,vaultName:name,id:key,title:title,username:username,hasOTP:row["otp"]=="1",site:row["origin"] ?? "")
                    all.append(entry)
                    if let site=row["origin"],!site.isEmpty {sites[site,default:[]].append(entry)}
                }
                fillCache[id]=AccountIndex(version:revision,accounts:all,sites:sites)
            }
            guard let index=fillCache[id] else{return []}
            if let origin{return index.sites[origin] ?? []}
            return index.accounts
        }
    }
    let browserProfiles=BrowserProfiles()
    var diskReturned=false
    let diskAccount=DiskAccount()
    let diskLibrary=DiskLibrary()
    var oauthCallback: String?
    private var incomingFiles=[URL]()
    private func enqueue(_ urls:[URL]){
        for file in urls where file.isFileURL && file.pathExtension.lowercased()=="kdbx" && !incomingFiles.contains(file){incomingFiles.append(file)}
        if !incomingFiles.isEmpty {window?.makeKeyAndOrderFront(nil);web?.evaluateJavaScript("window.receiveVaultFiles?.()")}
    }
    func application(_ application: NSApplication, open urls: [URL]) {
        enqueue(urls.filter{$0.isFileURL})
        guard let url=urls.first(where:{!$0.isFileURL}), url.scheme=="keykeep",url.host=="oauth",url.path=="/callback" else {return}
        if diskAccount.callback(url,completion:{self.diskReturned=true;self.web?.evaluateJavaScript("window.cloudReturned?.()")}) {return}
        oauthCallback=url.absoluteString
        web?.evaluateJavaScript("window.keykeepOAuthReady?.()")
    }
    var importURL: URL?
    // Exchange files are independent of the key used to unlock this vault.
    var keyFileURL: URL?
    private var promptOnPageLoad = true
    private var loginFile: URL?
    private var loginFilePreference: String { "loginFile." + activeID }
    private var fileOnlyPreference: String { "fileOnly." + activeID }
    private var offerPreference: String { "touchOfferSeen." + activeID }
    var web: WKWebView!
    var window: NSWindow!
    let index = Bundle.main.resourceURL!.appendingPathComponent("ui/index.html")
    func applicationDidFinishLaunching(_ note: Notification) {
        do {
            #if UI_TEST
            let base = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            #else
            let base = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            #endif
            catalog = VaultCatalog(base:base)
            var selected = try catalog.items().first?["id"] ?? VaultCatalog.empty
            #if !UI_TEST
            if let saved = UserDefaults.standard.string(forKey:"selectedVault"),
               try catalog.items().contains(where: { $0["id"] == saved }) { selected = saved }
            #endif
            if selected == VaultCatalog.empty, FileManager.default.fileExists(atPath:try catalog.directory(VaultCatalog.original).appendingPathComponent("vault.erasing").path) {selected=VaultCatalog.original}
            try activateVault(selected)
            #if !UI_TEST
            nativeAutofill.deferUntilReady={ [weak self] action in
                guard let self,self.busy else{return false}
                let generation=self.epoch
                self.delayed.append{if self.epoch==generation{action()}}
                return true
            }
            nativeAutofill.copyValue = { [weak self] text, sensitive in self?.copyToClipboard(text,sensitive:sensitive) ?? false }
            nativeAutofill.accounts = { [weak self] origin in self?.fillAccounts(origin:origin) ?? [] }
            nativeAutofill.field = { [weak self] entry, field, origin in
                var query:[String:Any]=["op":"autofillField","id":entry.id,"field":field]
                query["origin"]=origin
                return self?.fillValue(entry.vault,query) as? String
            }
            nativeAutofill.didFill={ [weak self] entry,field,origin,bundle,appName in
                guard let self,let worker=(entry.vault==self.activeID ? self.session : self.parked[entry.vault]) else{return}
                worker.submit(["op":"recordAutofillUsage","id":entry.id,"field":field,
                               "kind":origin==nil ? "application":"website","resource":origin ?? bundle,"application":appName]){result in
                    if result.response["error"] != nil {
                        self.web?.evaluateJavaScript("document.getElementById('message').textContent='Поле заполнено. Не удалось сохранить событие в хранилище.'")
                    }else{
                        self.web?.evaluateJavaScript("window.refreshVisibleUsage?.();window.scheduleCloud?.(700)")
                    }
                }
            }
            nativeAutofill.isLocked={ [weak self] in self?.session?.withHandle{kk_index_version($0)}==0 }
            nativeAutofill.requestUnlock={ [weak self] action in
                guard let self else{return}
                let started=Date()
                self.resumeFill=(started,action)
                DispatchQueue.main.asyncAfter(deadline:.now()+90){[weak self] in
                    if self?.resumeFill?.date==started {self?.resumeFill=nil}
                }
                NSApp.activate(ignoringOtherApps:true)
                self.window.makeKeyAndOrderFront(nil)
            }
            nativeAutofill.configure(nativeAutofill.shortcut)
            #endif
            #if UI_TEST
            if let fixture=ProcessInfo.processInfo.environment["KEYKEEP_TEST_KDBX"] {importURL=URL(fileURLWithPath:fixture)}
            testRoot=base
            #endif
        } catch {
            let alert = NSAlert()
            alert.messageText = "Не удалось открыть хранилище"
            alert.informativeText = "Проверьте доступ к связке ключей и закройте другие окна KeyKeep."
            alert.runModal(); NSApp.terminate(nil); return
        }
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "vault")
        let view=VaultWebView(frame:.zero,configuration:config)
        view.openFiles={ [weak self] urls in self?.enqueue(urls) }
        view.registerForDraggedTypes(Array(Set(view.registeredDraggedTypes+[.fileURL])))
        view.observeTrackpad()
        web=view
        web.navigationDelegate = self
        window = NSWindow(contentRect: NSRect(x: 0,y: 0,width: 900,height: 600), styleMask: [.titled,.closable,.resizable,.miniaturizable], backing: .buffered, defer: false)
        window.title = "KeyKeep"; window.contentMinSize = NSSize(width: 400,height: 350)
        browserProfiles.vaultWindow = window
        browserProfiles.columns.isVertical = true
        browserProfiles.columns.dividerStyle = .thin
        browserProfiles.columns.addArrangedSubview(web)
        window.contentView = browserProfiles.columns; window.center()
        window.makeKeyAndOrderFront(nil)
        web.loadFileURL(index, allowingReadAccessTo: index.deletingLastPathComponent())
        let notifications = NSWorkspace.shared.notificationCenter
        notifications.addObserver(self, selector: #selector(willSleep), name: NSWorkspace.willSleepNotification, object: nil)
        notifications.addObserver(self, selector: #selector(didWake), name: NSWorkspace.didWakeNotification, object: nil)
        NSWorkspace.shared.notificationCenter.addObserver(self,selector:#selector(focusChanged),name:NSWorkspace.didActivateApplicationNotification,object:nil)
        NSApp.activate(ignoringOtherApps: true)
    }
    private var sessionFile:URL?
    private func refreshLocation(){
        guard let session,let old=sessionFile,activeID != VaultCatalog.empty else{return}
        if FileManager.default.fileExists(atPath:old.path){catalog.remember(old,for:activeID);return}
        if let moved=try? catalog.file(activeID),old != moved {
            session.withHandle{kk_relocate($0,moved.path)};sessionFile=moved;catalog.remember(moved,for:activeID)
            web?.evaluateJavaScript("window.updateVaultLocation?.()")
        }
    }
    private var parked = [String: VaultWorker]()
    private var rememberActive = false
    private func forgetSessions() {
        rememberActive = false
        fillCache.removeAll()
        parked.removeAll()
    }
    var catalog: VaultCatalog!
    var activeID = VaultCatalog.original
    var bioPreference:String { "bioPromptOnOpen."+activeID }

    private func attachVault(_ input:URL, beforeSwitch:() throws -> Void) throws {
        let file=input.resolvingSymlinksInPath().standardizedFileURL
        guard try file.resourceValues(forKeys:[.isRegularFileKey]).isRegularFile == true else {throw PlatformFailure()}
        let items=try catalog.items()
        if let existing=items.first(where:{URL(fileURLWithPath:$0["file"]!).resolvingSymlinksInPath().standardizedFileURL == file}) {
            try beforeSwitch()
            try activateVault(existing["id"]!)
            return
        }
        if let saved=try catalog.items(detached:true).first(where:{URL(fileURLWithPath:$0["file"]!).resolvingSymlinksInPath().standardizedFileURL==file}), let id=saved["id"] {
            try beforeSwitch()
            let marker=try catalog.directory(id).appendingPathComponent("detached")
            try FileManager.default.removeItem(at:marker)
            do {try activateVault(id)} catch {try Data().write(to:marker,options:.atomic);throw error}
            return
        }
        let handle=try FileHandle(forReadingFrom:file)
        defer {try? handle.close()}
        guard file.pathExtension.lowercased()=="kdbx" else {throw PlatformFailure()}
        do {
            guard try handle.read(upToCount:8)==Data([3,217,162,154,103,251,75,181]) else {
                throw NSError(domain:"KeyKeep.Add",code:1,userInfo:[NSLocalizedDescriptionKey:"Файл не является базой KDBX."])
            }
            let id=try catalog.register(file,title:file.deletingPathExtension().lastPathComponent)
            do {
                let dir=try catalog.directory(id)
                try Data().write(to:dir.appendingPathComponent("vault.created"),options:.atomic)
                try beforeSwitch()
                try activateVault(id)
            } catch {
                if let dir=try? catalog.directory(id){try? FileManager.default.removeItem(at:dir)}
                throw error
            }
        }
    }

    private func activateVault(_ id:String) throws {
        epoch += 1;attachmentFiles.removeAll();fillCache.removeAll()
        nativeAutofill.invalidateVault()
        if session != nil && activeID == id {return}
        let dir = try catalog.directory(id)
        try FileManager.default.createDirectory(at:dir,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
        let file = try catalog.file(id)
        let cached=parked.removeValue(forKey:id)
        guard let next=cached ?? VaultWorker(file.path,dir.appendingPathComponent("vault.kdbx").path) else {throw PlatformFailure()}
        let old=session, oldID=activeID, oldFingerprint=fingerprint
        session=next;activeID=id;fingerprint=Fingerprint(file:dir.appendingPathComponent("touch-id.credential"))
        do {
            if next.withHandle({kk_erasing($0)}) {try finishErasure()}
            else if cached == nil {
                #if UI_TEST
                let rotated=FileManager.default.fileExists(atPath:dir.appendingPathComponent("test-key-rotated").path)
                let key=Data(repeating:rotated ? 72 : 61,count:32)
                #else
                let key = id == VaultCatalog.empty ? Data(repeating:0,count:32) : try deviceKey(for:file,account:id)
                #endif
                guard next.withHandle({raw in key.withUnsafeBytes{kk_initialize_device(raw,$0.bindMemory(to:UInt8.self).baseAddress)}}) else {throw PlatformFailure()}
            }
        } catch {
            session=old;activeID=oldID;fingerprint=oldFingerprint;throw error
        }
        browserProfiles.stopAccess()
        if let old {
            if rememberActive {parked[oldID]=old} else {fillCache[oldID]=nil}
        }
        sessionFile=file;next.withHandle{kk_relocate($0,file.path)};catalog.remember(file,for:id)
        loginFile = UserDefaults.standard.url(forKey: loginFilePreference)
        rememberActive=cached != nil
        prompt?.invalidate();prompt=nil;keyFileURL=nil;oauthCallback=nil
        importURL=(try? String(contentsOf:dir.appendingPathComponent("pending-kdbx"),encoding:.utf8)).map{URL(fileURLWithPath:$0)}
        #if !UI_TEST
        UserDefaults.standard.set(id,forKey:"selectedVault")
        #endif
        window?.title = "KeyKeep"
    }
    private func finishErasure() throws {
        browserProfiles.forgetVault(activeID)
        rememberActive=false
        prompt?.invalidate();prompt=nil;oauthCallback=nil;importURL=nil;keyFileURL=nil
        try fingerprint.disable()
        #if UI_TEST
        try Data().write(to:catalog.directory(activeID).appendingPathComponent("test-key-rotated"))
        let key=Data(repeating:72,count:32)
        #else
        UserDefaults.standard.removeObject(forKey:self.bioPreference)
        let status=SecItemDelete(deviceKeyQuery(activeID) as CFDictionary)
        guard status==errSecSuccess || status==errSecItemNotFound else {throw PlatformFailure()}
        let key=try deviceKey(for:catalog.file(activeID),account:activeID,replacing:true)
        #endif
        guard session?.withHandle({raw in key.withUnsafeBytes{kk_finish_erasure(raw,$0.bindMemory(to:UInt8.self).baseAddress)}})==true else {throw PlatformFailure()}
    }
    private lazy var autoLock = VaultAutoLock { [weak self] in
        guard let self else { return }
        if self.session?.withHandle({ kk_index_version($0) }) ?? 0 != 0 {
            self.lock()
        } else {
            self.forgetSessions()
            self.nativeAutofill.invalidateVault()
        }
    }
    @objc private func willSleep() { autoLock.willSleep() }
    @objc private func didWake() { autoLock.didWake() }
    @objc func focusChanged() {nativeAutofill.forgetRecent()}
    @objc func lock() {
        autoLock.stop()
        forgetSessions()
        lockCurrentWindow()
    }
    private func lockCurrentWindow() {
        promptOnPageLoad = false
        nativeAutofill.invalidateVault()
        browserProfiles.stopAccess()
        web?.isHidden = true
        guard let session = session else { return }
        prompt?.invalidate(); prompt = nil
        epoch += 1;fillCache.removeAll();attachmentFiles.removeAll()
        session.submit(["op":"lock"]){_ in}
        web.isHidden = true
        web.loadFileURL(index, allowingReadAccessTo: index.deletingLastPathComponent())
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {nativeAutofill.endRecording();lock()}
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        webView.isHidden = false
        #if UI_TEST
        guard !testStarted else { return }
        testStarted = true
        do {
            let test = try String(contentsOf: Bundle.main.resourceURL!.appendingPathComponent("smoke.js"), encoding:.utf8)
            webView.callAsyncJavaScript(test, arguments: ["improvementsTest":ProcessInfo.processInfo.environment["KEYKEEP_TEST_IMPROVEMENTS"]=="1","browserTest":ProcessInfo.processInfo.environment["KEYKEEP_TEST_SESSIONS"] == "1","domInput":ProcessInfo.processInfo.environment["KEYKEEP_TEST_DOM_INPUT"]=="1","traceProgress":ProcessInfo.processInfo.environment["KEYKEEP_TEST_TRACE"]=="1","menuBench":ProcessInfo.processInfo.environment["KEYKEEP_MENU_BENCH"]=="1","benchCount":Int(ProcessInfo.processInfo.environment["KEYKEEP_MCP_BENCH_COUNT"] ?? "") ?? 0,"externalTest":ProcessInfo.processInfo.environment["KEYKEEP_TEST_EXTERNAL"] == "1","testAddFile":ProcessInfo.processInfo.environment["KEYKEEP_TEST_ADD_KK"] == "1","startupImport":importURL != nil,"checkFinder":ProcessInfo.processInfo.environment["KEYKEEP_TEST_FINDER"] == "1"], in: nil, in: .page) { result in
                if let root = self.testRoot { try? FileManager.default.removeItem(at: root) }
                switch result {
                case .success(let value):
                    print(value)
                    webView.takeSnapshot(with: nil) { image, _ in
                        guard let tiff = image?.tiffRepresentation,
                              let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) else { exit(1) }
                        let destination = Bundle.main.bundleURL.deletingLastPathComponent().appendingPathComponent("window.png")
                        do { try png.write(to: destination); exit(0) } catch { exit(1) }
                    }
                case .failure(let error):
                    let info = (error as NSError).userInfo
                    print(info["WKJavaScriptExceptionMessage"] as? String ?? error.localizedDescription)
                    exit(1)
                }
            }
        } catch { exit(1) }
        #endif
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(action.targetFrame?.isMainFrame == true && action.request.url?.standardizedFileURL == index.standardizedFileURL ? .allow : .cancel)
    }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, message.frameInfo.request.url?.standardizedFileURL == index.standardizedFileURL,
              let payload = message.body as? String,
              let args = try? JSONSerialization.jsonObject(with: Data(payload.utf8)) as? [String:Any],
              let op = args["op"] as? String else {
            replyHandler(nil,"Недоступно"); return
        }
        #if UI_TEST
        if op=="testRecorderKey",let window=web.window{
            let cancel=args["escape"] as? Bool==true
            let event=NSEvent.keyEvent(with:.keyDown,location:.zero,modifierFlags:cancel ? [] : [.control,.option,.shift],
                timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:window.windowNumber,context:nil,
                characters:cancel ? "\u{1b}" : "ж",charactersIgnoringModifiers:cancel ? "\u{1b}" : "ж",
                isARepeat:false,keyCode:UInt16(cancel ? kVK_Escape : kVK_ANSI_P))
            if let event{NSApp.postEvent(event,atStart:false)}
            replyHandler("{\"value\":true}",nil);return
        }
        if op=="testStep" {
            testProgress?.cancel()
            let step=args["step"] as? String ?? "?"
            if ProcessInfo.processInfo.environment["KEYKEEP_TEST_TRACE"]=="1"{FileHandle.standardError.write(Data((step+"\n").utf8))}
            let timeout=DispatchWorkItem{
                if let root=self.testRoot{try? FileManager.default.removeItem(at:root)}
                print("UI test timeout: "+step);exit(1)
            }
            testProgress=timeout;DispatchQueue.main.asyncAfter(deadline:.now()+60,execute:timeout)
            replyHandler("{\"value\":true}",nil);return
        }
        #endif
        guard !args.keys.contains(where:{$0.hasPrefix("_")}),op != "recordAutofillUsage",op != "attachmentContent" else{replyHandler(nil,"Недоступно");return}
        if ["lock","lockAll"].contains(op){nativeAutofill.invalidateVault();epoch += 1;fillCache.removeAll();attachmentFiles.removeAll()}
        let generation=epoch
        let process = { [weak self] in
            guard let self,self.epoch==generation else{replyHandler(nil,"Сеанс изменился");return}
            self.handleRequest(op,args,generation:generation){object in
                let data=try? JSONSerialization.data(withJSONObject:object)
                replyHandler(data.flatMap{String(data:$0,encoding:.utf8)},nil)
            }
        }
        if busy{delayed.append(process)}else{process()}
    }

    private func handleRequest(_ op:String,_ args:[String:Any],generation:Int,reply:@escaping ([String:Any])->Void){
        if ["save","unlock","bioUnlock","create","createFromFile","readDatabase","writeDatabase","changePin","vaultLocation","mcpPoll","mcpDecide","diskPoll","restoreRevision","gesture","undoGesture","restoreDeleted","deleteEntry","addFolder","editFolder","deleteFolder","moveItem","renameEntry","eraseVault"].contains(op){refreshLocation()}
        func background(_ request:[String:Any],committed: (() -> Void)? = nil,_ done:@escaping ([String:Any])->Void){
            guard self.epoch==generation else{reply(["error":"Сеанс изменился"]);return}
            if busy{delayed.append{background(request,committed:committed,done)};return}
            guard let worker=session else{reply(["error":"Нет сеанса"]);return}
            busy=true
            var nativeRequest=request
            let unlocking = request["op"] as? String == "unlock"
            let selectedFile = loginFile
            if unlocking, let selectedFile { nativeRequest["_keyPath"] = selectedFile.path }
            worker.submit(nativeRequest){ result in
                self.busy=false
                if self.session===worker && result.changed{self.refreshLocation()}
                if result.response["error"] == nil && self.session === worker && self.epoch == generation &&
                   ["unlock","create","createFromKdbx"].contains(request["op"] as? String ?? "") {
                    self.rememberActive = true
                }
                if unlocking && result.response["error"] == nil && self.session === worker && self.epoch == generation {
                    UserDefaults.standard.set(selectedFile, forKey:self.loginFilePreference)
                    UserDefaults.standard.set(selectedFile != nil && (request["pin"] as? String) == "", forKey:self.fileOnlyPreference)
                }
                if result.response["error"]==nil{committed?()}
                if self.epoch==generation && self.session===worker{done(result.response)}
                else{reply(["error":"Сеанс изменился"])}
                while !self.busy && !self.delayed.isEmpty{self.delayed.removeFirst()()}
                if self.waitingToQuit && !self.busy && self.delayed.isEmpty{
                    self.waitingToQuit=false;NSApp.reply(toApplicationShouldTerminate:true)
                }
            }
        }
        func core(_ args: [String:Any]) -> [String:Any] {
            guard let outcome=session?.call(args) else{return ["error":"Нет сеанса"]}
            if outcome.changed{refreshLocation()}
            let result=outcome.response
            return args["op"] as? String=="mcpStart" ? rememberMcp(result) : result
        }
        func rememberMcp(_ result:[String:Any])->[String:Any]{
            #if !UI_TEST
            if result["error"]==nil,let token=core(["op":"mcpLocalCredential"])["value"] as? String,!CodexConnection.remember(token){
                return ["error":"Не удалось сохранить подключение Codex в связке ключей"]
            }
            #endif
            return result
        }
        if ["mcpStop","mcpRotate"].contains(op){browserProfiles.revokeHandles()}
        if op=="mcpPoll" || op.hasPrefix("browser") {
            guard args["vaultContext"] as? String == activeID,
                  (core(["op":"status"])["value"] as? [String:Any])?["open"] as? Bool==true
            else {reply(["error":"Откройте хранилище"]);return}
            func dispatchBrowser(_ poll:[String:Any]){
                var action=op, entryID=args["id"] as? String ?? "", requestKey:String?,link:String?
                if op=="mcpPoll" {
                    guard let job=poll["value"] as? [String:Any],let tool=job["browserTool"] as? String else {reply(poll);return}
                    link=job["link"] as? String;action=tool;requestKey=job["key"] as? String;entryID=job["id"] as? String ?? ""
                    if ["close_session","get_session_page","follow_session_link","list_avito_ads"].contains(tool){entryID=browserProfiles.entry(handle:job["sessionId"] as? String ?? "") ?? ""}
                }
                let vault=activeID, requestSession=session
                func finish(_ response:[String:Any]){
                    if let key=requestKey {
                        guard self.epoch==generation,self.activeID==vault,self.session===requestSession else{reply(["value":false]);return}
                        var decision:[String:Any]=["op":"mcpBrowserResult","key":key]
                        decision["error"]=response["error"];decision["result"]=response["value"]
                        reply(core(decision))
                    }else{reply(response)}
                }
                let saved=browserProfiles.bindings(vault)
                if action=="list_sessions" {
                    let entries=core(["op":"browserSites"])["value"] as? [[String:Any]] ?? []
                    let sessions=entries.compactMap{ item -> [String:String]? in
                        guard let id=item["id"] as? String,let b=saved[id],b.mcp,
                              BrowserProfiles.origin(item["website"] as? String ?? "")==b.origin else{return nil}
                        return ["id":id,"title":item["title"] as? String ?? "","origin":b.origin,"profile":b.name,"status":browserProfiles.status(b),"login":b.needsLogin==true ? "requires_login":b.checked==nil ? "unknown":"user_confirmed","lastChecked":b.checked.map{ISO8601DateFormatter().string(from:$0)} ?? ""]
                    }
                    finish(["value":["sessions":sessions]]);return
                }
                guard let entry=core(["op":"browserSite","id":entryID])["value"] as? [String:Any],
                      let site=entry["website"] as? String,let origin=BrowserProfiles.origin(site) else{finish(["error":"Сохраните адрес сайта с https:// или http://"]);return}
                let binding=saved[entryID].flatMap{$0.origin==origin ? $0:nil}
                do {
                    switch action {
                    case "browserStatus":
                        finish(["value":["origin":origin,"name":binding?.name ?? "","mcp":binding?.mcp ?? false,"profile":binding?.profile ?? "","status":binding.map(browserProfiles.status) ?? "","needsLogin":binding?.needsLogin==true,"checked":binding?.checked.map{ISO8601DateFormatter().string(from:$0)} ?? ""]])
                    case "browserBind":
                        let key=binding?.profile ?? browserProfiles.managedID(entry:entryID,origin:origin,vault:vault)
                        var selected=BrowserProfiles.Binding(origin:origin,profile:key,name:"KeyKeep",mcp:args["mcp"] as? Bool==true)
                        if let b=binding {
                            if b.profile==selected.profile {selected.checked=b.checked;selected.needsLogin=b.needsLogin}
                            else{browserProfiles.detach(b)}
                        }
                        try browserProfiles.save(selected,id:entryID,vault:vault);finish(["value":true])
                    case "browserMark":
                        guard var b=binding else{throw PlatformFailure()}
                        b.checked=Date();b.needsLogin=args["needsLogin"] as? Bool==true
                        try browserProfiles.save(b,id:entryID,vault:vault);finish(["value":true])
                    case "browserEraseManaged":
                        guard let b=binding,b.profile.hasPrefix("keep:"),args["confirmed"] as? Bool==true else{throw PlatformFailure()}
                        browserProfiles.eraseManaged(b){err in
                            guard err==nil else{finish(["error":"Не удалось очистить профиль"]);return}
                            if self.browserProfiles.bindings(vault)[entryID]?.profile==b.profile{
                                do{try self.browserProfiles.save(nil,id:entryID,vault:vault)}catch{finish(["error":"Не удалось удалить привязку"]);return}
                            }
                            finish(["value":true])
                        }
                    case "browserUnbind":
                        if let b=binding{browserProfiles.detach(b)}
                        try browserProfiles.save(nil,id:entryID,vault:vault);finish(["value":true])
                    case "close_session":
                        browserProfiles.revoke(entry:entryID);finish(["value":["status":"closed"]])
                    case "browserProbe":
                        guard let b=binding else{throw PlatformFailure()}
                        browserProfiles.summary(b){data in finish(data.map{["value":$0]} ?? ["error":"Сначала откройте сайт из записи и дождитесь загрузки"]) }
                    case "follow_session_link","list_avito_ads":
                        guard let b=binding,b.mcp else{throw PlatformFailure()}
                        browserProfiles.readSite(b,action:action,link:link ?? ""){data in
                            guard let data else{finish(["error":"Страница недоступна"]);return}
                            if let error=data["error"]{finish(["error":error])}else{finish(["value":data])}
                        }
                    case "get_session_page":
                        guard let b=binding,b.mcp else{finish(["error":"Разрешите доступ в карточке записи"]);return}
                        if b.needsLogin==true{finish(["value":["status":"requires_login"]]);return}
                        browserProfiles.summary(b){data in
                            finish(data.map{["value":$0]} ?? ["error":"Откройте сессию и дождитесь загрузки сайта"])
                        }
                    case "browserOpen","open_session":
                        guard let b=binding,action != "open_session" || b.mcp else{finish(["error":"Разрешите доступ в карточке записи"]);return}
                        if action=="open_session" && b.needsLogin==true{finish(["value":["status":"requires_login","profile":b.name]]);return}
                        browserProfiles.open(b,website:site){ok in
                            guard ok else{finish(["error":"Профиль недоступен. Откройте подключённый браузер."]);return}
                            var result=["status":"opened","profile":b.name]
                            if action=="open_session" {
                                guard self.epoch==generation,self.activeID==vault,self.session===requestSession,
                                      self.browserProfiles.bindings(vault)[entryID]?.mcp==true else{finish(["error":"Доступ отозван"]);return}
                                result["sessionId"]=self.browserProfiles.grant(entry:entryID)
                            }
                            finish(["value":result])
                        }
                    default: throw PlatformFailure()
                    }
                }catch{finish(["error":"Профиль браузера недоступен"])}
            }
            if op=="mcpPoll"{background(args,dispatchBrowser)}else{dispatchBrowser([:])}
            return
        }
        if op=="consumeCloudReturn"{reply(["value":["returned":diskReturned,"message":diskAccount.message]]);diskReturned=false;return}
        if op=="mergeCloudCopies"{reply(["error":"Недоступно"]);return}
        if op=="cloudLibrary"{
            diskLibrary.handle(args,catalog:catalog,account:diskAccount,worker:{ $0==self.activeID ? self.session : self.parked[$0] },reply:reply)
            return
        }
        if ["accountStatus","accountSave","accountConnect","accountDisconnect"].contains(op) {
            do {
                switch op {
                case "accountSave","accountConnect": try diskAccount.configure(args["client"] as? String ?? "",connect:op=="accountConnect")
                case "accountDisconnect": try diskAccount.disconnect()
                default: break
                }
                reply(["value":try diskAccount.status()])
            } catch {reply(["error":error.localizedDescription])}
            return
        }
        if activeID == VaultCatalog.empty && ["create","createFromFile","createFromKdbx"].contains(op) {reply(["error":"Выберите имя и расположение файла"]);return}
        if let origin=args["vaultContext"] as? String, origin != activeID {reply(["error":"Выбрано другое хранилище"]);return}
        if op=="mcpWait" || op=="diskWait" {
            guard let signal=session?.withHandle({op=="diskWait" ? kk_disk_signal($0) : kk_mcp_signal($0)}) ?? nil else {reply(["value":false]);return}
            let address=UInt(bitPattern:signal)
            DispatchQueue.global(qos:.userInitiated).async {
                if op=="diskWait"{kk_wait_disk(UnsafeMutableRawPointer(bitPattern:address))}
                else{kk_wait_signal(UnsafeMutableRawPointer(bitPattern:address))}
                DispatchQueue.main.async {reply(self.epoch==generation ? ["value":true]:["error":"Сеанс изменился"])}
            }
            return
        }
        if op=="bindApplication" {
            guard let id=args["id"] as? String, core(["op":"browserSite","id":id])["error"]==nil else {reply(["error":"Откройте запись"]);return}
            let panel=NSOpenPanel();panel.allowedContentTypes=[.applicationBundle];panel.directoryURL=URL(fileURLWithPath:"/Applications");panel.prompt="Связать"
            guard panel.runModal() == .OK, let url=panel.url,let bundle=Bundle(url:url)?.bundleIdentifier else {reply(["value":false]);return}
            let key="autofillApps."+bundle
            var ids=UserDefaults.standard.stringArray(forKey:key) ?? []
            let ref=activeID+"/"+id
            if !ids.contains(ref){ids.append(ref);UserDefaults.standard.set(ids,forKey:key)}
            reply(["value":true]);return
        }
        if op=="cancelShortcutRecording"{nativeAutofill.endRecording();reply(["value":true]);return}
        if op=="recordShortcut"{
            guard let window=web.window else{reply(["value":NSNull()]);return}
            nativeAutofill.record(in:window){choice in
                if let choice{reply(["value":choice])}else{reply(["value":NSNull()])}
            }
            return
        }
        if op=="resumeQuickFill" {
            autoLock.unlocked()
            let pending=resumeFill;resumeFill=nil
            reply(["value":true])
            if let pending,NSApp.isActive,Date().timeIntervalSince(pending.date)<90 {pending.action()}
            return
        }
        if op == "autoLockSettings" {
            let minutes = args["minutes"] as? Int
            if args["minutes"] != nil && (minutes ?? 0) < 1 {
                reply(["error":"Введите целое число минут больше нуля"]); return
            }
            if args["enabled"] != nil || minutes != nil {
                autoLock.configure(enabled: args["enabled"] as? Bool, minutes: minutes)
            }
            reply(["value":["enabled":autoLock.enabled, "minutes":autoLock.minutes]])
            return
        }
        if op=="autofillSettings" {nativeAutofill.settings(args,reply:reply);return}
        if op=="motionStyles" {
            let defaults=UserDefaults.standard
            let key="motionStyles"
            let groups=["folder","swipe","copy"]
            var styles=defaults.dictionary(forKey:key) as? [String:String] ?? [:]
            if let group=args["group"] as? String, let style=args["style"] as? String,
               groups.contains(group),style.count<=24,!style.isEmpty {
                styles[group]=style
                defaults.set(styles,forKey:key)
            }
            reply(["value":styles]);return
        }
        if op=="metalPreference" {
            let defaults=UserDefaults.standard
            if let level=args["level"] as? String, ["off","minimal","standard","extended"].contains(level){defaults.set(level,forKey:"metalIntensity")}
            let level = defaults.string(forKey:"metalIntensity") ?? "standard"
            reply(["value":level])
            return
        }
        if op=="collapsedFolders" {
            let key="collapsedFolders."+activeID
            if let ids=args["ids"] as? [String] {UserDefaults.standard.set(ids,forKey:key)}
            reply(["value":UserDefaults.standard.stringArray(forKey:key) ?? []]);return
        }
        if op=="mcpPreference" {
            if let enabled=args["enabled"] as? Bool {
                let state=core(["op":"status"])["value"] as? [String:Any]
                if state?["open"] as? Bool == true {
                    let result=core(["op":enabled ? "mcpStart":"mcpStop"])
                    if result["error"] != nil {reply(result);return}
                }
                mcpEnabled=enabled
            }
            reply(["value":mcpEnabled]);return
        }
        if op=="trashList" || op=="trashRestore" {
            do {
                let trash=VaultTrash(catalog:catalog)
                if op=="trashList" {reply(["value":try trash.items()])}
                else {
                    guard let token=args["id"] as? String else {throw PlatformFailure()}
                    let id=try trash.restore(token)
                    reply(["value":id])
                }
            } catch {reply(["error":"Не удалось восстановить базу. Проверьте Корзину и свободно ли прежнее расположение файла."])}
            return
        }
        if op=="vaultRename" {
            do {
                guard let id=args["id"] as? String, let name=args["name"] as? String else {throw PlatformFailure()}
                try catalog.rename(id,to:name);fillCache[id]=nil
                reply(["value":NSNull()])
            } catch {reply(["error":"Не удалось сохранить название хранилища"])}
            return
        }
        if op=="vaultLocation" {
            let file=try? catalog.file(activeID)
            let created=(try? catalog.directory(activeID)).map{FileManager.default.fileExists(atPath:$0.appendingPathComponent("vault.created").path)} ?? false
            reply(["value":["path":file?.path ?? "","missing":created && !(file.map{FileManager.default.fileExists(atPath:$0.path)} ?? false)]]);return
        }
        if op=="vaultDestination" {
            do{
                guard importURL != nil,(core(["op":"status"])["value"] as? [String:Any])?["exists"] as? Bool == false else{throw PlatformFailure()}
                let old=try catalog.file(activeID),panel=NSSavePanel()
                panel.title="Расположение хранилища";panel.directoryURL=old.deletingLastPathComponent()
                panel.nameFieldStringValue=old.lastPathComponent;panel.allowedContentTypes=["kdbx"].compactMap{UTType(filenameExtension:$0)}
                guard panel.runModal() == .OK,let url=panel.url else{reply(["value":false]);return}
                try catalog.moveDraft(activeID,to:url);session?.withHandle{kk_relocate($0,url.path)};sessionFile=url
                UserDefaults.standard.set(url.deletingLastPathComponent(),forKey:"vaultSaveDirectory")
                reply(["value":true])
            }catch{reply(["error":"Выберите доступную папку и свободное имя файла."])}
            return
        }
        if op=="vaultRelink" {
            let panel=NSOpenPanel();panel.title="Указать файл хранилища";panel.allowedContentTypes=["kdbx"].compactMap{UTType(filenameExtension:$0)}
            guard panel.runModal() == .OK,let file=panel.url else{reply(["value":false]);return}
            do{try catalog.relink(file,id:activeID);refreshLocation();reply(["value":true])}
            catch{reply(["error":"Выберите исходный файл этого хранилища."])}
            return
        }
        if op=="vaultRevealFile" {
            do {
                let file=try catalog.file(activeID)
                let dir=file.deletingLastPathComponent()
                if FileManager.default.fileExists(atPath:file.path) {
                    guard NSWorkspace.shared.selectFile(file.path,inFileViewerRootedAtPath:"") else {throw PlatformFailure()}
                } else if !NSWorkspace.shared.open(dir) {throw PlatformFailure()}
                reply(["value":NSNull()])
            } catch {reply(["error":"Не удалось показать хранилище в Finder"])}
            return
        }
        if op=="vaultIncoming" {reply(["value":!incomingFiles.isEmpty]);return}
        if ["vaultCatalog","vaultSelect","vaultNew","vaultAddFile","vaultBackup","vaultTrash"].contains(op) {
            if op == "vaultSelect" || (op == "vaultTrash" && args["id"] as? String == activeID) {
                let readiness=core(["op":"suspendServices"])
                if readiness["error"] != nil {reply(readiness);return}
            }
            func applySelection(_ source:URL?) {
                do {
                    if let file=source {
                        guard file.pathExtension.lowercased()=="kdbx" else {throw PlatformFailure()}
                        let current=try catalog.file(activeID).resolvingSymlinksInPath().standardizedFileURL
                        if file.resolvingSymlinksInPath().standardizedFileURL==current {
                            reply(["value":["cancelled":true]]);return
                        }
                        try attachVault(file) {
                            if let message=core(["op":"suspendServices"])["error"] as? String {
                                throw NSError(domain:"KeyKeep.Add",code:3,userInfo:[NSLocalizedDescriptionKey:message])
                            }
                        }
                    } else if op == "vaultNew" || op == "vaultAddFile" {
                        let suggested=source?.deletingPathExtension().lastPathComponent ?? (args["name"] as? String).map { ($0 as NSString).lastPathComponent } ?? "Новое хранилище"
                        let folder:URL
                        #if UI_TEST
                        folder=catalog.base.appendingPathComponent("Downloads")
                        try FileManager.default.createDirectory(at:folder,withIntermediateDirectories:true)
                        #else
                        let last=UserDefaults.standard.url(forKey:"vaultSaveDirectory")
                        folder=last.flatMap{FileManager.default.isWritableFile(atPath:$0.path) ? $0:nil} ?? FileManager.default.urls(for:.documentDirectory,in:.userDomainMask)[0]
                        #endif
                        let url:URL
                        do {
                            #if UI_TEST
                            url=folder.appendingPathComponent((args["initial"] as? Bool == true ? "Основное":"Проверка")+".kdbx")
                            #else
                            let panel=NSSavePanel();panel.title="Новое хранилище";panel.prompt="Выбрать";panel.directoryURL=folder
                            panel.nameFieldStringValue=try catalog.suggestedFile(name:suggested,in:folder).lastPathComponent
                            panel.allowedContentTypes=[UTType(filenameExtension:"kdbx") ?? .data];panel.isExtensionHidden=false
                            guard panel.runModal() == .OK,let chosen=panel.url else{reply(["value":["cancelled":true]]);return}
                            url=chosen
                            #endif
                        }
                        guard !FileManager.default.fileExists(atPath:url.path) else {reply(["error":"Файл уже существует. Выберите другое имя."]);return}
                        let readiness=core(["op":"suspendServices"])
                        if readiness["error"] != nil {reply(readiness);return}
                        let id=try catalog.create(at:url)
                        do {
                            try activateVault(id)
                        } catch {
                            if let dir=try? catalog.directory(id){try? FileManager.default.removeItem(at:dir)}
                            throw error
                        }
                        UserDefaults.standard.set(url.deletingLastPathComponent(),forKey:"vaultSaveDirectory")
                        importURL=source;keyFileURL=nil
                    } else if op != "vaultCatalog" {
                        guard let id=args["id"] as? String,
                              try catalog.items().contains(where:{$0["id"]==id}) else {throw PlatformFailure()}
                        if op == "vaultSelect" {try activateVault(id)}
                        else {
                            guard args["confirmed"] as? Bool == true else {throw PlatformFailure()}
                            let dir=try catalog.directory(id)
                            let file=try catalog.file(id)
                            let needsLock = id != activeID && parked[id] == nil
                            let lock = needsLock ? kk_new_at(file.path,dir.appendingPathComponent("vault.kdbx").path) : nil
                            guard !needsLock || lock != nil else {throw PlatformFailure()}
                            defer { if let lock {kk_close(lock)} }
                            if args["listOnly"] as? Bool == true {
                                try Data().write(to:dir.appendingPathComponent("detached"),options:.atomic)
                            } else {
                                var targets=[dir]
                                if file != dir.appendingPathComponent("vault.kdbx"), FileManager.default.fileExists(atPath:file.path){targets.insert(file,at:0)}
                                guard let name=try catalog.items().first(where:{$0["id"]==id})?["name"] else {throw PlatformFailure()}
                                try VaultTrash(catalog:catalog).remove(id,name:name,targets:targets)
                            }
                            parked[id]=nil;fillCache[id]=nil
                            if activeID==id {
                                rememberActive=false;session=nil
                                try activateVault(try catalog.items().first?["id"] ?? VaultCatalog.empty)
                            }
                        }
                    }
                    reply(["value":["items":try catalog.items(),"active":activeID,"remembered":rememberActive,"file":try catalog.file(activeID).path]])
                } catch let error as NSError where error.domain=="KeyKeep.Add" {reply(["error":error.localizedDescription])
                } catch {reply(["error":op=="vaultNew" ? "Выберите свободное имя файла и доступную для записи папку" : "Не удалось открыть или переместить хранилище. Проверьте доступ и закройте другие окна KeyKeep."])}
            }
            if op=="vaultBackup" {
                guard let id=args["id"] as? String,(try? catalog.items())?.contains(where:{$0["id"]==id})==true,
                      let dir=try? catalog.directory(id) else {reply(["error":"Хранилище отсутствует"]);return}
                let menu=NSPopUpButton()
                var files=[URL]()
                for (name,label) in [("vault.before-import.kdbx","Перед импортом"),("vault.before-restore.kdbx","Перед синхронизацией")] {
                    let file=dir.appendingPathComponent(name)
                    if let date=try? file.resourceValues(forKeys:[.contentModificationDateKey]).contentModificationDate {
                        files.append(file);menu.addItem(withTitle:label+" · "+date.formatted(date:.abbreviated,time:.shortened))
                    }
                }
                guard !files.isEmpty else {reply(["error":"У хранилища пока нет резервных копий"]);return}
                #if !UI_TEST
                let panel=NSAlert();panel.messageText="Открыть резервную копию отдельно?"
                panel.accessoryView=menu;panel.addButton(withTitle:"Открыть копию");panel.addButton(withTitle:"Отмена")
                guard panel.runModal() == .alertFirstButtonReturn else {reply(["value":["cancelled":true]]);return}
                #endif
                do {
                    let dest=try catalog.suggestedFile(name:"Восстановлено "+catalog.file(id).deletingPathExtension().lastPathComponent,in:catalog.file(id).deletingLastPathComponent(),ext:files[menu.indexOfSelectedItem].pathExtension)
                    try FileManager.default.copyItem(at:files[menu.indexOfSelectedItem],to:dest)
                    guard setxattr(dest.path,"com.max.keykeep.profile",id,id.utf8.count,0,0)==0 else {try? FileManager.default.removeItem(at:dest);throw PlatformFailure()}
                    applySelection(dest)
                } catch {reply(["error":"Не удалось открыть копию отдельно"])}
                return
            }
            if op != "vaultAddFile" {applySelection(nil);return}
            if args["incoming"] as? Bool == true {
                guard !incomingFiles.isEmpty else {reply(["value":["cancelled":true]]);return}
                applySelection(incomingFiles.removeFirst())
                return
            }
            #if UI_TEST
            if ProcessInfo.processInfo.environment["KEYKEEP_TEST_PICKER"] != "1" {
                if let path=ProcessInfo.processInfo.environment["KEYKEEP_TEST_KDBX"] {applySelection(URL(fileURLWithPath:path));return}
                let copy=catalog.base.appendingPathComponent("Копия.kdbx")
                do {
                    if !FileManager.default.fileExists(atPath:copy.path){try FileManager.default.copyItem(at:catalog.file(activeID),to:copy)}
                    applySelection(copy)
                } catch {reply(["error":error.localizedDescription])}
                return
            }
            #endif
            let picker=NSOpenPanel()
            picker.title="Добавить хранилище"
            picker.prompt="Добавить"
            picker.canChooseDirectories=false
            picker.allowedContentTypes=["kdbx"].compactMap{UTType(filenameExtension:$0)}
            let origin=activeID
            picker.beginSheetModal(for:window){response in
                guard response == .OK,let selected=picker.url,self.activeID==origin else {reply(["value":["cancelled":true]]);return}
                applySelection(selected)
            }
            #if UI_TEST
            DispatchQueue.main.asyncAfter(deadline:.now()+0.5) {
                guard self.window.attachedSheet === picker && picker.isVisible else {print("File picker did not appear");exit(1)}
                print("PASS native vault file picker presented")
                picker.cancel(nil)
            }
            #endif
            return
        }
        #if UI_TEST
        if op=="testResumeImport" {
            let id=activeID
            do {try activateVault(VaultCatalog.empty);try activateVault(id);reply(["value":true])}
            catch {reply(["error":"Не удалось возобновить импорт"])}
            return
        }
        if op=="testDropVault" {
            do{
                let file=catalog.base.appendingPathComponent("Копия.kdbx")
                if !FileManager.default.fileExists(atPath:file.path){
                    guard args["mustExist"] as? Bool != true else{throw PlatformFailure()}
                    try FileManager.default.copyItem(at:catalog.file(activeID),to:file)
                }
                let board=NSPasteboard.withUniqueName()
                defer{board.releaseGlobally()}
                guard board.writeObjects([file as NSURL]),(web as? VaultWebView)?.acceptFiles(board)==true else{throw PlatformFailure()}
                reply(["value":true])
            }catch{reply(["error":"test drop failed"])}
            return
        }
        if op=="testMoveFile" {
            do{
                let old=try catalog.file(activeID)
                let moved=old.deletingLastPathComponent().appendingPathComponent("Перемещённое").appendingPathExtension(old.pathExtension)
                try FileManager.default.moveItem(at:old,to:moved)
                refreshLocation();reply(["value":try catalog.file(activeID).path])
            }catch{reply(["error":"test move failed"])}
            return
        }
        if op == "testPointer" {
            guard let x=args["x"] as? Double, let y=args["y"] as? Double,
                  web.bounds.contains(NSPoint(x:x,y:y)) else {reply(["error":"Invalid test point"]);return}
            let point=web.convert(NSPoint(x:x,y:web.isFlipped ? y : web.bounds.height-y),to:nil)
            let right=args["right"] as? Bool == true
            for type:NSEvent.EventType in (right ? [.rightMouseDown,.rightMouseUp] : [.leftMouseDown,.leftMouseUp]) {
                if let event=NSEvent.mouseEvent(with:type,location:point,modifierFlags:[],timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:window.windowNumber,context:nil,eventNumber:0,clickCount:1,pressure:1) {
                    window.sendEvent(event)
                }
            }
            reply(["value":true]);return
        }
        if op=="testLoginForm" {
            let column=browserProfiles.columns.arrangedSubviews.last as? NSStackView
            guard let page=column?.arrangedSubviews.last as? WKWebView else{reply(["value":false]);return}
            if args["load"] as? Bool==true {
                page.loadHTMLString("<form><input autocomplete=username><input type=password></form>",baseURL:URL(string:"https://example.invalid/"))
                reply(["value":true])
            }else{
                page.evaluateJavaScript("document.readyState==='complete' && document.querySelectorAll('form input').length===2 && Array.from(document.querySelectorAll('form input')).every(i=>i.value==='')"){value,_ in reply(["value":value as? Bool == true])}
            }
            return
        }
        if op=="testReturnFromWebsite" {
            let columns = browserProfiles.columns
            let embedded = columns.arrangedSubviews.count == 2 && columns.window === window && web.window === window
            browserProfiles.closeColumn()
            reply(["value":embedded && columns.arrangedSubviews.count == 1 && columns.arrangedSubviews.first === web]);return
        }
        if op=="testCopiedFixture" {
            let expected=args["text"] as? String
            let concealed=testClipboard.types?.contains(NSPasteboard.PasteboardType("org.nspasteboard.ConcealedType")) == true
            reply(["value":expected != nil && testClipboard.string(forType:.string)==expected && concealed==(args["protected"] as? Bool)]);return
        }
        if op=="testResponsiveUnlock" {
            var responded=false
            background(["op":"unlock","pin":"7"]){result in
                reply(result["error"]==nil ? ["value":responded]:result)
            }
            DispatchQueue.main.asyncAfter(deadline:.now()+0.010){responded=true}
            return
        }
        if op=="testMenuLatency" {
            nativeAutofill.accounts={self.fillAccounts(origin:$0)}
            reply(["value":nativeAutofill.measureMenu()]);return
        }
        if op=="testCopiedConnection" {
            let expected="codex mcp add keykeep -- /Applications/KeyKeep.app/Contents/MacOS/KeyKeep --mcp-stdio"
            reply(["value":testClipboard.string(forType:.string)==expected]);return
        }
        if op == "testTouchPreflight" {
            reply(["value": ProcessInfo.processInfo.environment["KEYKEEP_TOUCH_PREFLIGHT"] == "1"]);return
        }
        if op == "testMcpPost" {
            guard let token=args["token"] as? String, let rpc=args["rpc"] as? [String:Any] else {reply(["error":"Invalid fixture"]);return}
            var request=URLRequest(url:URL(string:"http://127.0.0.1:18766/mcp")!)
            request.httpMethod="POST"
            request.setValue("Bearer "+token,forHTTPHeaderField:"Authorization")
            request.setValue("application/json",forHTTPHeaderField:"Content-Type")
            request.httpBody=try? JSONSerialization.data(withJSONObject:rpc)
            URLSession.shared.dataTask(with:request){ data, _, _ in
                DispatchQueue.main.async {
                    guard let data, let body=try? JSONSerialization.jsonObject(with:data) else {reply(["error":"Invalid MCP response"]);return}
                    reply(["value":body])
                }
            }.resume()
            return
        }
        #endif
        if op == "beginErase" {reply(["error":"Недоступно"]);return}
        if op == "eraseVault" {
            var request=args
            request["op"]="beginErase"
            let result=core(request)
            if result["error"] != nil {reply(result);return}
            do {try finishErasure();reply(["value":NSNull()])}
            catch {reply(["error":"Откройте KeyKeep повторно для завершения удаления"])}
            return
        }
        if op == "diskConnect" {
            let result=core(["op":"diskAuthorize"])
            guard let raw=result["value"] as? String, let url=URL(string:raw),url.scheme=="https",url.host=="oauth.yandex.ru" else {reply(result);return}
            reply(NSWorkspace.shared.open(url) ? ["value":NSNull()] : ["error":"Не удалось открыть браузер"]);return
        }
        if op == "consumeOAuth" {
            let state=core(["op":"status"])["value"] as? [String:Any]
            guard state?["open"] as? Bool == true,let raw=oauthCallback else {reply(["value":false]);return}
            oauthCallback=nil
            let result=core(["op":"diskCallback","callback":raw]);reply(result["error"]==nil ? ["value":true] : result);return
        }
        if op == "openConnection" {
            guard args["vaultContext"] as? String == activeID, let id=args["id"] as? String,
                  let address=args["url"] as? String,
                  let login=core(["op":"connectionLogin","id":id,"url":address])["value"] as? String
            else {reply(["error":"Откройте запись и сохраните адрес"]);return}
            if let origin=BrowserProfiles.origin(address){
                let profile=browserProfiles.managedID(entry:id,origin:origin,vault:activeID)
                let binding=BrowserProfiles.Binding(origin:origin,profile:profile,name:"KeyKeep",mcp:false)
                if browserProfiles.bindings(activeID)[id]==nil,
                   core(["op":"browserSite","id":id])["value"].flatMap({$0 as? [String:Any]})?["website"] as? String == address {
                    do{try browserProfiles.save(binding,id:id,vault:activeID)}
                    catch{reply(["error":"Не удалось сохранить профиль сайта"]);return}
                }
                browserProfiles.open(binding,website:address){ok in reply(ok ? ["value":true]:["error":"Не удалось открыть сайт"])}
            }else{
                let ok=browserProfiles.openTerminal(address:address,login:login,entry:id)
                reply(ok ? ["value":true]:["error":"Проверьте адрес подключения и имя пользователя"])
            }
            return
        }
        if op == "openWebsite" {
            let state=core(["op":"status"])["value"] as? [String:Any]
            guard state?["open"] as? Bool == true else {reply(["error":"Хранилище заблокировано"]);return}
            guard let raw=args["url"] as? String, let url=URL(string:raw),
                  ["https","http"].contains(url.scheme ?? ""), !(url.host ?? "").isEmpty,
                  url.user==nil, url.password==nil else {reply(["error":"Некорректный адрес сайта"]);return}
            if let id=args["id"] as? String, !id.isEmpty,
               args["vaultContext"] as? String == activeID,
               let record=core(["op":"browserSite","id":id])["value"] as? [String:Any],
               let origin=BrowserProfiles.origin(raw),
               BrowserProfiles.origin(record["website"] as? String ?? "") == origin {
                let saved=browserProfiles.bindings(activeID)[id]
                let binding:BrowserProfiles.Binding
                if let saved, saved.origin == origin {
                    binding=saved
                } else {
                    binding = .init(origin:origin,profile:browserProfiles.managedID(entry:id,origin:origin,vault:activeID),name:"KeyKeep",mcp:false)
                    do {try browserProfiles.save(binding,id:id,vault:activeID)}
                    catch {reply(["error":"Не удалось сохранить профиль"]);return}
                }
                browserProfiles.open(binding,website:raw){ok in
                    reply(ok ? ["value":NSNull()] : ["error":"Не удалось открыть сайт в колонке KeyKeep"])
                }
                return
            }
            guard let origin=BrowserProfiles.origin(raw) else{reply(["error":"Некорректный адрес"]);return}
            let profile=browserProfiles.managedID(entry:args["id"] as? String ?? "draft",origin:origin,vault:activeID)
            browserProfiles.open(.init(origin:origin,profile:profile,name:"KeyKeep",mcp:false),website:raw){ok in
                reply(ok ? ["value":true]:["error":"Не удалось открыть сайт"])
            };return
        }
        if op == "copyField" {
            guard let state = core(["op":"status"])["value"] as? [String:Any],
                  state["open"] as? Bool == true, let text = args["text"] as? String else {reply(["error":"Хранилище заблокировано"]);return}
            guard copyToClipboard(text,sensitive:args["protected"] as? Bool == true) else{reply(["error":"Не удалось скопировать"]);return}
            reply(["value":NSNull()]);return
        }
        let profile=try? catalog.directory(activeID)
        let pendingImport=profile?.appendingPathComponent("pending-kdbx")
        let importing=pendingImport.map{FileManager.default.fileExists(atPath:$0.path)} ?? false
        if op=="create" && importing {reply(["error":"Для этого хранилища выбран импорт KeePass"]);return}
        if op=="status" {
            var result=core(args)
            if var state=result["value"] as? [String:Any] {
                state["passwordLogin"]=profile.map{FileManager.default.fileExists(atPath:$0.appendingPathComponent("password-login").path)} ?? false
                result["value"]=state
            }
            reply(result);return
        }
        if op=="pickAttachment" || op=="exportAttachment" {
            guard (core(["op":"status"])["value"] as? [String:Any])?["open"] as? Bool == true else {reply(["error":"Откройте хранилище"]);return}
            do {
                if op=="pickAttachment" {
                    let file:URL
                    #if UI_TEST
                    if ProcessInfo.processInfo.environment["KEYKEEP_TEST_ADD_KK"]=="1"{
                        file=catalog.base.appendingPathComponent("fixture.bin")
                        try Data([0,255]).write(to:file)
                    }else{
                        let panel=NSOpenPanel()
                        guard panel.runModal() == .OK,let chosen=panel.url else{reply(["value":NSNull()]);return}
                        file=chosen
                    }
                    #else
                    let panel=NSOpenPanel();panel.canChooseDirectories=false;panel.allowsMultipleSelection=false
                    guard panel.runModal() == .OK,let chosen=panel.url else{reply(["value":NSNull()]);return}
                    file=chosen
                    #endif
                    guard generation==epoch else{throw PlatformFailure()}
                    let token=UUID().uuidString
                    attachmentFiles[token]=file
                    reply(["value":["name":file.lastPathComponent,"token":token]])
                } else {
                    guard let name=args["name"] as? String else {throw PlatformFailure()}
                    let panel=NSSavePanel();panel.nameFieldStringValue=URL(fileURLWithPath:name).lastPathComponent
                    guard panel.runModal() == .OK,let file=panel.url else {reply(["value":NSNull()]);return}
                    guard generation==epoch else{throw PlatformFailure()}
                    if let token=args["token"] as? String,let source=attachmentFiles[token] {
                        DispatchQueue.global(qos:.userInitiated).async{
                            let ok=(try? Data(contentsOf:source).write(to:file,options:.atomic)) != nil
                            DispatchQueue.main.async{reply(ok ? ["value":true]:["error":"Ошибка записи файла"])}
                        }
                    }else{
                        var query=args;query["op"]="attachmentContent";query["_outputPath"]=file.path
                        background(query,reply)
                    }
                }
            } catch {reply(["error":"Не удалось прочитать или сохранить вложение"])}
            return
        }
        if op == "loginPagePrompt" {
            reply(["value":promptOnPageLoad])
            promptOnPageLoad = false
            return
        }
        if op == "loginFileStatus" || op == "pickLoginFile" || op == "clearLoginFile" {
            if op == "pickLoginFile" {
                let panel = NSOpenPanel()
                panel.canChooseDirectories = false
                panel.prompt = "Выбрать ключевой файл"
                if panel.runModal() == .OK { loginFile = panel.url }
            } else if op == "clearLoginFile" { loginFile = nil }
            reply(["value":["name":loginFile?.lastPathComponent ?? "",
                "missing":loginFile.map { !FileManager.default.isReadableFile(atPath:$0.path) } ?? false,
                "fileOnly":loginFile != nil && UserDefaults.standard.bool(forKey:fileOnlyPreference)]])
            return
        }
        if op == "dismissTouchOffer" {
            UserDefaults.standard.set(true, forKey:offerPreference)
            reply(["value":true]); return
        }
        if op == "fileStatus" {
            reply(["value":["database":importURL?.lastPathComponent ?? "", "keyfile":keyFileURL?.lastPathComponent ?? ""]]); return
        }
        if op == "clearExchange" { if importing {reply(["error":"Выберите другой файл KeePass или другое хранилище"]);return}; importURL=nil; keyFileURL=nil; reply(["value":NSNull()]); return }
        if op == "pickDatabase" || op == "pickKeyfile" {
            let panel = NSOpenPanel()
            panel.canChooseDirectories = false
            panel.allowsMultipleSelection = false
            if op == "pickDatabase", let type = UTType(filenameExtension:"kdbx") { panel.allowedContentTypes = [type] }
            guard panel.runModal() == .OK, let url = panel.url else {reply(["error":"Выбор отменён"]);return}
            if op == "pickDatabase" {
                if importing,let pendingImport {
                    do {try url.path.write(to:pendingImport,atomically:true,encoding:.utf8)}
                    catch {reply(["error":"Не удалось сохранить выбор файла"]);return}
                }
                importURL=url
            } else {keyFileURL=url}
            reply(["value":NSNull()]);return
        }
        if ["readDatabase", "writeDatabase", "createFromFile"].contains(op) {
            do {
                var query = args
                guard let state = core(["op":"status"])["value"] as? [String:Any], (op == "createFromFile" ? state["exists"] as? Bool == false : state["open"] as? Bool == true) else {reply(["error":"Проверьте состояние хранилища"]);return}
                if let keyFileURL { query["_keyPath"] = keyFileURL.path }
                if op != "writeDatabase" {
                    guard let importURL else {reply(["error":"Выберите файл KDBX"]);return}
                    query["op"] = op == "createFromFile" ? "createFromKdbx" : "importKdbx"
                    query["_databasePath"]=importURL.path
                    if op=="createFromFile",let profile {
                        let marker=profile.appendingPathComponent("password-login")
                        if let password=args["password"] as? String,!password.isEmpty {
                            query["pin"]=password
                            try Data().write(to:marker,options:.atomic)
                        } else if FileManager.default.fileExists(atPath:marker.path){try FileManager.default.removeItem(at:marker)}
                    }
                    background(query,committed:{
                        if let pendingImport,importing{try? FileManager.default.removeItem(at:pendingImport)}
                        if self.importURL==importURL{self.importURL=nil;self.keyFileURL=nil}
                    },reply)
                    return
                }
                query["op"]="exportKdbx"
                let panel=NSSavePanel()
                panel.nameFieldStringValue="keykeep-vault.kdbx"
                guard panel.runModal() == .OK,let url=panel.url,generation==epoch else{reply(["error":"Сохранение отменено"]);return}
                background(query){result in
                    guard let encoded=result["value"] as? String else{reply(result);return}
                    self.keyFileURL=nil
                    DispatchQueue.global(qos:.userInitiated).async {
                        let ok=Data(base64Encoded:encoded).map{(try? $0.write(to:url,options:.atomic)) != nil} ?? false
                        DispatchQueue.main.async{reply(ok ? ["value":NSNull()]:["error":"Ошибка записи файла"])}
                    }
                }
            } catch {reply(["error":"Ошибка чтения или записи файла"])}
            return
        }
        if op == "showPin" {
            guard prompt == nil else { reply(["error":"Подтверждение уже открыто"]); return }
            let ctx = LAContext()
            prompt = ctx
            ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "Показать действующий мастер-PIN KeyKeep") { ok, _ in
                DispatchQueue.main.async {
                    let approved = self.prompt === ctx && ok
                    if self.prompt === ctx { self.prompt = nil }
                    ctx.invalidate()
                    guard approved, let pin = self.session?.withHandle({kk_authenticated_pin($0)}) ?? nil else { reply(["error":"Просмотр PIN отменён"]); return }
                    defer { kk_free_text(pin) }
                    reply(["value":String(cString:pin)])
                }
            }
            return
        }
        if op == "bioStatus" {
            reply(["value":["offered":UserDefaults.standard.bool(forKey:offerPreference),"available":fingerprint.available,"enabled":fingerprint.enabled,"autoPrompt":fingerprint.enabled && (UserDefaults.standard.object(forKey:self.bioPreference) as? Bool ?? true)]])
            return
        }
        if op == "setBioAutoPrompt" {
            guard fingerprint.enabled, let value=args["enabled"] as? Bool,
                  let state=core(["op":"status"])["value"] as? [String:Any], state["open"] as? Bool == true else {
                reply(["error":"Откройте хранилище и включите Touch ID"]); return
            }
            UserDefaults.standard.set(value,forKey:self.bioPreference)
            reply(["value":NSNull()]); return
        }
        if op == "lockAll" {
            autoLock.stop()
            nativeAutofill.invalidateVault();browserProfiles.stopAccess();forgetSessions()
            prompt?.invalidate();prompt=nil;reply(core(["op":"lock"]));return
        }
        if op == "lock" { nativeAutofill.invalidateVault();browserProfiles.stopAccess();rememberActive=false;prompt?.invalidate(); prompt = nil }
        if ["bioDisable","changePin"].contains(op) {
            background(["op":"verifyPin","currentPin":args["currentPin"] ?? ""]){ proof in
                guard proof["error"]==nil else{reply(proof);return}
                do {
                    if op=="bioDisable"{
                        try self.fingerprint.disable()
                        UserDefaults.standard.removeObject(forKey:"vaultChoice.enroll."+self.activeID)
                        reply(["value":NSNull()]);return
                    }
                    guard let next=args["newPin"] as? String,!next.isEmpty else{reply(["error":"Введите PIN"]);return}
                    if self.fingerprint.enabled{try self.fingerprint.disable()}
                    background(args,reply)
                }catch{reply(["error":"Не удалось обновить настройки Touch ID"])}
            }
            return
        }
        if op == "bioEnable" || op == "bioUnlock" {
            guard prompt == nil, fingerprint.available else { reply(["error":"Touch ID недоступен"]); return }
            let ctx = LAContext()
            ctx.localizedFallbackTitle = ""
            prompt = ctx
            let reason = op == "bioEnable" ? "Включить вход в KeyKeep" : "Открыть KeyKeep"
            ctx.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: reason) { ok, error in
                DispatchQueue.main.async {
                    guard self.prompt === ctx, ok else {
                        if self.prompt === ctx { self.prompt = nil }
                        let cancelled = (error as? LAError).map { [.userCancel,.appCancel,.systemCancel].contains($0.code) } ?? false
                        if op == "bioUnlock" && cancelled { reply(["value":"cancelled"]) }
                        else if op == "bioUnlock" && (error as? LAError)?.code == .authenticationFailed { reply(["value":"mismatch"]) }
                        else { reply(["error":op == "bioUnlock" ? "Не удалось войти с Touch ID. Откройте хранилище обычным способом." : "Включение Touch ID отменено"]) }
                        return
                    }
                    defer { ctx.invalidate(); self.prompt = nil }
                    do {
                        if op == "bioEnable" {
                            guard let pin = self.session?.withHandle({kk_authenticated_pin($0)}) ?? nil else { reply(["error":"Хранилище заблокировано"]); return }
                            defer { kk_free_text(pin) }
                            try self.fingerprint.enroll(pin: String(cString:pin), context: ctx)
                            UserDefaults.standard.removeObject(forKey:self.bioPreference)
                            reply(["value":NSNull()])
                        } else {
                            let pin = try self.fingerprint.recover(context: ctx)
                            background(["op":"unlock","pin":pin],reply)
                        }
                    } catch { reply(["error":"Не удалось открыть хранилище с Touch ID. Используйте обычный способ входа."]) }
                }
            }
            return
        }
        if op.hasPrefix("disk") {
            var request=args
            request.removeValue(forKey:"accountToken")
            request.removeValue(forKey:"accountBinding")
            do {
                let account=try diskAccount.credentials()
                request["accountBinding"]=account.binding
                request["accountToken"]=account.token
                background(request,reply)
            } catch {reply(["error":"Не удалось прочитать подключение Яндекс.Диска"])}
            return
        }
        if op=="mcpStart" {
            background(args){reply(rememberMcp($0))}
            return
        }
        var request=args
        if op=="get" || op=="restoreRevision"{request["desktopView"]=true}
        if op=="save",let changes=args["attachmentChanges"] as? [String:Any]{
            var paths=[String:String](),tokens=[String]()
            for(name,change) in changes{
                if let token=(change as? [String:Any])?["token"] as? String{
                    guard let url=attachmentFiles[token],url.lastPathComponent==name else{reply(["error":"Выберите файл повторно"]);return}
                    paths[name]=url.path;tokens.append(token)
                }
            }
            request["_attachmentPaths"]=paths
            background(request){result in
                if result["error"]==nil{for token in tokens{self.attachmentFiles[token]=nil}}
                reply(result)
            }
            return
        }
        background(request,reply)
    }
    @objc func openPreferences(){web?.evaluateJavaScript("document.getElementById('generalSettings')?.click()")}
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationShouldTerminate(_ sender:NSApplication)->NSApplication.TerminateReply{
        guard busy || !delayed.isEmpty else{return .terminateNow}
        waitingToQuit=true
        return .terminateLater
    }
    func applicationWillTerminate(_ note: Notification) { browserProfiles.stopAccess();forgetSessions();session?.withHandle{_ in ()}; session = nil }
}

if CommandLine.arguments.dropFirst().first=="--mcp-stdio" {CodexConnection.run();exit(0)}
let app = NSApplication.shared
let delegate = Desktop()
app.delegate = delegate
app.setActivationPolicy(.regular)
let menu = NSMenu()
let appMenu = NSMenu()
appMenu.addItem(withTitle:"Настройки…",action:#selector(Desktop.openPreferences),keyEquivalent:",").target=delegate
appMenu.addItem(.separator())
appMenu.addItem(withTitle: "Завершить KeyKeep", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
let appItem = NSMenuItem()
appItem.submenu = appMenu
menu.addItem(appItem)
let editMenu = NSMenu(title: "Правка")
for (title, action, key) in [("Вырезать","cut:","x"),("Скопировать","copy:","c"),("Вставить","paste:","v"),("Выделить всё","selectAll:","a")] {
    editMenu.addItem(withTitle: title,action: Selector(action),keyEquivalent: key)
}
let editItem = NSMenuItem()
editItem.submenu = editMenu
menu.addItem(editItem)
app.mainMenu = menu
app.run()
