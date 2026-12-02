import Foundation
import Security

enum CodexConnection {
    private static var query:[String:Any] {[
        kSecClass as String:kSecClassGenericPassword,
        kSecAttrService as String:"com.max.keykeep.codex",
        kSecAttrAccount as String:"localhost"
    ]}
    static func remember(_ token:String) -> Bool {
        let data=Data(token.utf8)
        let status=SecItemUpdate(query as CFDictionary,[kSecValueData:data] as CFDictionary)
        if status == errSecSuccess {return true}
        guard status == errSecItemNotFound else{return false}
        var item=query
        item[kSecValueData as String]=data
        item[kSecAttrAccessible as String]=kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        return SecItemAdd(item as CFDictionary,nil)==errSecSuccess
    }
    static func run() {
        let config=URLSessionConfiguration.ephemeral
        config.connectionProxyDictionary=[:]
        let session=URLSession(configuration:config,delegate:LocalOnly(),delegateQueue:nil)
        while let line=readLine() {
            autoreleasepool {
                guard let message=(try? JSONSerialization.jsonObject(with:Data(line.utf8))) as? [String:Any] else{return}
                func fail(){
                    guard let id=message["id"],let data=try? JSONSerialization.data(withJSONObject:["jsonrpc":"2.0","id":id,"error":["code":-32000,"message":"Разблокируйте KeyKeep и включите MCP"]]) else{return}
                    FileHandle.standardOutput.write(data+Data([10]))
                }
                var lookup=query
                lookup[kSecReturnData as String]=true
                var result:CFTypeRef?
                guard SecItemCopyMatching(lookup as CFDictionary,&result)==errSecSuccess,let data=result as? Data,let token=String(data:data,encoding:.utf8) else{fail();return}
                var req=URLRequest(url:URL(string:"http://127.0.0.1:8766/mcp")!)
                req.httpMethod="POST";req.httpBody=Data(line.utf8)
                req.setValue("Bearer "+token,forHTTPHeaderField:"Authorization")
                req.setValue("application/json",forHTTPHeaderField:"Content-Type")
                let done=DispatchSemaphore(value:0)
                session.dataTask(with:req){body,response,_ in
                    defer{done.signal()}
                    if let http=response as? HTTPURLResponse,(200..<300).contains(http.statusCode){
                        if let body,!body.isEmpty {FileHandle.standardOutput.write(body+Data([10]))}
                    }else{fail()}
                }.resume()
                done.wait()
            }
        }
    }
}
private final class LocalOnly:NSObject,URLSessionTaskDelegate {
    func urlSession(_ session:URLSession,task:URLSessionTask,willPerformHTTPRedirection response:HTTPURLResponse,newRequest request:URLRequest,completionHandler:@escaping(URLRequest?)->Void){completionHandler(nil)}
}
