import Cocoa

/// Only catalogued file paths enter the Rust transport. Web content supplies vault IDs.
final class DiskLibrary {
    private let queue=DispatchQueue(label:"com.max.keykeep.disk-library",qos:.utility)
    static func managedByDisk(_ path:String)->Bool {
        URL(fileURLWithPath:path).resolvingSymlinksInPath().pathComponents.contains{ part in
            let name=part.lowercased()
            return ["yandex.disk","yandexdisk","яндекс.диск","яндекс диск"].contains(where:{name==$0 || name.hasPrefix($0+".") || name.hasPrefix($0+"-")})
        }
    }
    private var running=false
    func handle(_ args:[String:Any], catalog:VaultCatalog, account:DiskAccount,
                worker:(String)->VaultWorker?, reply:@escaping ([String:Any])->Void){
        guard !running else{reply(["error":"Дождитесь завершения обмена"]);return}
        do{
            let auth=try account.libraryAccount()
            let action=args["action"] as? String ?? ""
            let items=try catalog.items().filter{FileManager.default.fileExists(atPath:$0["file"] ?? "")}
            let id=args["id"] as? String ?? ""
            let target=items.first{$0["id"]==id}
            let session=worker(id)
            var query:[String:Any]=["op":"library","action":action,"id":id,"account":auth,
                "binding":auth["binding"] ?? auth["uid"] ?? "", "stateDir":catalog.base.appendingPathComponent("KeyKeep Disk").path]
            query["context"]=args["context"]
            if action=="identity"{query["op"]="identity"}
            if let path=target?["file"]{query["file"]=path}
            if action=="folders"{query["parent"]=args["parent"]}
            if action=="localCopy",let path=target?["file"] {
                let panel=NSSavePanel();panel.nameFieldStringValue=URL(fileURLWithPath:path).lastPathComponent
                panel.title="Отдельная локальная копия";panel.directoryURL=FileManager.default.urls(for:.documentDirectory,in:.userDomainMask).first
                guard panel.runModal() == .OK,let url=panel.url else{reply(["value":["cancelled":true]]);return}
                guard url.pathExtension.lowercased()=="kdbx",!Self.managedByDisk(url.path) else{throw PlatformFailure()}
                try FileManager.default.copyItem(at:URL(fileURLWithPath:path),to:url)
                let newID=try catalog.register(url,title:url.deletingPathExtension().lastPathComponent)
                reply(["value":["id":newID]]);return
            }
            if action=="apply" {
                let selected=args["ids"] as? [String] ?? []
                var files=[String:String]()
                for id in selected{
                    guard let row=items.first(where:{$0["id"]==id}),let path=row["file"] else{throw PlatformFailure()}
                    files[id]=(args["names"] as? [String:String])?[id] ?? URL(fileURLWithPath:path).lastPathComponent
                }
                query["files"]=files;query["folder"]=args["folder"]
            }
            if action=="reveal",let path=target?["file"]{NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath:path)]);reply(["value":true]);return}
            if action=="web",let folder=args["folder"] as? String,let name=args["name"] as? String{
                var url=URLComponents();url.scheme="https";url.host="disk.yandex.ru";url.path="/client/disk/"+folder+"/"+name
                if let site=url.url{NSWorkspace.shared.open(site)};reply(["value":true]);return
            }
            if ["versions","restore"].contains(action){query["name"]=args["name"]}
            var destination:URL?
            if action=="restore"{
                guard let name=args["name"] as? String,name==URL(fileURLWithPath:name).lastPathComponent else{throw PlatformFailure()}
                let panel=NSSavePanel();panel.nameFieldStringValue=name;panel.title="Сохранить локальную копию KDBX"
                guard panel.runModal() == .OK,let url=panel.url else{reply(["value":["cancelled":true]]);return}
                guard !FileManager.default.fileExists(atPath:url.path),url.pathExtension.lowercased()=="kdbx" else{reply(["error":"Выберите новое имя KDBX"]);return}
                destination=url;query["destination"]=url.path;query["version"]=args["version"]
            }
            running=true
            let request=query, output=destination
            queue.async{
                let result=Result { () throws -> Any in
                    var value=try DiskAccount.oauth(request)
                    if ["sync","republish"].contains(action),value["changed"] as? Bool==true,let session{
                        let answer=session.call(["op":"reloadCloudDocument"]).response
                        if answer["error"] != nil{_ = session.call(["op":"lock"]);value["locked"]=true}
                    }
                    if value["status"] as? String=="conflict",let session,let base=value["base"] as? String {
                        let answer=session.call(["op":"mergeCloudCopies","baseline":base,"remote":value["remote"] ?? "", "choices":args["choices"] ?? [:]]).response
                        if let detail=answer["value"] as? [String:Any]{value.merge(detail){_,new in new}}
                    }
                    value.removeValue(forKey:"base")
                    return value
                }
                DispatchQueue.main.async{
                    self.running=false
                    do{
                        var value=try result.get() as? [String:Any] ?? [:]
                        if action=="identity",let token=auth["token"] as? String{try account.cacheIdentity(value,for:token)}
                        if action=="status"{value["items"]=items.map{ row -> [String:Any] in
                            var item:[String:Any]=row;item["managedByDisk"]=Self.managedByDisk(row["file"] ?? "");return item
                        }}
                        if let output{value["id"]=try catalog.register(output,title:output.deletingPathExtension().lastPathComponent)}
                        reply(["value":value])
                    }catch{reply(["error":error.localizedDescription])}
                }
            }
        }catch{reply(["error":error.localizedDescription])}
    }
}
