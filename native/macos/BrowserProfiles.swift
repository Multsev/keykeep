import Cocoa
import WebKit

final class BrowserProfiles: NSObject, WKNavigationDelegate {
    struct Binding: Codable {
        let origin: String
        let profile: String
        let name: String
        let mcp: Bool
        var checked: Date?
        var needsLogin: Bool?
    }
    private var handles=[String:String]()
    func grant(entry:String)->String {
        revoke(entry:entry)
        let handle=UUID().uuidString;handles[handle]=entry;return handle
    }
    func entry(handle:String)->String? {handles[handle]}
    func revoke(entry:String){handles=handles.filter{$0.value != entry}}
    func revokeHandles(){handles.removeAll()}
    func managedID(entry:String,origin:String,vault:String)->String{
        let key="managedBrowserProfiles."+vault
        var ids=UserDefaults.standard.dictionary(forKey:key) as? [String:String] ?? [:]
        let name=entry+"|"+origin
        if let id=ids[name]{return id}
        let id="keep:"+UUID().uuidString;ids[name]=id;UserDefaults.standard.set(ids,forKey:key);return id
    }
    func forgetVault(_ vault:String){
        stopAccess()
        let key="managedBrowserProfiles."+vault
        for value in (UserDefaults.standard.dictionary(forKey:key) as? [String:String] ?? [:]).values{
            if let id=UUID(uuidString:String(value.dropFirst(5))){WKWebsiteDataStore.remove(forIdentifier:id){_ in}}
        }
        UserDefaults.standard.removeObject(forKey:key)
        UserDefaults.standard.removeObject(forKey:"browserBindings."+vault)
    }
    weak var vaultWindow: NSWindow?
    let columns = NSSplitView()
    private var page: WKWebView?
    private var displayedProfile: String?
    private var originalFrame: NSRect?
    private var expandedFrame: NSRect?
    static func origin(_ site:String) -> String? {
        guard let url = URLComponents(string:site), let scheme=url.scheme?.lowercased(),
              ["https","http"].contains(scheme), let host=url.host?.lowercased(), !host.isEmpty,
              url.user==nil, url.password==nil else { return nil }
        var parts=URLComponents();parts.scheme=scheme;parts.host=host
        if let port=url.port, port != (scheme=="https" ? 443:80) { parts.port=port }
        return parts.string
    }
    func bindings(_ vault:String)->[String:Binding]{
        guard let data=UserDefaults.standard.data(forKey:"browserBindings."+vault),
              let saved=try? JSONDecoder().decode([String:Binding].self,from:data) else{return [:]}
        return saved.filter { $0.value.profile.hasPrefix("keep:") }
    }
    func save(_ binding:Binding?,id:String,vault:String) throws {
        var all=bindings(vault);all[id]=binding;revoke(entry:id)
        UserDefaults.standard.set(try JSONEncoder().encode(all),forKey:"browserBindings."+vault)
    }
    func status(_ binding:Binding)->String { "Профиль KeyKeep" }
    private struct Pane {
        let id:String
        let title:String
        let view:WKWebView
        let terminal:RemoteTerminal?
    }
    private var sessions=[Pane]()
    private var selectedPane:String?
    func openTerminal(address:String,login:String,entry:String)->Bool{
        let id=entry+"|"+address+"|"+login
        if sessions.contains(where:{$0.id==id}){showPane(id);return true}
        guard vaultWindow != nil,let session=RemoteTerminal(address:address,login:login) else{return false}
        sessions.append(Pane(id:id,title:address,view:session.view,terminal:session))
        showPane(id);return true
    }
    @objc func closeColumn() {
        if let index=sessions.firstIndex(where:{$0.id==selectedPane}){
            let pane=sessions.remove(at:index);pane.terminal?.close();pane.view.stopLoading()
        }
        if let remaining=sessions.last{showPane(remaining.id);return}
        if columns.arrangedSubviews.count > 1 {columns.arrangedSubviews.last?.removeFromSuperview()}
        page=nil;displayedProfile=nil;selectedPane=nil
        if let window=vaultWindow,window.frame==expandedFrame,let frame=originalFrame{
            window.setFrame(frame,display:true)
        }
        originalFrame=nil;expandedFrame=nil
    }
    @objc private func switchPane(_ sender:NSPopUpButton){
        if let id=sender.selectedItem?.representedObject as? String{showPane(id)}
    }
    private func showPane(_ id:String){
        guard let pane=sessions.first(where:{$0.id==id}),let window=vaultWindow else{return}
        let replacing=columns.arrangedSubviews.count>1
        let leftWidth=columns.arrangedSubviews.first?.frame.width ?? columns.bounds.width
        if replacing{columns.arrangedSubviews.last?.removeFromSuperview()}
        selectedPane=id
        displayedProfile=pane.terminal==nil ? id:nil
        page=pane.terminal==nil ? pane.view:nil
        let view=pane.view,title=pane.title
        let close = NSButton(title:"×", target:self, action:#selector(closeColumn))
        close.toolTip = "Закрыть подключение"
        close.setAccessibilityLabel("Закрыть подключение")
        close.bezelStyle = .inline
        let heading = NSTextField(labelWithString:title)
        heading.lineBreakMode = .byTruncatingMiddle
        let selector=NSPopUpButton(frame:.zero,pullsDown:false)
        selector.target=self;selector.action=#selector(switchPane(_:));selector.setAccessibilityLabel("Открытые подключения")
        for session in sessions{
            let item=NSMenuItem(title:session.title,action:nil,keyEquivalent:"")
            item.representedObject=session.id;selector.menu?.addItem(item)
            if session.id==id{selector.select(item)}
        }
        let bar = NSStackView(views:[sessions.count>1 ? selector:heading, NSView(), close])
        bar.orientation = .horizontal
        bar.edgeInsets = NSEdgeInsets(top:4,left:8,bottom:4,right:8)
        let column = NSStackView(views:[bar,view])
        column.orientation = .vertical
        column.spacing = 0
        column.alignment = .width
        if !replacing,let screen = window.screen?.visibleFrame, !window.styleMask.contains(.fullScreen) {
            originalFrame = window.frame
            var frame = window.frame
            frame.size.width = min(screen.width,frame.width + 500)
            frame.origin.x = max(screen.minX,min(frame.minX,screen.maxX-frame.width))
            window.setFrame(frame,display:true)
            expandedFrame = window.frame
        }
        columns.addArrangedSubview(column)
        columns.adjustSubviews()
        columns.setPosition(min(leftWidth,columns.bounds.width * 0.60),ofDividerAt:0)
    }

    func open(_ binding:Binding,website:String,completion:@escaping(Bool)->Void){
        guard Self.origin(website)==binding.origin,let url=URL(string:website) else{completion(false);return}
        if binding.profile.hasPrefix("keep:"),let id=UUID(uuidString:String(binding.profile.dropFirst(5))){
            guard vaultWindow != nil else { completion(false); return }
            if let pane=sessions.first(where:{$0.id==binding.profile}){
                showPane(pane.id)
                if pane.view.url != url {pane.view.load(URLRequest(url:url))}
                completion(true);return
            }
            let config = WKWebViewConfiguration()
            config.websiteDataStore = WKWebsiteDataStore(forIdentifier:id)
            let view = WKWebView(frame:.zero, configuration:config)
            sessions.append(Pane(id:binding.profile,title:binding.origin,view:view,terminal:nil))
            showPane(binding.profile)
            view.load(URLRequest(url:url))
            completion(true); return
        }
        completion(false)
    }
    func summary(_ binding:Binding,completion:@escaping([String:Any]?)->Void){
        func checked(_ data:[String:Any]?){
            guard data?["origin"] as? String==binding.origin,let title=data?["title"] as? String,
                  let headings=data?["headings"] as? [String] else{completion(nil);return}
            completion(["origin":binding.origin,"status":data?["loginForm"] as? Bool==true ? "login_form":"page_available","title":String(title.prefix(160)),"headings":headings.prefix(20).map{String($0.prefix(160))}])
        }
        if binding.profile.hasPrefix("keep:"){
            guard displayedProfile == binding.profile,let view=page,
                  Self.origin(view.url?.absoluteString ?? "")==binding.origin,
                  let path=Bundle.main.url(forResource:"page-summary",withExtension:"js",subdirectory:"Site"),
                  let script=try? String(contentsOf:path,encoding:.utf8) else{completion(nil);return}
            view.evaluateJavaScript(script,in:nil,in:.defaultClient){result in
                if case .success(let data)=result {checked(data as? [String:Any])}else{completion(nil)}
            }
        }else{completion(nil)}
    }
    func readSite(_ binding:Binding,action:String,link:String,completion:@escaping([String:Any]?)->Void){
        guard link.count<=200 else{completion(nil);return}
        guard displayedProfile==binding.profile,let view=page,Self.origin(view.url?.absoluteString ?? "")==binding.origin,
              let file=Bundle.main.url(forResource:"site-actions",withExtension:"js",subdirectory:"Site"),
              let script=try? String(contentsOf:file,encoding:.utf8) else{completion(nil);return}
        view.callAsyncJavaScript(script+"\nreturn keyKeepSiteAction(origin,action,link)",arguments:["origin":binding.origin,"action":action,"link":link],in:nil,in:.defaultClient){result in
            guard case .success(let data)=result else{completion(nil);return}
            completion(data as? [String:Any])
        }
    }
    func detach(_ binding:Binding){
        if displayedProfile == binding.profile { closeColumn() }
        else {sessions.removeAll{$0.id==binding.profile};if let active=selectedPane{showPane(active)}}
    }
    func eraseManaged(_ binding:Binding,completion:@escaping(Error?)->Void){
        guard binding.profile.hasPrefix("keep:"),let id=UUID(uuidString:String(binding.profile.dropFirst(5))) else{return}
        detach(binding)
        WKWebsiteDataStore.remove(forIdentifier:id,completionHandler:completion)
    }
    func stopAccess(){
        for pane in sessions{pane.terminal?.close();pane.view.stopLoading()}
        sessions.removeAll();closeColumn()
        revokeHandles()
    }
}
