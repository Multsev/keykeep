package com.max.keykeep_passwords;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.Intent;
import android.graphics.Color;
import android.hardware.biometrics.BiometricManager;
import android.hardware.biometrics.BiometricPrompt;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.view.View;
import android.view.WindowManager;
import android.webkit.*;
import android.widget.TextView;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import org.json.JSONObject;
import javax.crypto.Cipher;

public final class MainActivity extends Activity {
    private static final String ORIGIN = "https://keykeep.invalid/";
    private WebView web;
    private DeviceKeys keys;
    private CloudDisk cloud;
    private String cloudId;
    private boolean showSelectedVault;
    private JSONObject navigation, attachmentRequest;
    private android.net.Uri attachmentUri;
    private static final int PICK_ATTACHMENT=9310, SAVE_ATTACHMENT=9311;
    private JSONObject pendingCloudCreation;
    String cloudActive(){return cloudId;}
    void cloudReply(int id,JSONObject result){runOnUiThread(()->{try{value(id,result);}catch(Exception ignored){}});}
    void cloudError(int id,String message){runOnUiThread(()->error(id,message==null?"Ошибка Яндекс Диска":message));}
    void cloudNotice(String message){runOnUiThread(()->{getPreferences(0).edit().putString("diskReturn",message==null?"Ошибка подключения":message).commit();if(web!=null && foreground)web.evaluateJavascript("window.cloudReturned?.()",null);});}
    synchronized JSONObject finishCloud(String id,JSONObject result,JSONObject request)throws Exception{
        if(handle!=0 && id.equals(cloudId)){
            if(result.has("base")){
                JSONObject merged=core(op("mergeCloudCopies").put("baseline",result.getString("base")).put("remote",result.getString("remote")).put("choices",request.opt("choices")));
                if(merged.has("value")){
                    JSONObject details=merged.getJSONObject("value");
                    for(java.util.Iterator<String> it=details.keys();it.hasNext();){String k=it.next();result.put(k,details.get(k));}
                }
            }
            if(result.optBoolean("changed") && core(op("reloadCloudDocument")).has("error")){core(op("lock"));result.put("locked",true);}
        }
        result.remove("base");
        return result;
    }
    private LegacyVault legacy;
    private File vault;
    private KdbxDocument document;
    private static final int OPEN_KDBX=9204, CREATE_KDBX=9205;
    private final java.util.concurrent.ExecutorService mcpWaiter=java.util.concurrent.Executors.newSingleThreadExecutor();
    private int pageGeneration;
    private long handle;
    private boolean foreground;
    private boolean reloadOnResume, parkingFromLibrary;
    private final android.content.BroadcastReceiver screenOff=new android.content.BroadcastReceiver(){
        @Override public void onReceive(android.content.Context context,Intent intent){
            parkingFromLibrary=false;
            lockForBackground();
        }
    };
    private CancellationSignal pending;
    private static final int OWNER_CREDENTIAL=9301;
    private OwnerPinRequest ownerRequest;
    private boolean ownerApproved, skipAutoPrompt;
    private android.app.AlertDialog pinDialog;

    private String oauthCallback;
    private void receiveOAuth(Intent intent){
        android.net.Uri uri=intent.getData();
        if(uri!=null && "keykeep".equals(uri.getScheme()) && "oauth".equals(uri.getHost()) && "/callback".equals(uri.getPath())){
            oauthCallback=uri.toString();
            if(cloud!=null)cloud.callback(oauthCallback);
            intent.setData(null);
        }
    }
    @Override protected void onNewIntent(Intent intent){
        super.onNewIntent(intent);receiveOAuth(intent);
        if(web!=null && foreground)web.evaluateJavascript("window.keykeepOAuthReady && window.keykeepOAuthReady()",null);
    }
    private ExchangeFiles exchange;
    private long clipboardExpiry;
    private String clipboardLabel;
    private void expireClipboard(){
        if(clipboardLabel==null || !hasWindowFocus() || android.os.SystemClock.elapsedRealtime()<clipboardExpiry)return;
        android.content.ClipboardManager board=getSystemService(android.content.ClipboardManager.class);
        android.content.ClipDescription clip=board.getPrimaryClipDescription();
        if(clip!=null && clipboardLabel.equals(clip.getLabel()))board.clearPrimaryClip();
        clipboardLabel=null;
    }
    @Override public void onWindowFocusChanged(boolean focus){
        super.onWindowFocusChanged(focus);
        if(focus)expireClipboard();
    }

