package com.max.keykeep_passwords;

import android.content.Intent;
import android.net.Uri;
import org.json.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;

/** Device-scoped OAuth and catalog. Only ciphertext is passed to the file transport. */
final class CloudDisk {
    private static final String KEY="keykeep.disk.account";
    private final MainActivity host;
    private final DeviceKeys keys;
    private final ExecutorService queue=Executors.newSingleThreadExecutor();
    CloudDisk(MainActivity host,DeviceKeys keys){this.host=host;this.keys=keys;}
    static JSONObject nativeCall(JSONObject query)throws Exception{
        JSONObject response=new JSONObject(new String(VaultBridge.cloud(query.toString().getBytes(StandardCharsets.UTF_8)),StandardCharsets.UTF_8));
        if(response.has("error"))throw new IOException(response.getString("error"));
        return response.getJSONObject("value");
    }
    private JSONObject account()throws Exception{
        return keys.has(KEY)?new JSONObject(new String(keys.recover(KEY,keys.cipher(KEY,false)),StandardCharsets.UTF_8)):new JSONObject();
    }
    private void store(JSONObject value)throws Exception{
        keys.store(KEY,keys.cipher(KEY,true),value.toString().getBytes(StandardCharsets.UTF_8));
    }
    private JSONObject status(JSONObject a)throws Exception{
        return new JSONObject().put("connected",!a.optString("token").isEmpty()).put("login",a.optString("login"));
    }
    void callback(String url){
        queue.execute(()->{
            try{
                JSONObject old=account();
                if(!old.has("pending"))return;
                JSONObject next=nativeCall(new JSONObject().put("op","callback").put("account",old).put("callback",url)).getJSONObject("account");
                JSONObject who=nativeCall(new JSONObject().put("op","identity").put("account",next));
                next.put("binding",who.getString("uid").equals(old.optString("uid"))?old.optString("binding",who.getString("uid")):UUID.randomUUID().toString());
                next.put("uid",who.getString("uid")).put("login",who.optString("login"));
                store(next);
                host.cloudNotice("");
            }catch(Exception e){host.cloudNotice(e.getMessage());}
        });
    }
    private JSONObject catalog()throws Exception{
        return new JSONObject(host.getPreferences(0).getString("cloudDocuments","{}"));
    }
    synchronized void register(String id,String name,File file)throws Exception{
        JSONObject rows=catalog();
        rows.put(id,new JSONObject().put("id",id).put("name",name).put("file",file.getAbsolutePath()));
        if(!host.getPreferences(0).edit().putString("cloudDocuments",rows.toString()).commit())throw new IOException("Ошибка сохранения каталога");
    }
    JSONArray localItems() throws Exception {
        JSONArray items=new JSONArray();
        JSONObject rows=catalog();
        for(Iterator<String> it=rows.keys();it.hasNext();){
            String id=it.next();
            JSONObject item=rows.getJSONObject(id);
            if(new File(item.getString("file")).isFile()){
                item.put("opened",host.getPreferences(0).getLong("opened:"+id,0));
                items.put(item);
            }
        }
        return items;
    }
    private File restored(String name)throws Exception{
        if(!new File(name).getName().equals(name) || !name.toLowerCase(Locale.ROOT).endsWith(".kdbx"))throw new IOException("Некорректное имя");
        File dir=new File(host.getNoBackupFilesDir(),"cloud-files/"+UUID.randomUUID());
        if(!dir.mkdirs())throw new IOException("Ошибка создания папки");
        return new File(dir,name);
    }
    void close(){queue.shutdown();}
    void request(int id,JSONObject args){
        queue.execute(()->{
            try{host.cloudReply(id,process(args));}
            catch(Exception e){host.cloudError(id,e.getMessage());}
        });
    }
    private JSONObject process(JSONObject args)throws Exception{
        String op=args.getString("op");
        JSONObject a=account();
        if(op.equals("accountStatus"))return status(a);
        if(op.equals("accountDisconnect")){a.remove("pending");a.remove("token");store(a);return status(a);}
        if(op.equals("accountConnect")){
            JSONObject begin=nativeCall(new JSONObject().put("op","authorize").put("account",a));
            JSONObject pending=begin.getJSONObject("account");
            if(a.has("uid"))pending.put("uid",a.getString("uid")).put("binding",a.optString("binding",a.getString("uid"))).put("login",a.optString("login"));
            store(pending);
            Uri url=Uri.parse(begin.getString("url"));
            if(!"https".equals(url.getScheme()) || !"oauth.yandex.ru".equals(url.getHost()))throw new IOException();
            host.runOnUiThread(()->host.startActivity(new Intent(Intent.ACTION_VIEW,url)));
            return status(a).put("message","Завершите вход в браузере");
        }
        if(a.optString("token").isEmpty())throw new IOException("Подключите Яндекс Диск");
        String action=args.getString("action"),key=args.optString("id");
        if(action.equals("identity")){
            JSONObject identity=nativeCall(new JSONObject().put("op","identity").put("account",a));
            a.put("uid",identity.getString("uid")).put("login",identity.optString("login"));store(a);return identity;
        }
        JSONObject rows=catalog(),row=rows.optJSONObject(key);
        JSONObject q=new JSONObject().put("op","library").put("account",a).put("action",action)
            .put("id",key).put("binding",a.optString("binding",a.getString("uid"))).put("stateDir",new File(host.getNoBackupFilesDir(),"cloud-state").getPath());
        if(action.equals("folders"))q.put("parent",args.optString("parent"));
        if(action.equals("discover") || action.equals("discoverProbe"))q.put("offset",args.optLong("offset"));
        if(args.has("sourceFolder"))q.put("sourceFolder",args.getString("sourceFolder"));
        if(args.has("sourceFolders"))q.put("sourceFolders",args.getJSONObject("sourceFolders"));
        if(args.has("context"))q.put("context",args.getString("context"));
        if(row!=null)q.put("file",row.getString("file"));
        if(action.equals("apply")){
            JSONObject files=new JSONObject();
            JSONArray ids=args.getJSONArray("ids");
            for(int i=0;i<ids.length();i++){
                String selected=ids.getString(i);
                String fallback=rows.getJSONObject(selected).getString("name");
                files.put(selected,args.optJSONObject("names")==null?fallback:args.getJSONObject("names").optString(selected,fallback));
            }
            q.put("files",files).put("folder",args.getString("folder"));
        }
        File destination=null;
        if(action.equals("attach") || action.equals("restore") || action.equals("versions")){
            q.put("name",args.getString("name"));
            if(action.equals("attach") || action.equals("restore")){
                destination=restored(args.getString("name"));
                if(action.equals("attach"))q.put("id",destination.toURI().toString());
                q.put("destination",destination.getPath());
                if(args.has("version"))q.put("version",args.getString("version"));
            }
        }
        KdbxDocument doc=key.startsWith("content:")?new KdbxDocument(host,Uri.parse(key)):null;
        if(doc!=null && (action.equals("sync") || action.equals("backup"))){synchronized(host){doc.refresh();}}
        JSONObject result=nativeCall(q);
        if(destination!=null){
            String newId=destination.toURI().toString();
            register(newId,destination.getName(),destination);result.put("id",newId);
        }
        if(result.optBoolean("changed") && doc!=null){synchronized(host){doc.publish();}}
        if(action.equals("status")){
            result.put("items",localItems()).put("active",host.cloudActive());
        }
        return host.finishCloud(key,result,args);
    }
}
