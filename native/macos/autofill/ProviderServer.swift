import Foundation

final class ProviderServer {
    private var source: DispatchSourceRead?
    func start(reply:@escaping ([String:Any])->[String:Any]) {
        guard source==nil,let fd=ProviderChannel.connectSocket(listening:true) else{return}
        let queue=DispatchQueue(label:"com.max.keykeep.autofill")
        let source=DispatchSource.makeReadSource(fileDescriptor:fd,queue:queue)
        source.setEventHandler {
            let peer=accept(fd,nil,nil)
            guard peer>=0 else{return}
            defer{close(peer)}
            ProviderChannel.configure(peer)
            guard ProviderChannel.trust(peer,id:ProviderChannel.provider),let request=ProviderChannel.read(peer) else{return}
            let result=DispatchQueue.main.sync {reply(request)}
            _=ProviderChannel.write(peer,result)
        }
        source.setCancelHandler {close(fd)}
        self.source=source;source.resume()
    }
    deinit {source?.cancel()}
}
