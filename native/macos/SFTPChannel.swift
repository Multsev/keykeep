// SFTP v3 over a dedicated OpenSSH subsystem stream. All calls except cancel run on one worker queue.
import Foundation
import Darwin

private struct SFTPError: LocalizedError {
    let message:String
    var errorDescription:String? {message}
    init(_ text:String){message=text}
}
private func word(_ n:UInt32)->Data {withUnsafeBytes(of:n.bigEndian){Data($0)}}
private func blob(_ data:Data)->Data {word(UInt32(data.count))+data}
private func pathBytes(_ path:String)->Data {blob(Data(path.utf8))}
private struct Packet {
    var bytes:Data
    var offset=0
    mutating func take(_ n:Int)throws->Data{
        guard n>=0,n<=bytes.count-offset else{throw SFTPError("Неверный ответ SFTP")}
        defer{offset+=n};return bytes.subdata(in:offset..<offset+n)
    }
    mutating func number()throws->UInt32{try take(4).reduce(0){($0<<8)|UInt32($1)}}
    mutating func data()throws->Data{try take(Int(number()))}
    mutating func text()throws->String{String(decoding:try data(),as:UTF8.self)}
}
final class SFTPChannel {
    let queue=DispatchQueue(label:"keykeep.sftp")
    private let stream:FileHandle
    private var sequence:UInt32=0
    private var directory="."
    private var visible=Set<String>()
    init(_ fd:Int32){stream=FileHandle(fileDescriptor:fd,closeOnDealloc:true)}
    func cancel(){shutdown(stream.fileDescriptor,SHUT_RDWR)}
    private func read(_ count:Int)throws->Data{
        var bytes=Data()
        while bytes.count<count{
            guard let part=try stream.read(upToCount:count-bytes.count),!part.isEmpty else{throw SFTPError("Соединение SFTP закрыто")}
            bytes.append(part)
        }
        return bytes
    }
    private func exchange(_ type:UInt8,_ body:Data)throws->(UInt8,Packet){
        try stream.write(contentsOf:word(UInt32(body.count+1))+Data([type])+body)
        var header=Packet(bytes:try read(4));let n=Int(try header.number())
        guard (1...1048576).contains(n) else{throw SFTPError("Некорректный размер ответа SFTP")}
        var packet=Packet(bytes:try read(n));let kind=try packet.take(1).first!
        return (kind,packet)
    }
    private func request(_ type:UInt8,_ data:Data,_ expected:UInt8,eof:Bool=false)throws->Packet?{
        sequence &+= 1
        var (kind,packet)=try exchange(type,word(sequence)+data)
        guard try packet.number()==sequence else{throw SFTPError("Нарушен порядок ответов SFTP")}
        if kind==101{
            let code=try packet.number()
            if code==1 && eof{return nil}
            if code==0 && expected==101{return packet}
            throw SFTPError("SFTP: "+(try packet.text()))
        }
        guard kind==expected else{throw SFTPError("Неожиданный ответ SFTP")}
        return packet
    }
    func start()throws{
        var (kind,reply)=try exchange(1,word(3))
        guard kind==2,try reply.number()==3 else{throw SFTPError("Требуется SFTP версии 3")}
    }
    private func safeName(_ name:String)->Bool{
        !name.isEmpty && ![".",".."].contains(name) && !name.contains("/") && !name.contains("\0")
    }
    private func joined(_ name:String)->String{directory=="/" ? "/"+name:directory+"/"+name}
    func list(_ target:String)throws->[String:Any]{
        let path:String
        switch target{
        case "":path=directory
        case "..":path=joined("..")
        default:guard visible.contains(target) else{throw SFTPError("Выберите каталог")};path=joined(target)
        }
        var real=try request(16,pathBytes(path),104)!
        guard try real.number()>0 else{throw SFTPError("Каталог недоступен")}
        let absolute=try real.text()
        var opened=try request(11,pathBytes(absolute),102)!
        let handle=blob(try opened.data())
        defer{_ = try? request(4,handle,101)}
        var rows=[[String:Any]]()
        while var packet=try request(12,handle,104,eof:true){
            let count=try packet.number()
            guard count>0,count<=20000,rows.count+Int(count)<=50000 else{throw SFTPError("Слишком большой каталог")}
            for _ in 0..<count{
                let name=try packet.text();_ = try packet.data()
                let flags=try packet.number()
                if flags&1 != 0 {_ = try packet.take(8)}
                if flags&2 != 0 {_ = try packet.take(8)}
                let mode=flags&4 != 0 ? try packet.number():0
                if flags&8 != 0 {_ = try packet.take(8)}
                if flags&0x80000000 != 0{
                    let n=try packet.number()
                    guard n<=100 else{throw SFTPError("Слишком много атрибутов")}
                    for _ in 0..<n{_ = try packet.data();_ = try packet.data()}
                }
                if safeName(name){rows.append(["name":name,"directory":mode&0xf000==0x4000])}
            }
        }
        directory=absolute;visible=Set(rows.compactMap{$0["name"] as? String})
        return ["path":absolute,"rows":rows]
    }
    func download(_ name:String,to url:URL)throws{
        guard visible.contains(name),safeName(name) else{throw SFTPError("Выберите файл")}
        var opened=try request(3,pathBytes(joined(name))+word(1)+word(0),102)!
        let handle=blob(try opened.data());defer{_ = try? request(4,handle,101)}
        let temp=url.deletingLastPathComponent().appendingPathComponent(".keykeep-"+UUID().uuidString)
        guard FileManager.default.createFile(atPath:temp.path,contents:nil,attributes:[.posixPermissions:0o600]) else{throw SFTPError("Не удалось создать файл")}
        defer{try? FileManager.default.removeItem(at:temp)}
        let output=try FileHandle(forWritingTo:temp);defer{try? output.close()}
        var offset:UInt64=0
        while var part=try request(5,handle+withUnsafeBytes(of:offset.bigEndian){Data($0)}+word(32768),103,eof:true){
            let bytes=try part.data();guard !bytes.isEmpty else{throw SFTPError("Пустой блок SFTP")}
            try output.write(contentsOf:bytes);offset+=UInt64(bytes.count)
        }
        try output.synchronize()
        guard rename(temp.path,url.path)==0 else{throw SFTPError("Не удалось сохранить файл")}
    }
    func upload(_ url:URL)throws{
        let name=url.lastPathComponent
        guard safeName(name),!visible.contains(name) else{throw SFTPError("Файл с таким именем уже существует")}
        let input=try FileHandle(forReadingFrom:url);defer{try? input.close()}
        let tmp=pathBytes(joined(".keykeep-"+UUID().uuidString))
        var opened=try request(3,tmp+word(42)+word(4)+word(0o600),102)!
        let handle=blob(try opened.data())
        var closed=false
        do{
            var offset:UInt64=0
            while let bytes=try input.read(upToCount:32768),!bytes.isEmpty{
                _ = try request(6,handle+withUnsafeBytes(of:offset.bigEndian){Data($0)}+blob(bytes),101)
                offset+=UInt64(bytes.count)
            }
            _ = try request(4,handle,101);closed=true
            _ = try request(18,tmp+pathBytes(joined(name)),101)
        }catch{
            if !closed{_ = try? request(4,handle,101)}
            _ = try? request(13,tmp,101);throw error
        }
    }
}
