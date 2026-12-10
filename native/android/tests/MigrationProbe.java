package com.max.keykeep.tests;
import android.app.*;
import android.os.Bundle;
import android.content.Intent;
import android.view.*;
import android.webkit.WebView;
import java.util.concurrent.*;

/** UI acceptance on a dedicated emulator previously seeded with the Flutter repository. */
public final class MigrationProbe extends Instrumentation {
    private WebView web;
    private boolean cloudTest, acceptance;
    private boolean testFingerprint, testImport, testErase, verifyErase, legacyPin;
    @Override public void onCreate(Bundle args){
        super.onCreate(args);
        cloudTest=args!=null && "true".equals(args.getString("cloud"));
        testFingerprint=args!=null && "true".equals(args.getString("fingerprint"));
        acceptance=args!=null && "true".equals(args.getString("acceptance"));
        testImport=args!=null && "true".equals(args.getString("firstImport"));
        testErase=args!=null && "true".equals(args.getString("eraseFixture"));
        verifyErase=args!=null && "true".equals(args.getString("verifyErase"));
        legacyPin=args!=null && "true".equals(args.getString("legacyPin"));
        start();
    }
    private WebView find(View v){
        if(v instanceof WebView)return (WebView)v;
        if(v instanceof ViewGroup){
            ViewGroup g=(ViewGroup)v;
            for(int i=0;i<g.getChildCount();i++){WebView result=find(g.getChildAt(i));if(result!=null)return result;}
        }
        return null;
    }
    private String evaluate(String js)throws Exception{
        CompletableFuture<String> future=new CompletableFuture<>();
        if(web==null)throw new AssertionError("WebView missing after launch");
        runOnMainSync(()->web.evaluateJavascript(js,future::complete));
        return future.get(10,TimeUnit.SECONDS);
    }
    private void waitFor(String condition)throws Exception{
        for(int i=0;i<120;i++){if("true".equals(evaluate(condition)))return;Thread.sleep(200);}
        throw new AssertionError("Timed out at "+condition+"; gate="+evaluate("typeof el==='function' && [el('gate').hidden,el('bioUnlock').hidden,el('bioUnlock').disabled,pendingAutoUnlock,document.hidden,document.hasFocus(),bioState.enabled,bioState.autoPrompt,el('settingsMessage').textContent,el('eraseDialog').open, el('eraseMessage').textContent,el('message').textContent,innerWidth,el('entries').clientHeight,el('entries').scrollHeight,el('entries').scrollTop].join('|')"));
    }
    private android.view.accessibility.AccessibilityNodeInfo picker(String title)throws Exception{
        for(int i=0;i<100;i++){
            android.view.accessibility.AccessibilityNodeInfo root=getUiAutomation().getRootInActiveWindow();
            if(root!=null && String.valueOf(root.getPackageName()).contains("documentsui")){
                if(title==null)return root;
                for(android.view.accessibility.AccessibilityNodeInfo node:root.findAccessibilityNodeInfosByText(title)){
                    if(title.contentEquals(node.getText()==null?"":node.getText()))return node;
                }
            }
            Thread.sleep(100);
        }
        throw new AssertionError("System picker missing "+title);
    }
    private void tapPicker(String name)throws Exception{
        for(int attempt=0;attempt<4;attempt++){
            android.view.accessibility.AccessibilityNodeInfo n=picker(name);
            getUiAutomation().waitForIdle(300,3000);
            n=picker(name);
            android.view.accessibility.AccessibilityNodeInfo row=n;
            while(row!=null && !row.isClickable())row=row.getParent();
            if(row!=null && row.isEnabled()){row.performAction(android.view.accessibility.AccessibilityNodeInfo.ACTION_CLICK);return;}
            android.graphics.Rect bounds=new android.graphics.Rect();
            n.getBoundsInScreen(bounds);
            long down=android.os.SystemClock.uptimeMillis();
            for(int action:new int[]{MotionEvent.ACTION_DOWN,MotionEvent.ACTION_UP}){
                MotionEvent tap=MotionEvent.obtain(down,android.os.SystemClock.uptimeMillis(),action,bounds.centerX(),bounds.centerY(),0);
                tap.setSource(android.view.InputDevice.SOURCE_TOUCHSCREEN);
                try{getUiAutomation().injectInputEvent(tap,true);}finally{tap.recycle();}
            }
            for(int i=0;i<12;i++){
                Thread.sleep(100);
                android.view.accessibility.AccessibilityNodeInfo root=getUiAutomation().getRootInActiveWindow();
                if(root!=null && "com.max.keykeep_passwords".contentEquals(root.getPackageName()))return;
            }
            Thread.sleep(200);
        }
        throw new AssertionError("Cannot select "+name);
    }
    private void openFixture(String filename)throws Exception{
        evaluate("el('androidAddDocument').open=true;el('androidOpenDocument').click()");
        tapPicker(filename);
        waitFor("typeof el==='function' && !el('access').hidden && el('activeVaultName').textContent==='"+filename+"'");
    }
    private void unlockFixture()throws Exception{
        waitFor("typeof el==='function' && !el('gate').hidden && !el('access').hidden && !el('pin').disabled");
        evaluate("el('pin').value='fixture-password';el('enter').click()");
        waitFor("!el('vault').hidden && !mobileRestoring");
    }
    private void searchFixture()throws Exception{
        evaluate("el('search').value='example';el('search').dispatchEvent(new Event('input'))");
        waitFor("el('rows').innerText.includes('Original') && el('rows').innerText.includes('ImportFixture')");
        evaluate("el('rows').querySelector('[data-entry]').click()");
        waitFor("current?.title==='ImportFixture' && document.body.dataset.screen==='detail'");
    }
    private void testPickAttachment(Activity activity)throws Exception{
        android.content.ContentResolver resolver=activity.getContentResolver();
        String filename="note-"+System.nanoTime()+".txt";
        android.content.ContentValues metadata=new android.content.ContentValues();
        metadata.put("_display_name",filename);metadata.put("mime_type","text/plain");metadata.put("relative_path","Download/");
        android.net.Uri uri=resolver.insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI,metadata);
        try{
            try(java.io.OutputStream out=resolver.openOutputStream(uri)){out.write("sample text".getBytes("UTF-8"));}
            evaluate("el('filesTab').click();el('attachFile').click()");
            tapPicker(filename);
            waitFor("typeof el==='function' && ((!el('gate').hidden && !el('access').hidden) || current?.attachments?.['"+filename+"']?.data==='c2FtcGxlIHRleHQ=')");
            if("false".equals(evaluate("el('gate').hidden")))unlockFixture();
            waitFor("current?.attachments?.['"+filename+"']?.data==='c2FtcGxlIHRleHQ=' && !el('entryAttachments').hidden");
            evaluate("Array.from(el('attachmentList').children).find(b=>b.textContent.includes('"+filename+"')).querySelector('button').click()");
            waitFor("el('attachmentPreview').innerText.includes('sample text')");
            evaluate("el('attachmentPreview').close()");
        }finally{resolver.delete(uri,null,null);}
    }
    private void secondVault(String original)throws Exception{
        evaluate("el('lock').click()");waitFor("!el('gate').hidden && !el('bioUnlock').hidden");
        evaluate("el('androidAddDocument').open=true;el('androidCreateDocument').click()");
        android.view.accessibility.AccessibilityNodeInfo root=picker(null);
        getUiAutomation().waitForIdle(300,3000);
        root=picker(null);
        java.util.List<android.view.accessibility.AccessibilityNodeInfo> names=new java.util.ArrayList<>();names.add(root);
        boolean named=false;
        for(int i=0;i<names.size();i++){
            android.view.accessibility.AccessibilityNodeInfo n=names.get(i);
            for(int j=0;j<n.getChildCount();j++){android.view.accessibility.AccessibilityNodeInfo child=n.getChild(j);if(child!=null)names.add(child);}
            if(!n.isEditable())continue;
            Bundle text=new Bundle();
            text.putCharSequence(android.view.accessibility.AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,"KeyKeep-second-"+System.nanoTime()+".kdbx");
            named=n.performAction(android.view.accessibility.AccessibilityNodeInfo.ACTION_SET_TEXT,text);
            if(named)break;
        }
        if(!named)throw new AssertionError("Cannot name the second database");
        tapPicker("SAVE");
        waitFor("typeof el==='function' && !exists && !el('access').hidden && el('activeVaultName').textContent.endsWith('.kdbx') && el('bioUnlock').hidden");
        evaluate("el('pin').value=el('repeat').value='second-password';el('enter').click()");
        waitFor("!el('vault').hidden && !mobileRestoring && !el('tree').childElementCount");
        evaluate("el('lock').click()");waitFor("!el('gate').hidden && !el('pin').disabled && el('bioUnlock').hidden");
        openFixture(original);
        waitFor("!el('bioUnlock').hidden && el('pin').disabled");
        evaluate("el('bioUnlock').click()");promptAction("finger");
        waitFor("!el('vault').hidden && el('tree').textContent.includes('Original')");
    }
    private void importOnFirstRun(Activity activity,Intent intent)throws Exception{
        waitFor("typeof el==='function' && !el('androidOpenDocument').hidden");
        android.content.ContentResolver resolver=getTargetContext().getContentResolver();
        String filename="KeyKeep-QA-"+System.currentTimeMillis()+".kdbx";
        android.content.ContentValues metadata=new android.content.ContentValues();
        metadata.put("_display_name",filename);
        metadata.put("mime_type","application/octet-stream");
        metadata.put("relative_path","Download/");
        metadata.put("is_pending",1);
        android.net.Uri uri=resolver.insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI,metadata);
        try{
            try(java.io.InputStream in=getContext().getAssets().open("fixture.kdbx");java.io.OutputStream out=resolver.openOutputStream(uri)){
                byte[] buf=new byte[8192];int n;
                while((n=in.read(buf))!=-1)out.write(buf,0,n);
            }
            metadata.clear();metadata.put("is_pending",0);resolver.update(uri,metadata,null,null);
            evaluate("el('androidAddDocument').open=true;el('androidCreateDocument').click()");
            picker("SAVE");
            getUiAutomation().waitForIdle(300,3000);
            getUiAutomation().performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK);
            for(int attempt=0;attempt<50;attempt++){
                android.view.accessibility.AccessibilityNodeInfo window=getUiAutomation().getRootInActiveWindow();
                if(window!=null && "com.max.keykeep_passwords".contentEquals(window.getPackageName()))break;
                Thread.sleep(100);
            }
            getUiAutomation().waitForIdle(300,3000);
            waitFor("typeof el==='function' && !el('access').hidden");
            openFixture(filename);
            evaluate("el('pin').value='wrong';el('enter').click()");
            waitFor("el('message').textContent.includes('пароль')");
            try(java.io.InputStream fresh=resolver.openInputStream(uri);java.io.InputStream initial=getContext().getAssets().open("fixture.kdbx")){
                if(!java.util.Arrays.equals(hash(fresh),hash(initial)))throw new AssertionError("Wrong password modified KDBX");
            }
            unlockFixture();
            evaluate("call('addFolder',{parent:'root',name:'Direct write'}).then(()=>window.testSaved=true)");
            waitFor("window.testSaved===true");
            try(java.io.InputStream fresh=resolver.openInputStream(uri); java.io.InputStream initial=getContext().getAssets().open("fixture.kdbx")){
                if(java.util.Arrays.equals(hash(fresh),hash(initial)))throw new AssertionError("Provider still holds initial bytes");
            }
            evaluate("el('lock').click()");
            waitFor("!el('gate').hidden && exists");
            evaluate("el('pin').value='fixture-password';el('enter').click()");
            waitFor("!el('vault').hidden && el('tree').textContent.includes('Direct write')");
            if(!acceptance)return;
            waitFor("!mobileRestoring");
            evaluate("Array.from(el('tree').children).find(b=>b.textContent.includes('Original')).click()");
            waitFor("el('rows').innerText.includes('Nested')");
            evaluate("el('rows').querySelector('button').click()");
            waitFor("el('entriesTitle').textContent==='Nested' && el('rows').children.length===25");
            evaluate("el('entries').scrollTop=el('entries').scrollHeight");
            waitFor("el('entries').scrollTop>100 && mobileOffsets.get(folder+'|')>100");
            evaluate("window.listPosition=el('entries').scrollTop;el('rows').lastChild.click()");
            waitFor("document.body.dataset.screen==='detail' && current?.title==='Row 25'");
            getUiAutomation().performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK);
            waitFor("document.body.dataset.screen==='entries' && Math.abs(el('entries').scrollTop-window.listPosition)<2");
            getUiAutomation().performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK);
            waitFor("el('entriesTitle').textContent==='Original'");
            getUiAutomation().performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK);
            waitFor("document.body.dataset.screen==='folders'");
            evaluate("Array.from(el('tree').children).find(b=>b.textContent.includes('Direct write')).click()");
            waitFor("el('entriesTitle').textContent==='Direct write'");
            searchFixture();
            waitFor("el('password').readOnly && el('password').type==='password' && current.history.length>=1 && current.attachments['sample.bin'].data==='AP8M'");
            getUiAutomation().performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK);
            waitFor("document.body.dataset.screen==='entries' && el('search').value==='example'");
            evaluate("el('search').value='';el('search').dispatchEvent(new Event('input'))");
            waitFor("el('entriesTitle').textContent==='Direct write' && !el('rows').childElementCount");
            searchFixture();
            evaluate("el('username').click()");
            waitFor("el('username').parentNode.textContent.includes('Скопировано')");
            android.content.ClipboardManager clipboard=activity.getSystemService(android.content.ClipboardManager.class);
            if(!"example".contentEquals(clipboard.getPrimaryClip().getItemAt(0).getText()))throw new AssertionError("Wrong copied field");
            evaluate("el('mobileClipboard').value='15';el('mobileClipboard').dispatchEvent(new Event('change'));el('password').click()");
            waitFor("el('password').parentNode.textContent.includes('Скопировано') && el('password').type==='password'");
            if(!"synthetic".contentEquals(clipboard.getPrimaryClip().getItemAt(0).getText()))throw new AssertionError("Wrong password copied");
            Thread.sleep(15500);
            if(clipboard.hasPrimaryClip())throw new AssertionError("Secret did not expire");
            evaluate("el('password').click()");
            waitFor("el('password').parentNode.textContent.includes('Скопировано')");
            long replacedAt=android.os.SystemClock.elapsedRealtime();
            clipboard.setPrimaryClip(android.content.ClipData.newPlainText("foreign","replacement"));
            evaluate("el('mobileEdit').click();let extra=el('customList').querySelectorAll('input')[1];extra.value='changed';el('saveRecord').click()");
            waitFor("current?.customFields[0].value==='changed' && el('password').readOnly");
            evaluate("el('revisionsTab').click();el('revisions').firstChild.open=true");
            waitFor("el('revisions').innerText.includes('Отличия')");
            evaluate("Array.from(el('revisions').firstChild.querySelectorAll('button')).find(b=>b.textContent.includes('Восстановить эту версию')).click()");
            waitFor("current.customFields[0].value==='fixture value' && current.history.length>=3");
            evaluate("el('filesTab').click();Array.from(el('attachmentList').querySelectorAll('button')).find(b=>b.textContent==='Посмотреть').click()");
            waitFor("el('attachmentPreview').open");
            evaluate("el('attachmentPreview').close()");
            testPickAttachment(activity);
            if((activity.getWindow().getAttributes().flags & android.view.WindowManager.LayoutParams.FLAG_SECURE)==0)throw new AssertionError("Recents protection missing");
            getUiAutomation().setRotation(android.app.UiAutomation.ROTATION_FREEZE_90);
            waitFor("innerWidth>innerHeight && current?.title==='ImportFixture'");
            getUiAutomation().setRotation(android.app.UiAutomation.ROTATION_FREEZE_0);
            waitFor("innerWidth<=360 && current?.title==='ImportFixture' && document.documentElement.scrollWidth<=innerWidth+1");
            reopen(activity,intent);unlockFixture();
            waitFor("current?.title==='ImportFixture' && document.body.dataset.screen==='detail'");
            evaluate("el('deleteEntry').click();el('acceptDelete').click()");
            waitFor("!el('undoNotice').hidden && !current");
            evaluate("el('undoDelete').click()");
            waitFor("el('rows').innerText.includes('ImportFixture')");
            evaluate("openFolderLevel(Array.from(folderIndex.values()).find(f=>f.name==='Original').id)");
            waitFor("el('entriesTitle').textContent==='Original' || el('rows').innerText.includes('ImportFixture')");
            evaluate("el('search').value='';confirmFolderRemoval(folder)");
            waitFor("el('confirmDeletion').open");
            evaluate("el('acceptDelete').click()");
            waitFor("!el('confirmDeletion').open && !el('tree').textContent.includes('Original')");
            runOnMainSync(activity::finish);
            for(int i=0;i<100 && !activity.isDestroyed();i++)Thread.sleep(50);
            if(!activity.isDestroyed())throw new AssertionError("Previous Activity still owns the vault");
            Activity restarted=startActivitySync(intent);
            runOnMainSync(()->web=find(restarted.getWindow().getDecorView()));
            unlockFixture();
            evaluate("el('showDeleted').click()");
            waitFor("el('deletedList').innerText.includes('Original')");
            evaluate("el('deletedList').querySelector('button').click()");
            waitFor("el('tree').textContent.includes('Original')");
            evaluate("el('back').click()");searchFixture();
            waitFor("current.attachments['sample.bin'].data==='AP8M' && current.history.length>=3");
            try(java.io.InputStream in=resolver.openInputStream(uri)){
                java.nio.file.Files.copy(in,new java.io.File(activity.getExternalFilesDir(null),"verified.kdbx").toPath(),java.nio.file.StandardCopyOption.REPLACE_EXISTING);
            }
            Thread.sleep(Math.max(0,15500-(android.os.SystemClock.elapsedRealtime()-replacedAt)));
            if(!clipboard.hasPrimaryClip() || !"replacement".contentEquals(clipboard.getPrimaryClip().getItemAt(0).getText()))
                throw new AssertionError("Foreign clipboard was replaced");
            if(!"true".equals(evaluate("biometricLoginAvailable || !el('setupFingerprintLabel').hidden")))
                throw new AssertionError("Enroll a test fingerprint on the acceptance emulator");
            {
                evaluate("call('bioEnable').then(()=>window.enrolled=true)");
                promptAction("finger");waitFor("window.enrolled===true");
                evaluate("call('setBioAutoPrompt',{enabled:false}).then(()=>el('lock').click())");
                waitFor("!el('gate').hidden && !el('bioUnlock').hidden");
                evaluate("el('bioUnlock').click()");promptAction("cancel");
                waitFor("!el('gate').hidden && !el('bioUnlock').disabled");
                evaluate("el('useLoginPin').click()");unlockFixture();
                evaluate("el('lock').click()");waitFor("!el('gate').hidden && !el('bioUnlock').hidden");
                evaluate("el('bioUnlock').click()");promptAction("finger");
                waitFor("!el('vault').hidden && current?.title==='ImportFixture'");
                secondVault(filename);
            }
        }finally{resolver.delete(uri,null,null);}
    }
    private static byte[] hash(java.io.InputStream in)throws Exception{
        java.security.MessageDigest digest=java.security.MessageDigest.getInstance("SHA-256");
        byte[] bytes=new byte[8192];int n;while((n=in.read(bytes))!=-1)digest.update(bytes,0,n);
        return digest.digest();
    }

    private boolean nativeText(String value){
        android.view.accessibility.AccessibilityNodeInfo root=getUiAutomation().getRootInActiveWindow();
        if(root==null || !"com.max.keykeep_passwords".contentEquals(root.getPackageName()))return false;
        for(android.view.accessibility.AccessibilityNodeInfo node:root.findAccessibilityNodeInfosByText(value))
            if(value.contentEquals(node.getText()==null?"":node.getText()))return true;
        return false;
    }
    private void testLegacyOwner()throws Exception{
        waitFor("typeof el==='function' && ['Создать хранилище','Открыть'].includes(el('enter').textContent)");
        for(String action:new String[]{"credential-cancel","credential-accept"}){
            evaluate("el('pin').value=el('repeat').value='fixture-pin';el('enter').click()");
            waitFor("!el('vault').hidden");
            evaluate("el('settings').click();el('showPin').click()");
            promptAction(action);
            if(action.endsWith("accept")){
                for(int i=0;i<160 && !nativeText("fixture-pin");i++)Thread.sleep(100);
                if(!nativeText("fixture-pin"))throw new AssertionError("Authenticated PIN dialog missing");
                for(int i=0;i<120 && nativeText("fixture-pin");i++)Thread.sleep(100);
                if(nativeText("fixture-pin"))throw new AssertionError("PIN remained visible");
            }
            waitFor("typeof exists!=='undefined' && exists && !el('gate').hidden && el('enter').textContent==='Открыть'");
            if(nativeText("fixture-pin"))throw new AssertionError("Unexpected PIN disclosure");
        }
    }
    private void eraseFixture()throws Exception{
        android.content.Context ctx=getTargetContext();
        if(ctx.getSystemService(android.os.UserManager.class).isSystemUser())throw new AssertionError("Requires secondary synthetic user");
        waitFor("typeof el==='function' && exists && !el('gate').hidden");
        evaluate("el('pin').value='fixture-pin';el('enter').click()");
        waitFor("!el('vault').hidden && el('rows').children.length===1 && el('rows').textContent.includes('ImportFixture')");
        android.content.SharedPreferences envelopes=ctx.getSharedPreferences("rust-key-envelopes",0);
        String alias="keykeep.rust.device.v1";
        String old=envelopes.getString(alias,null);
        if(old==null)throw new AssertionError("Missing test device key");
        evaluate("el('settings').click()");waitFor("el('security').open");
        evaluate("el('eraseVault').click();el('cancelErase').click()");
        waitFor("!el('eraseDialog').open && el('security').open");
        evaluate("el('eraseVault').click()");
        waitFor("el('eraseDialog').open");
        evaluate("el('erasePin').value='invalid';el('eraseForm').requestSubmit()");
        waitFor("el('eraseMessage').textContent==='Неверный текущий PIN'");
        evaluate("el('erasePin').value='fixture-pin';el('eraseForm').requestSubmit()");
        waitFor("!el('gate').hidden && !exists && el('enter').textContent==='Создать хранилище'");
        if(old.equals(envelopes.getString(alias,null)) || !envelopes.contains(alias))throw new AssertionError("Device key was not rotated");
        if(new java.io.File(ctx.getNoBackupFilesDir(),"vault.kdbx").exists())throw new AssertionError("Vault still exists");
        evaluate("el('pin').value=el('repeat').value='fresh-test';el('enter').click()");
        waitFor("!el('vault').hidden && el('tree').children.length===1 && !el('rows').children.length");
    }
    private void openFixtureWebsite()throws Exception{
        final CompletableFuture<String> destination=new CompletableFuture<>();
        ActivityMonitor monitor=new ActivityMonitor(){
            @Override public ActivityResult onStartActivity(Intent intent){
                if(!Intent.ACTION_VIEW.equals(intent.getAction()))return null;
                destination.complete(intent.getDataString());
                return new ActivityResult(Activity.RESULT_CANCELED,null);
            }
        };
        addMonitor(monitor);
        try{
            evaluate("el('website').value='';el('note').value='Документация: www.example.test/help';el('note').dispatchEvent(new Event('input'));el('openWebsite').click()");
            if(!"https://www.example.test/help".equals(destination.get(10,TimeUnit.SECONDS)))throw new AssertionError("Incorrect website intent");
        }finally{removeMonitor(monitor);}
    }
    private void editorWithKeyboard()throws Exception{
        if(android.os.Build.VERSION.SDK_INT<30)return;
        final int[] originalZoom=new int[1];
        runOnMainSync(()->{
            originalZoom[0]=web.getSettings().getTextZoom();
            web.getSettings().setTextZoom(200);
        });
        try{
            waitFor("document.documentElement.scrollWidth<=innerWidth+1 && el('detail').scrollWidth<=el('detail').clientWidth+1");
            evaluate("el('note').scrollIntoView({block:'center'})");
            String point=evaluate("(()=>{const r=el('note').getBoundingClientRect();return [(r.left+r.width/2)*devicePixelRatio,(r.top+r.height/2)*devicePixelRatio]})()");
            org.json.JSONArray xy=new org.json.JSONArray(point);
            int[] origin=new int[2];
            runOnMainSync(()->web.getLocationOnScreen(origin));
            float x=origin[0]+(float)xy.getDouble(0),y=origin[1]+(float)xy.getDouble(1);
            long down=android.os.SystemClock.uptimeMillis();
            for(int action:new int[]{MotionEvent.ACTION_DOWN,MotionEvent.ACTION_UP}){
                MotionEvent event=MotionEvent.obtain(down,android.os.SystemClock.uptimeMillis(),action,x,y,0);
                event.setSource(android.view.InputDevice.SOURCE_TOUCHSCREEN);
                try{sendPointerSync(event);}finally{event.recycle();}
            }
            waitFor("document.activeElement===el('note')");
            boolean[] visible={false};
            for(int i=0;i<60 && !visible[0];i++){
                runOnMainSync(()->visible[0]=web.getRootWindowInsets().isVisible(WindowInsets.Type.ime()));
                if(!visible[0])Thread.sleep(100);
            }
            if(!visible[0])throw new AssertionError("Soft keyboard did not appear");
            waitFor("el('note').getBoundingClientRect().top < visualViewport.height + visualViewport.offsetTop && el('note').getBoundingClientRect().bottom > visualViewport.offsetTop");
            sendStringSync("layout");
            waitFor("el('note').value.endsWith('layout')");
            runOnMainSync(()->web.getWindowInsetsController().hide(WindowInsets.Type.ime()));
        }finally{
            runOnMainSync(()->web.getSettings().setTextZoom(originalZoom[0]));
        }
    }
    private void reopen(Activity activity,Intent intent)throws Exception{
        runOnMainSync(()->activity.startActivity(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)));
        waitFor("document.location.href==='about:blank' || typeof el==='undefined'");
        getTargetContext().startActivity(new Intent(intent).addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT));
    }
    private void promptAction(String action){
        Bundle stage=new Bundle();
        stage.putString("keykeepPrompt",action);
        sendStatus(1,stage);
    }
    private void fingerprint(Activity activity,Intent intent)throws Exception{
        evaluate("el('settings').click()");
        waitFor("el('security').open && bioState.available===true");
        if("true".equals(evaluate("bioState.enabled"))){
            evaluate("el('oldPin').value='123456';el('bioToggle').click()");
            waitFor("bioState.enabled===false");
        }
        waitFor("el('security').open && el('bioToggle').textContent==='Включить' && !el('bioToggle').disabled");
        evaluate("el('oldPin').value='';el('bioToggle').click()");
        promptAction("finger");
        waitFor("el('bioToggle').textContent==='Отключить' && el('autoPrompt').checked");
        evaluate("el('dismiss').click()");
        reopen(activity,intent);
        promptAction("finger");
        waitFor("typeof el==='function' && !el('vault').hidden && el('rows').textContent.includes('MigrationFixture')");
        evaluate("el('settings').click()");
        waitFor("el('security').open && el('autoPrompt').checked");
        evaluate("el('autoPrompt').click()");
        waitFor("bioState.autoPrompt===false");
        evaluate("el('dismiss').click()");
        reopen(activity,intent);
        waitFor("typeof el==='function' && !el('bioUnlock').hidden && !el('bioUnlock').disabled && el('enter').textContent==='Открыть'");
        evaluate("el('bioUnlock').click()");
        promptAction("finger");
        waitFor("!el('vault').hidden && el('rows').textContent.includes('MigrationFixture')");
        evaluate("el('settings').click()");
        waitFor("el('security').open && el('bioToggle').textContent==='Отключить'");
        evaluate("el('showPin').click()");
        promptAction("finger");
        waitFor("el('revealed').textContent==='123456'");
        evaluate("el('dismiss').click();el('lock').click()");
        waitFor("!el('gate').hidden && !el('bioUnlock').hidden");
        evaluate("el('bioUnlock').click()");
        promptAction("cancel");
        waitFor("!el('gate').hidden && !el('bioUnlock').disabled && el('loginPinLabel').hidden");
        evaluate("el('useLoginPin').click()");
        evaluate("el('pin').value='123456';el('enter').click()");
        waitFor("!el('vault').hidden && el('rows').textContent.includes('MigrationFixture')");
        evaluate("el('settings').click()");
        waitFor("el('security').open && el('bioToggle').textContent==='Отключить'");
        evaluate("el('oldPin').value='123456';el('bioToggle').click()");
        waitFor("el('bioToggle').textContent==='Включить' && el('autoPromptLabel').hidden");
    }
    @Override public void onStart(){
        Bundle result=new Bundle();
        try{
            Intent i=new Intent().setClassName("com.max.keykeep_passwords","com.max.keykeep_passwords.MainActivity").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            Activity activity=startActivitySync(i);
            runOnMainSync(()->web=find(activity.getWindow().getDecorView()));
            if(cloudTest){
                java.lang.reflect.Field field=activity.getClass().getDeclaredField("cloud");field.setAccessible(true);
                Object cloud=field.get(activity);
                java.lang.reflect.Method store=cloud.getClass().getDeclaredMethod("store",org.json.JSONObject.class);store.setAccessible(true);
                store.invoke(cloud,new org.json.JSONObject().put("token","keykeep-qa-loopback-only").put("uid","qa").put("login","QA"));
                waitFor("typeof window.cloudDisplay==='function' && !el('androidCloudGate').hidden");
                evaluate("el('androidCloudGate').click()");
                waitFor("el('cloudRemote').querySelector('input')!==null");
                evaluate("el('cloudRemote').querySelector('input').click();el('cloudRemote').querySelector('button').click()");
                waitFor("el('cloudLocal').innerText.includes('✓')");
                result.putString("result","PASS cloud restore on Android WebView");
                evaluate("el('cloudLocal').querySelector('button').click()");
                waitFor("!!el('cloudLocal').querySelector('.cloud-detail button')");
                evaluate("el('cloudLocal').querySelector('.cloud-detail button').click()");
                waitFor("typeof exists!=='undefined' && exists && !el('access').hidden");
                evaluate("el('pin').value='cloud-fixture';el('enter').click()");
                waitFor("el('vault').hidden===false");
                evaluate("el('search').value='From Mac';refresh()");
                waitFor("el('rows').textContent.includes('From Mac')");
                evaluate("call('cloudLibrary',{action:'status'}).then(s=>window.cloudLast=s.files[s.active].last)");
                waitFor("window.cloudLast>0");
                Thread.sleep(1100);
                evaluate("call('save',{id:'',time:new Date().toISOString(),values:{title:'From Android',username:'demo',password:'qa',folderId:'root'}}).then(()=>window.cloudSaved=true)");
                waitFor("window.cloudSaved===true");
                evaluate("window.testStatus=setInterval(async()=>{try{const s=await call('cloudLibrary',{action:'status'});window.cloudUploaded=s.files[s.active].last>cloudLast;}catch{}},300)");
                waitFor("window.cloudUploaded===true");
                evaluate("clearInterval(testStatus)");
                evaluate("window.readBack=setInterval(async()=>{try{const v=await call('list',{folder:'root',query:'Mac response'});window.received=v.entries.some(e=>e.title==='Mac response');}catch{}},300)");
                for(int n=0;n<230 && !"true".equals(evaluate("window.received===true"));n++)Thread.sleep(220);
                waitFor("window.received===true");
                evaluate("clearInterval(readBack)");
                result.putString("result","PASS cloud restore, Android edit and Mac response in unlocked Android session");
                finish(Activity.RESULT_OK,result);return;
            }
            if(legacyPin){
                testLegacyOwner();result.putString("result","PASS legacy credential cancel, authenticated PIN reveal, expiry and vault lock");
                finish(Activity.RESULT_OK,result);return;
            }
            if(verifyErase){
                waitFor("typeof el==='function' && exists && !el('gate').hidden");
                evaluate("el('pin').value='fresh-test';el('enter').click()");
                waitFor("!el('vault').hidden && el('tree').children.length===1 && !el('rows').children.length");
                result.putString("result","PASS erasure persisted after process restart");
                finish(Activity.RESULT_OK,result);return;
            }
            if(testErase){
                eraseFixture();
                result.putString("result","PASS erasure cancelled, PIN checked, device key rotated and fresh vault created");
                finish(Activity.RESULT_OK,result);return;
            }
            if(testImport){
                importOnFirstRun(activity,i);
                result.putString("result",acceptance?"PASS Android acceptance 1-9 including SAF, navigation, clipboard, attachments, biometric isolation and trash":"PASS direct KDBX open and save through Android system picker, wrong password, lock and reopen");
                finish(Activity.RESULT_OK,result);return;
            }
            waitFor("typeof el==='function' && exists && !el('access').hidden && el('enter').textContent==='Открыть' && !el('gate').hidden");
            evaluate("el('pin').value='123456';el('enter').click()");
            waitFor("!el('vault').hidden && el('rows').children.length>0");
            evaluate("el('search').value='MigrationFixture';el('search').dispatchEvent(new Event('input'))");
            waitFor("el('rows').firstChild?.textContent.includes('MigrationFixture')===true");
            evaluate("el('rows').firstChild.click()");
            waitFor("el('password').value==='synthetic-only' && current.history.length===1 && current.customFields[0].type==='protected' && current.folderId==='old-folder'");
            openFixtureWebsite();
            evaluate("el('rows').firstChild.click()");
            waitFor("el('note').value!=='Документация: www.example.test/help'");
            waitFor("el('customList').querySelectorAll('input')[1].type==='password'");
            evaluate("el('history').open=true;el('revisions').firstChild.open=true");
            waitFor("el('revisions').querySelector('button')!==null");
            evaluate("el('revisions').querySelector('button').click()");
            waitFor("el('revisions').textContent.includes('old')");
            evaluate("window.testName='Probe '+Date.now();el('folderName').value=testName;el('newFolder').requestSubmit()");
            waitFor("Array.from(el('tree').children).some(b=>b.textContent.includes(testName))");
            waitFor("el('rows').textContent.includes('MigrationFixture') && el('rows').textContent.includes(' › ')");
            evaluate("window.testFolder=folder;el('search').value='';el('search').dispatchEvent(new Event('input'))");
            waitFor("!el('rows').children.length");
            evaluate("el('add').click()");
            editorWithKeyboard();
            evaluate("el('title').value=testName;el('username').value='qa';el('password').value='synthetic-entry';el('editor').requestSubmit()");
            waitFor("current?.title===testName && current.id.length>0");
            evaluate("el('lock').click()");
            waitFor("!el('gate').hidden && el('vault').hidden");
            evaluate("el('pin').value='123456';el('enter').click()");
            waitFor("!el('vault').hidden && Array.from(el('tree').children).some(b=>b.textContent.includes(testName))");
            evaluate("Array.from(el('tree').children).find(b=>b.textContent.includes(testName)).click()");
            waitFor("folder===testFolder && el('rows').children.length===1");
            evaluate("el('rows').firstChild.click()");
            waitFor("current?.title===testName && el('password').value==='synthetic-entry'");
            evaluate("window.testEntryId=current.id;el('deleteEntry').click();el('acceptDelete').click()");
            waitFor("!el('undoNotice').hidden && !el('rows').children.length");
            evaluate("el('undoDelete').click()");
            waitFor("el('undoNotice').hidden && el('rows').children.length===1");
            evaluate("el('rows').firstChild.click()");
            waitFor("current && current.id===testEntryId && el('password').value==='synthetic-entry'");
            evaluate("el('folderActions').click()");
            waitFor("el('folderDialog').open && el('editFolderName').value===testName");
            evaluate("el('editFolderName').value=testName+' updated';el('folderForm').requestSubmit()");
            waitFor("!el('folderDialog').open && el('tree').textContent.includes(testName+' updated')");
            evaluate("el('folderActions').click()");
            waitFor("el('folderDialog').open");
            evaluate("el('deleteFolder').click()");
            waitFor("el('confirmDeletion').open && el('deleteTitle').textContent.includes(testName)");
            evaluate("el('acceptDelete').click()");
            waitFor("folder==='root' && !el('tree').textContent.includes(testName) && el('rows').textContent.includes('MigrationFixture')");
            reopen(activity,i);
            waitFor("typeof el==='function' && !el('gate').hidden && el('enter').textContent==='Открыть'");
            evaluate("el('pin').value='123456';el('enter').click()");
            waitFor("!el('vault').hidden && el('rows').textContent.includes('MigrationFixture')");
            evaluate("el('settings').click()");
            waitFor("el('security').open && el('mcpState').textContent==='Выключен'");
            evaluate("el('mcpSettings').open=true;el('mcpToggle').click()");
            waitFor("!el('mcpControls').hidden");
            try(java.net.Socket socket=new java.net.Socket("127.0.0.1",8766)){
                socket.setSoTimeout(5000);
                socket.getOutputStream().write(("POST /mcp HTTP/1.1\r\nHost: localhost\r\nContent-Length: 2\r\n\r\n{}").getBytes("UTF-8"));
                String status=new java.io.BufferedReader(new java.io.InputStreamReader(socket.getInputStream(),"UTF-8")).readLine();
                if(!status.contains("401"))throw new AssertionError("MCP auth");
            }
            reopen(activity,i);
            waitFor("typeof el==='function' && !el('gate').hidden && el('enter').textContent==='Открыть'");
            try(java.net.Socket socket=new java.net.Socket("127.0.0.1",8766)){
                throw new AssertionError("MCP remained open");
            }catch(java.net.ConnectException expected){}
            evaluate("el('pin').value='123456';el('enter').click()");
            waitFor("!el('vault').hidden && el('rows').textContent.includes('MigrationFixture')");
            if(testFingerprint)fingerprint(activity,i);
            result.putString("result","PASS migrated fields and history, Android create, save, reopen, rename, recursive delete, zoomed editor and soft keyboard, background lock and reopen, MCP authentication and background stop"+(testFingerprint?", fingerprint enrollment, automatic and manual unlock, authenticated PIN reveal, cancel, PIN fallback, disable":""));
            finish(Activity.RESULT_OK,result);
        }catch(Throwable err){result.putString("result","FAIL "+err.toString());finish(Activity.RESULT_CANCELED,result);}
    }
}
