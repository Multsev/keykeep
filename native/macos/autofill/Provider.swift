import AppKit
import AuthenticationServices

@objc(KeyKeepCredentialProvider)
final class Provider: ASCredentialProviderViewController {
    private let stack=NSStackView()
    private var services=[String]()
    private var generation=UUID()
    override func loadView(){
        stack.orientation = .vertical;stack.alignment = .leading
        stack.edgeInsets = NSEdgeInsets(top:16,left:16,bottom:16,right:16)
        view=stack;preferredContentSize=NSSize(width:390,height:260)
    }
    override func prepareCredentialList(for identifiers:[ASCredentialServiceIdentifier]){
        services=identifiers.compactMap { item in
            if item.type == .domain {
                guard !item.identifier.contains(where:{"/?#@:".contains($0)}) else{return nil}
                return "https://"+item.identifier
            }
            return item.type == .URL ? item.identifier : nil
        }
        refresh()
    }
    private func request(_ message:[String:Any],then:@escaping ([String:Any])->Void){
        let stamp=generation
        DispatchQueue.global(qos:.userInitiated).async {
            var result=[String:Any]()
            if let fd=ProviderChannel.connectSocket(listening:false){
                defer{close(fd)};ProviderChannel.configure(fd)
                if ProviderChannel.trust(fd,id:ProviderChannel.host),ProviderChannel.write(fd,message){
                    result=ProviderChannel.read(fd) ?? [:]
                }
            }
            DispatchQueue.main.async{if self.generation==stamp {then(result)}}
        }
    }
    private var rows=[[String:String]]()
    @objc private func refresh(){
        generation=UUID()
        for child in stack.arrangedSubviews {stack.removeArrangedSubview(child);child.removeFromSuperview()}
        stack.addArrangedSubview(NSTextField(labelWithString:"KeyKeep"))
        request(["op":"list","services":services]) { result in
            self.rows=result["items"] as? [[String:String]] ?? []
            for (index,row) in self.rows.enumerated(){
                let button=NSButton(title:[row["title"],row["username"],row["vaultName"]].compactMap{$0}.joined(separator:" · "),target:self,action:#selector(self.choose(_:)))
                button.tag=index;self.stack.addArrangedSubview(button)
            }
            if self.rows.isEmpty {
                self.stack.addArrangedSubview(NSTextField(wrappingLabelWithString:"Откройте нужное хранилище в KeyKeep и обновите список."))
                self.stack.addArrangedSubview(NSButton(title:"Открыть KeyKeep",target:self,action:#selector(self.openVault)))
                self.stack.addArrangedSubview(NSButton(title:"Обновить",target:self,action:#selector(self.refresh)))
            }
            self.stack.addArrangedSubview(NSButton(title:"Отмена",target:self,action:#selector(self.cancel)))
        }
    }
    @objc private func choose(_ button:NSButton){
        guard rows.indices.contains(button.tag) else{return}
        var row=rows[button.tag];row["op"]="credential"
        request(row){result in
            guard let login=result["username"] as? String,let pass=result["password"] as? String else{self.refresh();return}
            self.extensionContext.completeRequest(withSelectedCredential:ASPasswordCredential(user:login,password:pass))
        }
    }
    @objc private func openVault(){
        let app=Bundle.main.bundleURL.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        guard app.pathExtension=="app",Bundle(url:app)?.bundleIdentifier==ProviderChannel.host else{return}
        NSWorkspace.shared.openApplication(at:app,configuration:NSWorkspace.OpenConfiguration())
    }
    @objc private func cancel(){generation=UUID();extensionContext.cancelRequest(withError:NSError(domain:ASExtensionErrorDomain,code:ASExtensionError.userCanceled.rawValue))}
}
