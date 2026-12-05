package com.max.keykeep_passwords;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.util.AtomicFile;
import java.io.*;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.Arrays;

/** An encrypted working file for a Storage Access Framework document.
 * The committed digest distinguishes external edits from interrupted local writes. */
final class KdbxDocument {
    final File file;
    private final Context host;
    private final Uri uri;
    private final SharedPreferences prefs;
    private final String identity;

    KdbxDocument(Activity host, Uri uri) throws Exception {
        this.host=host;
        this.uri=uri;
        prefs=host.getPreferences(Context.MODE_PRIVATE);
        identity=digest(uri.toString().getBytes("UTF-8"));
        File dir=new File(host.getNoBackupFilesDir(),identity);
        if(!dir.isDirectory() && !dir.mkdir())throw new IOException();
        file=new File(dir,"vault.kdbx");
    }

    private static String digest(byte[] bytes) throws Exception {
        return android.util.Base64.encodeToString(MessageDigest.getInstance("SHA-256").digest(bytes),
                android.util.Base64.NO_WRAP | android.util.Base64.URL_SAFE);
    }

    String name() {
        try(android.database.Cursor c=host.getContentResolver().query(uri,new String[]{android.provider.OpenableColumns.DISPLAY_NAME},null,null,null)){
            if(c!=null && c.moveToFirst())return c.getString(0);
        }catch(RuntimeException unavailable){return "KDBX";}
        return "KDBX";
    }
    private byte[] read() throws IOException {
        try(InputStream in=host.getContentResolver().openInputStream(uri);
            ByteArrayOutputStream out=new ByteArrayOutputStream()){
            if(in==null)throw new IOException();
            byte[] buffer=new byte[16384]; int count;
            while((count=in.read(buffer))!=-1){
                if(out.size()+count>64*1024*1024)throw new IOException("Файл превышает 64 МБ");
                out.write(buffer,0,count);
            }
            return out.toByteArray();
        }
    }

    private void record(String hash) throws IOException {
        if(!prefs.edit().putString(identity,hash).commit())throw new IOException();
    }

    private static void replace(File dest,byte[] bytes) throws IOException {
        AtomicFile atomic=new AtomicFile(dest);
        FileOutputStream out=atomic.startWrite();
        try{out.write(bytes);atomic.finishWrite(out);}
        catch(IOException e){atomic.failWrite(out);throw e;}
    }

    void prepareEmpty() throws Exception {
        byte[] empty=read();
        if(empty.length!=0 || file.exists())throw new IOException("Выберите новое имя");
        record(digest(empty));
    }

    void refresh() throws Exception {
        byte[] bytes=read();
        String remote=digest(bytes),base=prefs.getString(identity,"");
        if(file.exists()){
            String local=digest(Files.readAllBytes(file.toPath()));
            if(local.equals(remote)){record(remote);return;}
            if(!local.equals(base)){publish();return;}
        }
        if(bytes.length<12 || !Arrays.equals(Arrays.copyOf(bytes,8),
                new byte[]{3,(byte)217,(byte)162,(byte)154,103,(byte)251,75,(byte)181}))
            throw new IOException("Выберите файл KDBX");
        replace(file,bytes);
        record(remote);
    }

    void publish() throws Exception {
        byte[] local=Files.readAllBytes(file.toPath()),original=read();
        String next=digest(local),remote=digest(original);
        if(next.equals(remote)){record(next);return;}
        if(!remote.equals(prefs.getString(identity,"")))
            throw new IOException("Файл изменён извне. Обе версии сохранены, запись остановлена.");
        replace(new File(file.getParentFile(),"before-save.kdbx"),original);
        try(OutputStream out=host.getContentResolver().openOutputStream(uri,"rwt")){
            if(out==null)throw new IOException();
            out.write(local);
        }
        if(!digest(read()).equals(next))throw new IOException("Не удалось проверить запись KDBX");
        record(next);
    }
}
