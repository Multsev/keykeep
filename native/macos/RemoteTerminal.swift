import Cocoa
import WebKit

final class RemoteTerminal: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
    let view: WKWebView
    private let page: URL
    private let host: String, port: String, user: String, files: Bool
    private var child: Int32 = -1
    private var handle: FileHandle?
    private var closed = false
    private var channel:SFTPChannel?
    private var busy=false
    private var chooser:NSSavePanel?
    private let writer=DispatchQueue(label:"keykeep.terminal.input")
    private func fileAction(_ work:@escaping (SFTPChannel)throws->[String:Any]){
        guard !busy,!closed,let channel else{return}
        busy=true
        channel.queue.async{[weak self] in
            let result:[String:Any]
            do{result=try work(channel)}catch{result=["error":error.localizedDescription]}
            DispatchQueue.main.async{
                guard let self,!self.closed else{return}
                self.busy=false
                self.view.callAsyncJavaScript("window.fileResult(result)",arguments:["result":result],in:nil,in:.page,completionHandler:nil)
            }
        }
    }
    init?(address: String, login: String) {
        guard let url = URLComponents(string: address),
              let scheme=url.scheme, ["ssh","sftp"].contains(scheme),
              let target=url.host?.trimmingCharacters(in:CharacterSet(charactersIn:"[]")),
              target.range(of:"^[a-zA-Z0-9:][a-zA-Z0-9.:%_-]{0,252}$",options:.regularExpression) != nil,
              url.password == nil, url.query == nil, url.fragment == nil, ["","/"].contains(url.path),
              (1...65535).contains(url.port ?? 22),
              let page=Bundle.main.url(forResource:"index",withExtension:"html",subdirectory:"Terminal") else{return nil}
        let account=url.user ?? login
        guard account.isEmpty || account.range(of:"^[A-Za-z0-9_][A-Za-z0-9.@_-]{0,127}$",options:.regularExpression) != nil else{return nil}
        host=target;port=String(url.port ?? 22);user=account;files=scheme=="sftp";self.page=page
        let config=WKWebViewConfiguration();config.websiteDataStore = .nonPersistent()
        view=WKWebView(frame:.zero,configuration:config)
        super.init()
        view.navigationDelegate=self
        config.userContentController.add(self,name:"terminal")
        view.loadFileURL(page,allowingReadAccessTo:page.deletingLastPathComponent())
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy)->Void){
        decisionHandler(action.targetFrame?.isMainFrame == true && action.request.url == page ? .allow : .cancel)
    }
    func userContentController(_ controller: WKUserContentController,didReceive message: WKScriptMessage){
        guard !closed,message.frameInfo.isMainFrame,message.frameInfo.request.url == page,
              let data=message.body as? [String:Any] else{return}
        if data["ready"] as? Bool == true && child == -1 {
            var fd:Int32 = -1
            var link:Int32 = -1
            child=kk_remote_start(host,port,user,files ? 1:0,&fd,&link)
            guard child>0 else{display(Data("Ошибка запуска клиента".utf8));return}
            let file=FileHandle(fileDescriptor:fd,closeOnDealloc:true);handle=file
            file.readabilityHandler={ [weak self] source in
                var buffer=[UInt8](repeating:0,count:16384)
                let n=read(source.fileDescriptor,&buffer,buffer.count)
                if n<0 && errno==EINTR{return}
                if n<=0{source.readabilityHandler=nil}
                let bytes=n>0 ? Data(buffer.prefix(n)):Data("\r\n[Подключение завершено]\r\n".utf8)
                DispatchQueue.main.async{self?.display(bytes)}
            }
            if files{
                channel=SFTPChannel(link)
                fileAction{try $0.start();return try $0.list("")}
            }
            let pid=child
            DispatchQueue.global().async{[weak self] in var status:Int32=0;while waitpid(pid,&status,0)<0 && errno==EINTR{};DispatchQueue.main.async{[weak self] in self?.child = 0}}
        }else if let action=data["action"] as? String,files,!busy,chooser==nil,let window=view.window{
            let name=data["name"] as? String ?? ""
            if action=="list"{fileAction{try $0.list(name)};return}
            guard ["download","upload"].contains(action) else{return}
            let panel:NSSavePanel
            if action=="download"{panel=NSSavePanel();panel.nameFieldStringValue=(name as NSString).lastPathComponent}
            else{let open=NSOpenPanel();open.canChooseDirectories=false;panel=open}
            chooser=panel
            panel.beginSheetModal(for:window){[weak self] response in
                guard let self else{return}
                self.chooser=nil
                guard !self.closed,response == .OK,let url=panel.url else {
                    self.view.evaluateJavaScript("window.fileIdle()");return
                }
                self.fileAction{channel in
                    if action=="download"{try channel.download(name,to:url)}else{try channel.upload(url)}
                    return try channel.list("")
                }
            }
        }else if child>0,let file=handle{
            if let text=data["text"] as? String {writer.async{try? file.write(contentsOf:Data(text.utf8))}}
            if let rows=data["rows"] as? Int,let cols=data["cols"] as? Int{
                kk_remote_resize(file.fileDescriptor,Int32(clamping:min(1000,max(1,rows))),Int32(clamping:min(2000,max(1,cols))))
            }
        }
    }
    private func display(_ data:Data){
        guard !closed else{return}
        view.evaluateJavaScript("window.receiveBytes('"+data.base64EncodedString()+"')")
    }
    func close(){
        closed=true;view.configuration.userContentController.removeScriptMessageHandler(forName:"terminal")
        chooser?.cancel(nil);channel?.cancel();channel=nil
        handle?.readabilityHandler=nil
        if child>0{kill(child,SIGHUP)}
        handle=nil
    }
}