    private void showContent(View content) {
        if (Build.VERSION.SDK_INT < 30) {
            setContentView(content);
            return;
        }
        getWindow().setDecorFitsSystemWindows(false);
        android.widget.FrameLayout frame = new android.widget.FrameLayout(this);
        frame.setBackgroundColor(Color.WHITE);
        content.setBackgroundColor(content == web ? Color.WHITE : Color.TRANSPARENT);
        frame.addView(content);
        frame.setOnApplyWindowInsetsListener((view, insets) -> {
            android.graphics.Insets safe = insets.getInsets(android.view.WindowInsets.Type.systemBars()
                | android.view.WindowInsets.Type.displayCutout() | android.view.WindowInsets.Type.ime());
            view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
            return android.view.WindowInsets.CONSUMED;
        });
        setContentView(frame);
        android.view.WindowInsetsController bars = getWindow().getInsetsController();
        if (bars != null) {
            bars.show(android.view.WindowInsets.Type.statusBars());
            int light = android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                | android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            getWindow().setStatusBarColor(Color.TRANSPARENT);
            getWindow().setNavigationBarColor(Color.TRANSPARENT);
            bars.setSystemBarsAppearance(light, light);
        }
        frame.requestApplyInsets();
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);registerReceiver(screenOff,new android.content.IntentFilter(Intent.ACTION_SCREEN_OFF));receiveOAuth(getIntent());
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        try {
            exchange = new ExchangeFiles(this);
            keys = new DeviceKeys(this); legacy = new LegacyVault(this);
            String selected=getPreferences(MODE_PRIVATE).getString("kdbxUri",null);
            if(selected!=null)document=new KdbxDocument(this,android.net.Uri.parse(selected));
            vault=document!=null?document.file:new File(getNoBackupFilesDir(),"vault.kdbx");
            cloud=new CloudDisk(this,keys);
            String managed=getPreferences(0).getString("cloudManaged",null);
            if(selected==null && managed!=null)vault=new File(managed);
            cloudId=selected!=null?selected:vault.toURI().toString();
            keys.selectVault(cloudId);
            cloud.register(cloudId,document!=null?document.name():vault.getName(),vault);
            if(oauthCallback!=null)cloud.callback(oauthCallback);
            handle=VaultBridge.open(bytes(vault.getPath()));
            if(handle==0)throw new IllegalStateException();
            if(VaultBridge.erasing(handle))finishErasure();
            else{
                byte[] key=keys.deviceKey(vault.exists());
                try{if(!VaultBridge.initializeDevice(handle,key))throw new IllegalStateException();}
                finally{Arrays.fill(key,(byte)0);}
            }
            if(Build.VERSION.SDK_INT<30)OwnerPinRequest.removeKey();
            web = new WebView(this);
            web.getSettings().setDomStorageEnabled(true);
            web.setBackgroundColor(Color.TRANSPARENT);
            web.getSettings().setJavaScriptEnabled(true);
            web.getSettings().setAllowFileAccess(false);
            web.getSettings().setAllowContentAccess(false);
            web.getSettings().setCacheMode(WebSettings.LOAD_NO_CACHE);
            web.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
            web.setWebViewClient(new WebViewClient() {
                @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) { return true; }
                @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                    String url = request.getUrl().toString();
                    for (String file : new String[]{"index.html","yandex-disk.png","app.css","app.js","entry.js","cloud-library.js","disk.js","mcp.js","catalog-menu.js","workspace-tools.js","workspace-preferences.js","gestures.js","finder-columns.js","connections.js","browser-session.js","folder-tree.js","metal.js","metal.css"}) {
                        if (!url.equals(ORIGIN+file)) continue;
                        try {
                            String type = file.endsWith(".png") ? "image/png" : file.endsWith(".js") ? "text/javascript" : file.endsWith(".css") ? "text/css" : "text/html";
                            return new WebResourceResponse(type,"UTF-8",getAssets().open("ui/"+file));
                        } catch (IOException e) { break; }
                    }
                    return new WebResourceResponse("text/plain","UTF-8",null);
                }
            });
            web.addJavascriptInterface(new UiBridge(),"KeyKeep");
            showContent(web);
            web.loadUrl(ORIGIN+"index.html");
        } catch (Exception | UnsatisfiedLinkError e) {
            android.util.Log.e("KeyKeep", "Startup: " + e.getClass().getSimpleName() + " at " + e.getStackTrace()[0]);
            android.widget.LinearLayout panel=new android.widget.LinearLayout(this);
            panel.setOrientation(android.widget.LinearLayout.VERTICAL);
            panel.setGravity(android.view.Gravity.CENTER);
            TextView error=new TextView(this);
            error.setText("Не удалось открыть KeyKeep");
            android.widget.Button retry=new android.widget.Button(this);
            retry.setText("Попробовать снова");
            retry.setOnClickListener(v->recreate());
            panel.addView(error);panel.addView(retry);showContent(panel);
        }
    }
    private static byte[] bytes(String value) { return value.getBytes(StandardCharsets.UTF_8); }
    private synchronized JSONObject core(JSONObject request) throws Exception {
        String name=request.getString("op");
        if(name.equals("unlock")){
            if(document!=null)document.refresh();
            exchange.key(request);
        }
        long inode=document!=null && vault.exists()?android.system.Os.stat(vault.getPath()).st_ino:0;
        JSONObject answer=new JSONObject(new String(VaultBridge.request(handle,bytes(request.toString())),StandardCharsets.UTF_8));
        if(document!=null && vault.exists() && inode!=android.system.Os.stat(vault.getPath()).st_ino)document.publish();
        if(!answer.has("error") && (name.equals("unlock") || name.equals("create") || name.equals("migrateAndroid")))
            getPreferences(0).edit().putLong("opened:"+cloudId,System.currentTimeMillis()).apply();
        return answer;
    }
    private JSONObject op(String name) throws Exception { return new JSONObject().put("op",name); }
    private void reply(int id,JSONObject answer) {
        if (web != null && foreground) web.evaluateJavascript("window.keykeepReply("+id+","+JSONObject.quote(answer.toString())+")",null);
    }
    private void error(int id,String message) {
        try { reply(id,new JSONObject().put("error",message)); } catch (Exception ignored) {}
    }
    private void value(int id,Object value) throws Exception { reply(id,new JSONObject().put("value",value)); }
    private boolean biometricAvailable() {
        if (Build.VERSION.SDK_INT>=30) return getSystemService(BiometricManager.class).canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG)==BiometricManager.BIOMETRIC_SUCCESS;
        android.hardware.fingerprint.FingerprintManager manager=getSystemService(android.hardware.fingerprint.FingerprintManager.class);
        return manager!=null && manager.isHardwareDetected() && manager.hasEnrolledFingerprints();
    }
    public final class UiBridge {
        @JavascriptInterface public void send(int id,String body) { runOnUiThread(()->dispatch(id,body)); }
    }
    private synchronized void dispatch(int id,String body) {
        if (!foreground || handle==0) return;
        try {
            JSONObject args=new JSONObject(body);
            String name=args.getString("op");
            boolean migrate=document==null && !vault.exists() && legacy.exists();
            switch (name) {
            case "rememberLocation":
                navigation=args.optJSONObject("location");value(id,true);return;
            case "readLocation":
                value(id,navigation==null?JSONObject.NULL:navigation);return;
            case "chooseAttachment":{
                if(!core(op("status")).getJSONObject("value").getBoolean("open"))throw new IOException();
                boolean export=args.optBoolean("export");
                Intent intent=new Intent(export?Intent.ACTION_CREATE_DOCUMENT:Intent.ACTION_OPEN_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE).setType(export?"application/octet-stream":"*/*");
                if(export)intent.putExtra(Intent.EXTRA_TITLE,new File(args.getString("name")).getName());
                attachmentRequest=args;attachmentUri=null;
                startActivityForResult(intent,export?SAVE_ATTACHMENT:PICK_ATTACHMENT);
                value(id,true);return;
            }
            case "finishAttachment":{
                if(attachmentRequest==null || attachmentUri==null){value(id,JSONObject.NULL);return;}
                if(!core(op("status")).getJSONObject("value").getBoolean("open"))throw new IOException();
                JSONObject task=attachmentRequest;android.net.Uri uri=attachmentUri;
                attachmentRequest=null;attachmentUri=null;
                JSONObject entry=core(op("get").put("id",task.getString("id"))).getJSONObject("value");
                if(task.optBoolean("export")){
                    if(!entry.getString("updatedAt").equals(task.getString("updatedAt"))){error(id,"Запись изменилась. Выберите вложение снова");return;}
                    JSONObject source=entry;
                    if(task.has("index"))source=new JSONObject(entry.getJSONArray("history").getJSONObject(task.getInt("index")).getString("values"));
                    byte[] content=android.util.Base64.decode(source.getJSONObject("attachments").getJSONObject(task.getString("name")).getString("data"),android.util.Base64.DEFAULT);
                    try(OutputStream out=getContentResolver().openOutputStream(uri,"rwt")){
                        if(out==null)throw new IOException();
                        out.write(content);
                    }finally{Arrays.fill(content,(byte)0);}
                }else{
                    String fileName=exchange.name(uri);
                    if(entry.optJSONObject("attachments")!=null && entry.getJSONObject("attachments").has(fileName)){error(id,"Вложение с таким именем уже есть");return;}
                    byte[] content=exchange.read(uri,16<<20);
                    JSONObject file=new JSONObject().put("protected",true).put("data",android.util.Base64.encodeToString(content,android.util.Base64.NO_WRAP));
                    Arrays.fill(content,(byte)0);
                    JSONObject save=op("save").put("id",task.getString("id")).put("expectedUpdated",task.getString("updatedAt")).put("values",entry)
                        .put("attachmentChanges",new JSONObject().put(fileName,file)).put("time",java.time.Instant.now().toString());
                    JSONObject saved=core(save);
                    if(saved.has("error")){reply(id,saved);return;}
                }
                value(id,task.getString("id"));return;
            }
            case "mergeCloudCopies":error(id,"Недоступно");return;
            case "localCatalog":value(id,cloud.localItems());return;
            case "cloudOpenLocal":{
                JSONObject rows=new JSONObject(getPreferences(0).getString("cloudDocuments","{}"));
                String chosen=args.getString("id");
                JSONObject item=rows.getJSONObject(chosen);
                File selectedFile=new File(item.getString("file"));
                KdbxDocument selectedDoc=chosen.startsWith("content:")?new KdbxDocument(this,android.net.Uri.parse(chosen)):null;
                if(selectedDoc!=null){
                    selectedDoc.refresh();
                    if(chosen.equals(cloudId) && core(op("status")).getJSONObject("value").optBoolean("open")
                        && core(op("reloadCloudDocument")).has("error"))core(op("lock"));
                }
                if(!chosen.equals(cloudId)){
                    long next=VaultBridge.open(bytes(selectedFile.getPath()));
                    if(next==0)throw new IOException();
                    try{
                        byte[] device=keys.deviceKey(false);
                        try{if(!VaultBridge.initializeDevice(next,device))throw new IOException();}
                        finally{Arrays.fill(device,(byte)0);}
                        android.content.SharedPreferences.Editor prefs=getPreferences(0).edit();
                        if(selectedDoc!=null)prefs.putString("kdbxUri",chosen).remove("cloudManaged");
                        else prefs.remove("kdbxUri").putString("cloudManaged",selectedFile.getPath());
                        if(!prefs.commit())throw new IOException();
                        cancelPrompt();keys.selectVault(chosen);navigation=null;attachmentRequest=null;
                        synchronized(this){VaultBridge.close(handle);handle=next;next=0;cloudId=chosen;vault=selectedFile;document=selectedDoc;}
                        exchange.clear();
                    }finally{if(next!=0)VaultBridge.close(next);}
                }
                showSelectedVault=true;value(id,true);web.loadUrl(ORIGIN+"index.html");return;
            }
            case "cloudLibrary":case "accountConnect":case "accountStatus":case "accountDisconnect":
                cloud.request(id,args);return;
            case "mcpWait":{
                int generation=pageGeneration;
                long signal=VaultBridge.mcpSignal(handle);
                if(signal==0){value(id,false);return;}
                mcpWaiter.execute(()->{VaultBridge.waitSignal(signal);runOnUiThread(()->{
                    if(generation==pageGeneration)try{value(id,true);}catch(Exception ignored){}
                });});return;
            }
            case "consumeCloudReturn":{
                String result=getPreferences(0).getString("diskReturn",null);
                getPreferences(0).edit().remove("diskReturn").commit();
                value(id,new JSONObject().put("returned",result!=null).put("message",result==null?"":result));return;
            }
            case "cloudCreatedBinding":{
                JSONObject draft=new JSONObject(getPreferences(0).getString("cloudDraft","{}"));
                getPreferences(0).edit().remove("cloudDraft").apply();
                value(id,cloudId.equals(draft.optString("id"))?draft:new JSONObject());return;
            }
            case "createDocument":case "openDocument":
                pendingCloudCreation=args.has("cloudFolder")?new JSONObject().put("folder",args.getString("cloudFolder")).put("context",args.getString("cloudContext")):null;
                boolean createDocument=name.equals("createDocument");
                Intent select=new Intent(createDocument?Intent.ACTION_CREATE_DOCUMENT:Intent.ACTION_OPEN_DOCUMENT).setType("*/*").addCategory(Intent.CATEGORY_OPENABLE);
                select.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
                if(createDocument)select.putExtra(Intent.EXTRA_TITLE,"KeyKeep.kdbx");
                startActivityForResult(select,createDocument?CREATE_KDBX:OPEN_KDBX);value(id,true);return;
            case "beginErase":error(id,"Недоступно");return;
            case "eraseVault":
                JSONObject auth=core(args.put("op","beginErase"));
                if(auth.has("error")){reply(id,auth);return;}
                try{finishErasure();value(id,JSONObject.NULL);}
                catch(Exception e){error(id,"Откройте KeyKeep повторно для завершения удаления");}
                return;
            case "diskConnect":
                JSONObject authorized=core(op("diskAuthorize"));
                if(authorized.has("error")){reply(id,authorized);return;}
                android.net.Uri uri=android.net.Uri.parse(authorized.getString("value"));
                if(!"https".equals(uri.getScheme()) || !"oauth.yandex.ru".equals(uri.getHost()))throw new IllegalArgumentException();
                value(id,JSONObject.NULL);startActivity(new Intent(Intent.ACTION_VIEW,uri));return;
            case "consumeOAuth":
                if(oauthCallback==null || !core(op("status")).getJSONObject("value").getBoolean("open")){value(id,false);return;}
                String raw=oauthCallback;oauthCallback=null;
                JSONObject exchanged=core(op("diskCallback").put("callback",raw));
                if(exchanged.has("error"))reply(id,exchanged);else value(id,true);return;
            case "openWebsite":
                if(!core(op("status")).getJSONObject("value").getBoolean("open")){error(id,"Хранилище заблокировано");return;}
                android.net.Uri site=android.net.Uri.parse(args.getString("url"));
                if(!("https".equals(site.getScheme()) || "http".equals(site.getScheme())) ||
                    site.getHost()==null || site.getUserInfo()!=null){error(id,"Некорректный адрес сайта");return;}
                try{startActivity(new Intent(Intent.ACTION_VIEW,site).addCategory(Intent.CATEGORY_BROWSABLE));value(id,JSONObject.NULL);}
                catch(android.content.ActivityNotFoundException e){error(id,"Не удалось открыть браузер");}
                return;
            case "clipboardLifetime":{
                int seconds=args.optInt("seconds",getPreferences(0).getInt("clipboardSeconds",30));
                if(seconds!=15 && seconds!=30 && seconds!=60)throw new IllegalArgumentException();
                if(args.has("seconds"))getPreferences(0).edit().putInt("clipboardSeconds",seconds).apply();
                value(id,seconds);return;
            }
            case "copyField":
                if(!core(op("status")).getJSONObject("value").getBoolean("open")){error(id,"Хранилище заблокировано");return;}
                boolean secret=args.optBoolean("protected");
                String label="KeyKeep "+java.util.UUID.randomUUID();
                android.content.ClipData clip=android.content.ClipData.newPlainText(label,args.getString("text"));
                if(secret){
                    android.os.PersistableBundle extras=new android.os.PersistableBundle();
                    extras.putBoolean("android.content.extra.IS_SENSITIVE",true);
                    clip.getDescription().setExtras(extras);
                }
                getSystemService(android.content.ClipboardManager.class).setPrimaryClip(clip);
                clipboardLabel=secret?label:null;
                if(secret){long delay=getPreferences(0).getInt("clipboardSeconds",30)*1000L;clipboardExpiry=android.os.SystemClock.elapsedRealtime()+delay;web.postDelayed(this::expireClipboard,delay);}
                value(id,JSONObject.NULL);return;
            case "fileStatus": value(id,exchange.status());return;
            case "clearExchange": exchange.clear();value(id,JSONObject.NULL);return;
            case "pickDatabase":case "pickKeyfile":
                value(id,JSONObject.NULL);exchange.pick(name.equals("pickDatabase")?ExchangeFiles.DATABASE:ExchangeFiles.KEYFILE);return;
            case "createFromFile":case "readDatabase":case "writeDatabase":
                if(migrate && name.equals("createFromFile")){error(id,"Введите PIN прежнего хранилища");return;}
                boolean importing=!name.equals("writeDatabase");
                exchange.prepare(args,importing);
                if(name.equals("createFromFile"))args.put("op","createFromKdbx");
                JSONObject result=core(args);
                if(result.has("error")){reply(id,result);return;}
                if(importing){exchange.clear();reply(id,result);}
                else {value(id,JSONObject.NULL);exchange.export(result.getString("value"));}
                return;
            case "status":
                JSONObject status=core(args);
                status.getJSONObject("value").put("activeId",cloudId).put("showSelected",showSelectedVault || migrate);showSelectedVault=false;
                if(document==null && vault.isFile())status.getJSONObject("value").put("documentName",vault.getName());
                if(document!=null)status.getJSONObject("value").put("documentName",document.name());
                if (migrate) status.getJSONObject("value").put("exists",true);
                reply(id,status); return;
            case "create":
                if (migrate) {error(id,"Введите PIN прежнего хранилища");return;}
                break;
            case "unlock":
                if (migrate) args=legacy.migration(args.getString("pin"));
                break;
            case "createFromKdbx":case "migrateAndroid": error(id,"Недоступно");return;
            case "bioStatus":
                boolean canAutoPrompt=!skipAutoPrompt;skipAutoPrompt=false;
                value(id,new JSONObject().put("available",biometricAvailable()).put("offerChecked",getPreferences(0).getBoolean("bioOffer:"+cloudId,true)).put("enabled",keys.has(DeviceKeys.BIO)).put("autoPrompt",canAutoPrompt && keys.has(DeviceKeys.BIO) && getPreferences(MODE_PRIVATE).getBoolean("bioAutoPrompt:"+cloudId,getPreferences(0).getBoolean("bioAutoPrompt",true))));return;
            case "setBioOffer":
                getPreferences(0).edit().putBoolean("bioOffer:"+cloudId,args.getBoolean("checked")).apply();value(id,true);return;
            case "setBioAutoPrompt":
                if(!keys.has(DeviceKeys.BIO) || !core(op("status")).getJSONObject("value").getBoolean("open")){
                    error(id,"Откройте хранилище и включите вход по отпечатку");return;
                }
                getPreferences(MODE_PRIVATE).edit().putBoolean("bioAutoPrompt:"+cloudId,args.getBoolean("enabled")).apply();
                value(id,JSONObject.NULL);return;
            case "bioEnable": biometric(id,true);return;
            case "bioDisable": case "changePin":
                JSONObject proof=core(op("verifyPin").put("currentPin",args.optString("currentPin")));
                if (proof.has("error")) {reply(id,proof);return;}
                if (name.equals("changePin") && args.optString("newPin").isEmpty()) {error(id,"Введите PIN");return;}
                keys.disableBiometric();
                if (name.equals("bioDisable")) {getPreferences(0).edit().putBoolean("bioOffer:"+cloudId,false).apply();value(id,JSONObject.NULL);return;}
                break;
            case "bioUnlock": biometric(id,false);return;
            case "showPin":
                if (!core(op("status")).getJSONObject("value").getBoolean("open")) {error(id,"Хранилище заблокировано");return;}
                confirmOwner(id);return;
            case "lock": cancelPrompt();break;
            }
            reply(id,core(args));
        } catch (IOException e) { error(id,"Не удалось сохранить или прочитать KDBX. Проверьте доступ и внешние изменения файла."); } catch (Exception e) { error(id,"Не удалось выполнить операцию. Проверьте настройки защиты устройства."); }
    }
    private void finishErasure() throws Exception {
        cancelPrompt();oauthCallback=null;exchange.clear();
        legacy.erase();
        getPreferences(MODE_PRIVATE).edit().remove("bioAutoPrompt").apply();
        byte[] fresh=keys.replaceDeviceKey();
        try{if(!VaultBridge.finishErasure(handle,fresh))throw new IllegalStateException();}
        finally{Arrays.fill(fresh,(byte)0);}
    }
    private void cancelPrompt() { if(pending!=null)pending.cancel();pending=null; }
    private void confirmOwner(int id) throws Exception {
        if (pending!=null) {error(id,"Подтверждение уже открыто");return;}
        if (Build.VERSION.SDK_INT < 30) {
            if(ownerRequest!=null){error(id,"Подтверждение уже открыто");return;}
            Intent intent=getSystemService(KeyguardManager.class).createConfirmDeviceCredentialIntent(
                "Показать мастер-PIN KeyKeep","Подтвердите блокировку экрана устройства");
            if(intent==null){error(id,"Настройте блокировку экрана Android для просмотра PIN");return;}
            byte[] pin=VaultBridge.authenticatedPin(handle);
            if(pin==null){error(id,"Хранилище заблокировано");return;}
            try{
                OwnerPinRequest request=OwnerPinRequest.prepare(pin);
                ownerRequest=request;skipAutoPrompt=true;
                startActivityForResult(intent,OWNER_CREDENTIAL);
                web.postDelayed(()->{if(ownerRequest==request)discardOwnerRequest();},OwnerPinRequest.TIMEOUT_MS);
            }catch(Exception e){discardOwnerRequest();throw e;}
            finally{Arrays.fill(pin,(byte)0);}
            return;
        }
        CancellationSignal signal=new CancellationSignal();pending=signal;
        BiometricPrompt prompt=new BiometricPrompt.Builder(this).setTitle("Показать мастер-PIN")
            .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG | BiometricManager.Authenticators.DEVICE_CREDENTIAL).build();
        prompt.authenticate(signal,getMainExecutor(),new BiometricPrompt.AuthenticationCallback(){
            @Override public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                if (pending!=signal || !foreground) return; pending=null;
                byte[] pin=VaultBridge.authenticatedPin(handle);
                if (pin==null) {error(id,"Хранилище заблокировано");return;}
                try {value(id,new String(pin,StandardCharsets.UTF_8));} catch(Exception e){error(id,"Просмотр отменён");}
                finally {Arrays.fill(pin,(byte)0);}
            }
            @Override public void onAuthenticationError(int code,CharSequence message){if(pending==signal){pending=null;error(id,"Просмотр отменён");}}
        });
    }
    private void biometricCancelled(int id,boolean enroll){
        if(enroll){error(id,"Включение отпечатка отменено");return;}
        try{value(id,"cancelled");}catch(Exception e){error(id,"Вход отменён");}
    }
    private void biometric(int id,boolean enroll) throws Exception {
        if(pending!=null || !biometricAvailable()){error(id,"Биометрия недоступна");return;}
        if(enroll && !core(op("status")).getJSONObject("value").getBoolean("open")){error(id,"Хранилище заблокировано");return;}
        Cipher cipher=keys.cipher(DeviceKeys.BIO,enroll);
        CancellationSignal signal=new CancellationSignal();
        BiometricPrompt.Builder builder=new BiometricPrompt.Builder(this)
            .setTitle(enroll?"Включить вход по отпечатку":"Открыть KeyKeep")
            .setNegativeButton("Отмена",getMainExecutor(),(dialog,which)->{if(pending==signal){pending=null;biometricCancelled(id,enroll);}});
        if(Build.VERSION.SDK_INT>=30)builder.setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG);
        pending=signal;
        builder.build().authenticate(new BiometricPrompt.CryptoObject(cipher),signal,getMainExecutor(),new BiometricPrompt.AuthenticationCallback(){
            private int failures;
            @Override public void onAuthenticationFailed(){
                if(!enroll && pending==signal && ++failures>=3){
                    pending=null;
                    signal.cancel();
                    error(id,"Отпечаток не распознан. Введите PIN.");
                }
            }
            @Override public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result){
                if(pending!=signal || !foreground)return;pending=null;
                try {
                    Cipher approved=result.getCryptoObject().getCipher();
                    if(enroll){
                        byte[] pin=VaultBridge.authenticatedPin(handle);
                        if(pin==null){error(id,"Хранилище заблокировано");return;}
                        try{keys.store(DeviceKeys.BIO,approved,pin);}finally{Arrays.fill(pin,(byte)0);}
                        getPreferences(MODE_PRIVATE).edit().putBoolean("bioAutoPrompt:"+cloudId,true).apply();value(id,JSONObject.NULL);}
                    else {
                        byte[] clear=keys.recover(DeviceKeys.BIO,approved);
                        try {reply(id,core(op("unlock").put("pin",new String(clear,StandardCharsets.UTF_8))));}
                        finally {Arrays.fill(clear,(byte)0);}
                    }
                }catch(Exception e){error(id,"Войдите по PIN и настройте отпечаток повторно");}
            }
            @Override public void onAuthenticationError(int code,CharSequence message){if(pending==signal){
                pending=null;
                if(code==BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED || code==BiometricPrompt.BIOMETRIC_ERROR_CANCELED)biometricCancelled(id,enroll);
                else error(id,"Отпечаток не подтверждён. Введите PIN.");
            }}
        });
    }
    private void discardOwnerRequest(){
        if(ownerRequest!=null)ownerRequest.discard();
        ownerRequest=null;ownerApproved=false;
    }
    @Override protected void onPostResume(){
        super.onPostResume();
        if(!ownerApproved || ownerRequest==null)return;
        try{
            byte[] pin=ownerRequest.recover();
            try{
                TextView text=new TextView(this);
                text.setPadding(32,20,32,20);text.setText(new String(pin,StandardCharsets.UTF_8));
                android.app.AlertDialog dialog=new android.app.AlertDialog.Builder(this)
                    .setTitle("Мастер-PIN KeyKeep").setView(text).setPositiveButton("Закрыть",null).create();
                dialog.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
                dialog.setOnDismissListener(d->{text.setText("");if(pinDialog==dialog)pinDialog=null;});
                pinDialog=dialog;dialog.show();web.postDelayed(dialog::dismiss,10000);
            }finally{Arrays.fill(pin,(byte)0);}
        }catch(Exception e){
            android.widget.Toast.makeText(this,"Просмотр PIN завершён",android.widget.Toast.LENGTH_SHORT).show();
        }finally{discardOwnerRequest();}
    }
    @Override protected synchronized void onActivityResult(int request,int code,Intent data){
        super.onActivityResult(request,code,data);
        if(request==PICK_ATTACHMENT || request==SAVE_ATTACHMENT){
            attachmentUri=code==RESULT_OK && data!=null?data.getData():null;
            if(attachmentUri==null)attachmentRequest=null;
            return;
        }
        if((request==OPEN_KDBX || request==CREATE_KDBX) && code!=RESULT_OK){pendingCloudCreation=null;return;}
        if((request==OPEN_KDBX || request==CREATE_KDBX) && code==RESULT_OK && data!=null && data.getData()!=null){
            try{
                android.net.Uri uri=data.getData();
                getContentResolver().takePersistableUriPermission(uri,Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                KdbxDocument selected=new KdbxDocument(this,uri);
                if(request==CREATE_KDBX)selected.prepareEmpty();else selected.refresh();
                if(!selected.file.equals(vault)){
                    long next=VaultBridge.open(bytes(selected.file.getPath()));
                    if(next==0)throw new IOException();
                    try{
                        byte[] device=keys.deviceKey(false);
                        try{if(!VaultBridge.initializeDevice(next,device))throw new IOException();}
                        finally{Arrays.fill(device,(byte)0);}
                        if(!getPreferences(MODE_PRIVATE).edit().putString("kdbxUri",uri.toString()).commit())throw new IOException();
                        VaultBridge.close(handle);
                        handle=next;
                        next=0;
                        document=selected;
                        vault=selected.file;
                        cloudId=uri.toString();cancelPrompt();keys.selectVault(cloudId);navigation=null;attachmentRequest=null;cloud.register(cloudId,selected.name(),vault);
                        if(request==CREATE_KDBX && pendingCloudCreation!=null)getPreferences(0).edit().putString("cloudDraft",pendingCloudCreation.put("id",cloudId).toString()).commit();
                        pendingCloudCreation=null;
                        exchange.clear();
                    }finally{if(next!=0)VaultBridge.close(next);}
                }
                showSelectedVault=true;reloadOnResume=true;
            }catch(Exception e){android.widget.Toast.makeText(this,"Не удалось открыть KDBX для чтения и записи",android.widget.Toast.LENGTH_LONG).show();}
            return;
        }
        if(request==OWNER_CREDENTIAL){
            if(code==RESULT_OK && ownerRequest!=null)ownerApproved=true;
            else discardOwnerRequest();
            // Rebuild the gate even if a vendor credential window did not stop this activity.
            if(handle!=0)try{core(op("lock"));reloadOnResume=true;}catch(Exception ignored){}
            return;
        }
        if(exchange!=null && request>=ExchangeFiles.DATABASE && request<=ExchangeFiles.EXPORT){
            if(request==ExchangeFiles.KEYFILE && reloadOnResume && vault.isFile())showSelectedVault=true;
            exchange.result(request,code==RESULT_OK && data!=null?data.getData():null);
            web.evaluateJavascript("window.refreshStartupFiles && window.refreshStartupFiles()",null);
        }
    }
    @Override protected void onResume(){
        super.onResume();foreground=true;parkingFromLibrary=false;
        if(!reloadOnResume && attachmentUri!=null && web!=null)web.post(()->web.evaluateJavascript("window.completeMobileAttachment?.()",null));
        if(reloadOnResume && web!=null){
            reloadOnResume=false;
            web.loadUrl(ORIGIN+"index.html");
            web.setVisibility(android.view.View.VISIBLE);
        }
    }
    @Override protected void onStop(){
        pageGeneration++;
        foreground=false;cancelPrompt();if(pinDialog!=null)pinDialog.dismiss();
        if(!parkingFromLibrary)lockForBackground();
        super.onStop();
    }
    private void lockForBackground(){
        cancelPrompt();
        if(handle!=0 && web!=null)try{
            core(op("lock"));web.setVisibility(android.view.View.INVISIBLE);web.loadUrl("about:blank");reloadOnResume=true;
            if(foreground){reloadOnResume=false;web.loadUrl(ORIGIN+"index.html");web.setVisibility(android.view.View.VISIBLE);}
        }catch(Exception ignored){}
    }
    @Override protected synchronized void onDestroy(){
        unregisterReceiver(screenOff);foreground=false;cancelPrompt();discardOwnerRequest();if(web!=null)web.destroy();if(handle!=0)VaultBridge.close(handle);handle=0;mcpWaiter.shutdown();if(cloud!=null)cloud.close();super.onDestroy();
    }
    @Override public void onBackPressed(){
        if(web!=null)web.evaluateJavascript("window.keykeepBack && window.keykeepBack()",result->{
            if(!foreground || isFinishing())return;
            if("\"home\"".equals(result)){
                try{core(op("mcpStop"));}catch(Exception ignored){}
                parkingFromLibrary=true;
                if(!moveTaskToBack(true))parkingFromLibrary=false;
            }
        });
        else super.onBackPressed();
    }
}
