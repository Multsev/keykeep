import Foundation
import Security

// The socket lives in the signed app group's container. Authenticate both endpoints
// using the kernel's peer audit token before exchanging any vault data.
enum ProviderChannel {
    static let host = "com.max.keykeep.desktop"
    static let provider = host + ".autofill"
    static let group = "766AAB7D34.com.max.keykeep.autofill"
    static var path: String? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier:group)?.appendingPathComponent("provider.sock").path
    }
    static func connectSocket(listening: Bool) -> Int32? {
        guard let path else { return nil }
        var addr = sockaddr_un()
        let bytes = Array(path.utf8CString)
        guard bytes.count <= MemoryLayout.size(ofValue:addr.sun_path) else {return nil}
        let fd = socket(AF_UNIX,SOCK_STREAM,0)
        guard fd >= 0 else {return nil}
        addr.sun_family = sa_family_t(AF_UNIX);addr.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
        withUnsafeMutableBytes(of:&addr.sun_path) { buffer in
            bytes.withUnsafeBytes { buffer.copyBytes(from:$0) }
        }
        if listening {unlink(path)}
        let length=socklen_t(addr.sun_len)
        let ok = withUnsafePointer(to:&addr) { ptr in
            ptr.withMemoryRebound(to:sockaddr.self,capacity:1) {
                listening ? bind(fd,$0,length) : connect(fd,$0,length)
            }
        }
        guard ok == 0, !listening || listen(fd,4) == 0 else {close(fd);return nil}
        return fd
    }
    static func trust(_ fd:Int32, id:String) -> Bool {
        var token=audit_token_t(),len=socklen_t(MemoryLayout<audit_token_t>.size)
        guard getsockopt(fd,SOL_LOCAL,LOCAL_PEERTOKEN,&token,&len)==0 else{return false}
        let data=withUnsafeBytes(of:token){Data($0)}
        var code:SecCode?,requirement:SecRequirement?
        let rule="anchor apple generic and identifier \""+id+"\" and certificate leaf[subject.OU] = \"766AAB7D34\""
        guard SecCodeCopyGuestWithAttributes(nil,[kSecGuestAttributeAudit:data] as CFDictionary,[],&code)==errSecSuccess,let code,
              SecRequirementCreateWithString(rule as CFString,[],&requirement)==errSecSuccess,let requirement else{return false}
        return SecCodeCheckValidity(code,[],requirement)==errSecSuccess
    }
    static func configure(_ fd:Int32) {
        var value:Int32=1,timeout=timeval(tv_sec:4,tv_usec:0)
        setsockopt(fd,SOL_SOCKET,SO_NOSIGPIPE,&value,socklen_t(MemoryLayout.size(ofValue:value)))
        for option in [SO_RCVTIMEO,SO_SNDTIMEO]{setsockopt(fd,SOL_SOCKET,option,&timeout,socklen_t(MemoryLayout.size(ofValue:timeout)))}
    }
    static func write(_ fd:Int32,_ object:[String:Any]) -> Bool {
        guard let bytes=try? JSONSerialization.data(withJSONObject:object),bytes.count<=1_048_576 else{return false}
        var size=UInt32(bytes.count).bigEndian
        var frame=withUnsafeBytes(of:&size){Data($0)};frame.append(bytes)
        return frame.withUnsafeBytes { b in
            var offset=0
            while offset<b.count {
                let n=send(fd,b.baseAddress!.advanced(by:offset),b.count-offset,0)
                guard n>0 else{return false};offset+=n
            }
            return true
        }
    }
    static func read(_ fd:Int32)->[String:Any]? {
        var n:UInt32=0
        guard recv(fd,&n,4,MSG_WAITALL)==4 else{return nil}
        let size=Int(UInt32(bigEndian:n))
        guard size>0,size<=1_048_576 else{return nil}
        var data=Data(count:size)
        guard data.withUnsafeMutableBytes({recv(fd,$0.baseAddress!,size,MSG_WAITALL)})==size else{return nil}
        return (try? JSONSerialization.jsonObject(with:data)) as? [String:Any]
    }
}
