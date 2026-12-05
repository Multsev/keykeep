use crate::{
    credentials,
    legacy::{Entry, Folder, Revision, Values, Vault},
    storage,
};
use serde_json::{Value, json};
use std::{fs, os::fd::AsRawFd, path::PathBuf};
use uuid::Uuid;
use zeroize::Zeroizing;

struct DeletedEntry {
    token: String,
    expires: std::time::Instant,
}

pub struct Session {
    pub(crate) index_version: std::cell::Cell<u64>,
    gesture_undo: Option<crate::gestures::Undo>,
    deleted_entry: Option<DeletedEntry>,
    pub(crate) mcp: Option<crate::mcp::Server>,
    pub(crate) cloud_job: Option<crate::yandex::Job>,
    restore_revision: Option<Vec<u8>>,
    attempts: crate::attempts::Attempts,
    erasing: bool,
    pub(crate) path: PathBuf,
    state_path: PathBuf,
    document: std::cell::RefCell<Option<crate::kdbx::document::Document>>,
    device: Zeroizing<[u8; 32]>,
    pub(crate) unlocked: Option<(Zeroizing<String>, Vault)>,
    // Exclude independent editing sessions across processes.
    _lock: fs::File,
}
impl Session {
    pub fn new(path: PathBuf, device: [u8; 32]) -> Result<Self, &'static str> {
        Self::with_state(path.clone(), path, device)
    }
    pub(crate) fn with_state(
        path: PathBuf,
        state_path: PathBuf,
        device: [u8; 32],
    ) -> Result<Self, &'static str> {
        if !path.extension().and_then(|ext| ext.to_str()).is_some_and(|ext|ext.eq_ignore_ascii_case("kdbx")) {
            return Err("Выберите файл KDBX");
        }
        let lock = fs::File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(state_path.with_extension("lock"))
            .map_err(|_| "Не удалось открыть каталог")?;
        // Rust std does not implement File::try_lock on every Android target.
        // Both supported operating systems provide flock; closing the descriptor releases it.
        if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
            return Err("Хранилище уже открыто");
        }
        Ok(Self {
            index_version: std::cell::Cell::new(1),
            gesture_undo: None,
            deleted_entry: None,
            erasing: state_path
                .with_extension("erasing")
                .try_exists()
                .map_err(|_| "Ошибка доступа")?,
            mcp: None,
            cloud_job: None,
            restore_revision: None,
            attempts: crate::attempts::Attempts::new(state_path.with_extension("attempts")),
            path,
            state_path,
            document: Default::default(),
            device: Zeroizing::new(device),
            unlocked: None,
            _lock: lock,
        })
    }
    fn missing_external_file(&self) -> Result<bool, &'static str> {
        Ok(self.path != self.state_path
            && !self.path.try_exists().map_err(|_| "Ошибка доступа")?
            && self
                .state_path
                .with_extension("created")
                .try_exists()
                .map_err(|_| "Ошибка доступа")?)
    }
    fn local_settings(&self, vault: &Vault) -> Result<(), &'static str> {
        let local=storage::DeviceSettings{disk:vault.disk.clone(),mcp_token:vault.mcp_token.clone()};
        storage::persist(&self.state_path.with_extension("device-settings"), &storage::seal_settings(&local,&self.device)?)
            .map_err(|_|"Ошибка сохранения настроек устройства")
    }
    fn open_document(&self, bytes:&[u8],pin:&str,keyfile:Option<&[u8]>) -> Result<Vault,&'static str> {
        let (doc,mut vault)=crate::kdbx::document::Document::open(bytes,pin,keyfile)?;
        let path=self.state_path.with_extension("device-settings");
        if path.try_exists().map_err(|_|"Ошибка доступа к настройкам")? {
            let local=storage::open_settings(&fs::read(path).map_err(|_|"Ошибка чтения настроек")?,&self.device)?;
            vault.disk=local.disk;
            vault.mcp_token=local.mcp_token;
        }
        self.document.replace(Some(doc));
        Ok(vault)
    }
    pub(crate) fn write(&self, v: &Vault, pin: &str) -> Result<(), &'static str> {
        if self.missing_external_file()? {
            return Err("Файл хранилища отсутствует. Проверьте путь внизу окна");
        }
        {
            let (current,old)=self.unlocked.as_ref().ok_or("Хранилище заблокировано")?;
            if old.mcp_token!=v.mcp_token || serde_json::to_value(&old.disk).ok()!=serde_json::to_value(&v.disk).ok() {
                self.local_settings(v)?;
            }
            if old.entries!=v.entries || old.folders!=v.folders || old.trash!=v.trash || old.usage!=v.usage || current.as_str()!=pin {
                self.document.borrow_mut().as_mut().ok_or("Откройте документ заново")?
                    .commit(&self.path,&self.state_path,Some(old),v,pin)?;
            }
            self.index_version.set(self.index_version.get().wrapping_add(1).max(1));
        }
        Ok(())
    }
    pub(crate) fn active_pin(&self) -> Option<&str> {
        self.unlocked.as_ref().map(|(pin, _)| pin.as_str())
    }
    pub(crate) fn save_entry(
        next: &mut Vault,
        id: &str,
        mut values: Values,
        time: String,
        create_missing: bool,
        attachment_changes: Option<&Value>,
    ) -> Result<String, &'static str> {
        for field in &values.custom_fields { field.validate_syntax()?; }
        let existing = next.entries.iter().find(|e| e.id == id);
        let remote = url::Url::parse(&values.website).is_ok_and(|url|
            matches!(url.scheme(), "ssh" | "sftp") && url.has_host() && url.password().is_none());
        if !remote && values.username.trim().is_empty()
            && !existing.is_some_and(|e| e.values.username.trim().is_empty())
        {
            return Err("Укажите логин");
        }
        if !remote && values.password.is_empty() && !existing.is_some_and(|e| e.values.password.is_empty()) {
            return Err("Укажите пароль");
        }
        if values.title.trim().is_empty() || !next.folders.iter().any(|f| f.id == values.folder_id)
        {
            return Err("Проверьте название и папку");
        }

        if let Some(existing) = existing {
            values.attachments.clone_from(&existing.values.attachments);
        }
        if let Some(changes) = attachment_changes {
            for (name, file) in changes.as_object().ok_or("Некорректные вложения")?
            {
                if file.is_null() {
                    values.attachments.remove(name);
                } else {
                    let attachment: crate::legacy::Attachment =
                        serde_json::from_value(file.clone())
                            .map_err(|_| "Некорректное вложение")?;
                    use base64::Engine;
                    base64::engine::general_purpose::STANDARD
                        .decode(&attachment.data)
                        .map_err(|_| "Некорректное вложение")?;
                    values.attachments.insert(name.clone(), attachment);
                }
            }
        }
        if id.is_empty() || (create_missing && !next.entries.iter().any(|e| e.id == id)) {
            let id = if id.is_empty() {
                Uuid::new_v4().to_string()
            } else {
                id.to_owned()
            };
            next.entries.push(Entry {
                id: id.clone(),
                values,
                updated_at: time,
                history: vec![],
            });
            Ok(id)
        } else {
            let e = next
                .entries
                .iter_mut()
                .find(|e| e.id == id)
                .ok_or("Запись отсутствует")?;
            Self::replace_values(e, values, time)?;
            Ok(id.to_owned())
        }
    }
    pub(crate) fn replace_values(entry: &mut Entry, values: Values, time: String) -> Result<(), &'static str> {
        if entry.values != values {
            entry.history.push(Revision {
                changed_at: time.clone(),
                values: Some(serde_json::to_string(&entry.values).map_err(|_| "Ошибка истории")?),
                password: None,
            });
            entry.values = values;
            entry.updated_at = time;
        }
        Ok(())
    }
    pub(crate) fn erasing(&self) -> bool {
        self.erasing
    }
    pub(crate) fn initialize_device(&mut self, key: [u8; 32]) -> bool {
        if self.erasing || self.unlocked.is_some() {
            return false;
        }
        self.device = Zeroizing::new(key);
        true
    }
    pub(crate) fn finish_erasure(&mut self, key: [u8; 32]) -> Result<(), &'static str> {
        if !self.erasing {
            return Err("Удаление не подтверждено");
        }
        let remove = |path: &std::path::Path| match fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err("Не удалось завершить удаление"),
        };
        for ext in [
            "created",
            "device-settings",
            "before-import.kdbx",
            "before-restore.kdbx",
            "pending-upload.kdbx",
            "attempts",
        ] {
            remove(&self.state_path.with_extension(ext))?;
        }
        remove(&self.path)?;
        let dir = fs::File::open(self.path.parent().ok_or("Ошибка каталога")?)
            .map_err(|_| "Ошибка каталога")?;
        dir.sync_all().map_err(|_| "Ошибка сохранения")?;
        let state_dir = fs::File::open(self.state_path.parent().ok_or("Ошибка каталога")?)
            .map_err(|_| "Ошибка каталога")?;
        state_dir.sync_all().map_err(|_| "Ошибка сохранения")?;
        remove(&self.state_path.with_extension("erasing"))?;
        self.device = Zeroizing::new(key);
        self.erasing = false;
        state_dir.sync_all().map_err(|_| "Ошибка сохранения")
    }
    fn keyfile(request: &Value) -> Result<Option<Zeroizing<Vec<u8>>>, &'static str> {
        use base64::{Engine, engine::general_purpose::STANDARD};
        #[cfg(target_os="macos")]
        if let Some(path)=request["_keyPath"].as_str(){return fs::read(path).map(|b|Some(Zeroizing::new(b))).map_err(|_|"Ошибка ключевого файла")}
        request["keyfile"]
            .as_str()
            .map(|data| STANDARD.decode(data).map(Zeroizing::new))
            .transpose()
            .map_err(|_| "Ошибка ключевого файла")
    }
    fn read_database(
        request: &Value,
        password: &str,
        keyfile: Option<&[u8]>,
    ) -> Result<Vault, &'static str> {
        use base64::{Engine, engine::general_purpose::STANDARD};
        #[cfg(target_os="macos")]
        if let Some(path)=request["_databasePath"].as_str(){return crate::kdbx::import(&fs::read(path).map_err(|_|"Ошибка файла")?,password,keyfile)}
        let bytes = STANDARD
            .decode(request["data"].as_str().ok_or("Выберите файл KDBX")?)
            .map_err(|_| "Ошибка файла")?;
        crate::kdbx::import(&bytes, password, keyfile)
    }
    pub fn call(&mut self, r: Value) -> Result<Value, &'static str> {
        let arg = |k: &str| {
            r.get(k)
                .and_then(Value::as_str)
                .ok_or("Некорректный запрос")
        };
        let op = arg("op")?;
        if self
            .deleted_entry
            .as_ref()
            .is_some_and(|d| d.expires <= std::time::Instant::now())
        {
            self.deleted_entry = None;
        }
        if self.erasing {
            return Err("Требуется завершить удаление. Откройте приложение повторно.");
        }
        if op == "beginErase" {
            if r["confirmed"] != true {
                return Err("Подтвердите удаление хранилища");
            }
            if self.cloud_job.is_some() {
                return Err("Дождитесь завершения синхронизации");
            }
            self.call(json!({"op":"verifyPin","currentPin":arg("currentPin")?}))?;
            storage::persist(
                &self.state_path.with_extension("erasing"),
                b"KeyKeep erasure v1",
            )
            .map_err(|_| "Не удалось начать удаление")?;
            self.erasing = true;
            self.deleted_entry = None;
            self.gesture_undo = None;
            self.document.take();
                self.unlocked = None;
            self.mcp = None;
            self.restore_revision = None;
            self.device = Zeroizing::new([0; 32]);
            return Ok(Value::Null);
        }
        if matches!(op, "unlock" | "migrateAndroid" | "verifyPin" | "changePin") {
            self.attempts.check()?;
        }
        match op {
            "mergeCloudCopies" => {
                use sha2::{Digest,Sha256};
                let base=PathBuf::from(arg("baseline")?);
                let previous=fs::read(&base).map_err(|_|"Нет общей версии")?;
                let cloud=fs::read(base.with_extension("incoming")).map_err(|_|"Нет облачной версии")?;
                let remote_hash=hex::encode(Sha256::digest(&cloud));
                if remote_hash!=arg("remote")?{return Err("Версии изменились")}
                let local_hash=hex::encode(Sha256::digest(fs::read(&self.path).map_err(|_|"Ошибка чтения")?));
                let (pin,local)=self.unlocked.as_ref().ok_or("Разблокируйте хранилище для сравнения")?;
                let guard=self.document.borrow();
                let doc=guard.as_ref().ok_or("Откройте хранилище")?;
                let ancestor=doc.cloud_version(&previous)?;
                let remote=doc.cloud_version(&cloud)?;
                let fingerprint=format!("{local_hash}/{remote_hash}");
                let choices=if r["choices"]["version"]==fingerprint{&r["choices"]["items"]}else{&Value::Null};
                let mut conflicts=vec![];
                let mut next=local.clone();
                next.usage.extend(remote.usage.clone());
                next.entries=crate::yandex::library::merge_items(&ancestor.entries,&local.entries,&remote.entries,|e|(&e.id,&e.values.title),"entry",choices,&mut conflicts);
                next.folders=crate::yandex::library::merge_items(&ancestor.folders,&local.folders,&remote.folders,|f|(&f.id,&f.name),"folder",choices,&mut conflicts);
                next.trash=crate::yandex::library::merge_items(&ancestor.trash,&local.trash,&remote.trash,|t|(&t.id,&t.name),"trash",choices,&mut conflicts);
                if !conflicts.is_empty(){
                    for item in &mut conflicts{
                        if let Some(id)=item["id"].as_str().and_then(|s|s.strip_prefix("entry/")){
                            if let (Some(a),Some(b))=(local.entries.iter().find(|e|e.id==id),remote.entries.iter().find(|e|e.id==id)){
                                let (a,b)=(&a.values,&b.values);
                                item["fields"]=json!([(a.title!=b.title,"Название"),(a.username!=b.username,"Логин"),
                                    (a.password!=b.password,"Пароль"),(a.note!=b.note,"Заметки"),(a.website!=b.website,"Адрес"),
                                    (a.custom_fields!=b.custom_fields,"Дополнительные поля"),(a.attachments!=b.attachments,"Вложения"),
                                    (a.folder_id!=b.folder_id,"Папка")].iter().filter(|(different,_)|*different).map(|(_,name)|name).collect::<Vec<_>>());
                            }
                        }
                    }
                    return Ok(json!({"status":"conflict","conflicts":conflicts,"version":fingerprint}))
                }
                next.validate()?;
                let pin=pin.clone();
                drop(guard);
                self.write(&next,&pin)?;
                self.unlocked=Some((pin,next));
                storage::persist(&base,&cloud).map_err(|_|"Ошибка сохранения общей версии")?;
                return Ok(json!({"status":"merged","changed":true}))
            }
            "reloadCloudDocument" => {
                if let Some((_,vault))=self.unlocked.as_mut(){
                    let bytes=fs::read(&self.path).map_err(|_|"Не удалось прочитать базу")?;
                    let next=self.document.borrow().as_ref().ok_or("Откройте базу заново")?.reload(&bytes)?;
                    if let Some((doc,mut next))=next{
                        next.disk=vault.disk.clone();next.mcp_token=vault.mcp_token.clone();
                        *vault=next;self.document.replace(Some(doc));
                        self.index_version.set(self.index_version.get().wrapping_add(1));
                        self.gesture_undo=None;self.deleted_entry=None;self.restore_revision=None;
                    }
                }
                return Ok(Value::Null)
            }
            "status" => {
                return Ok(
                    json!({"format":"kdbx","exists":self.path.try_exists().map_err(|_|"Ошибка доступа")? || self.missing_external_file()?,"open":self.unlocked.is_some()}),
                );
            }
            "lock" | "suspendServices" => {
                if op == "suspendServices" && self.cloud_job.is_some() {
                    return Err("Дождитесь завершения синхронизации");
                }
                self.cloud_job = None;
                self.restore_revision = None;
                self.mcp = None;
                self.deleted_entry = None;
                if op == "lock" {
                    self.gesture_undo = None;
                    self.document.take();
                self.unlocked = None;
                }
                return Ok(Value::Null);
            }
            "migrateAndroid" => {
                if self.path.try_exists().map_err(|_| "Ошибка доступа")? {
                    return Err("Хранилище уже существует");
                }
                let pin = arg("pin")?;
                if !credentials::legacy_pin_matches(
                    pin,
                    arg("master_pin_salt")?,
                    arg("master_pin_verifier")?,
                ) {
                    self.attempts.failed()?;
                    return Err("Неверный PIN");
                }
                let mut vault =
                    Vault::from_android(r["vault_folders"].as_str(), r["vault_entries"].as_str())?;
                if let Some(folder) = r["yandex_disk_sync_folder"].as_str() {
                    vault
                        .disk
                        .configure(r["yandex_disk_client_id"].as_str().unwrap_or(""), folder)?;
                } else if let Some(client) = r["yandex_disk_client_id"].as_str() {
                    vault.disk.configure(client, "KeyKeep")?;
                }
                if let Some(token) = r["keykeep_mcp_token"].as_str().filter(|t| {
                    t.len() == 43
                        && t.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
                }) {
                    vault.mcp_token = token.into();
                }
                vault.disk.token = r["yandex_disk_access_token"]
                    .as_str()
                    .unwrap_or_default()
                    .into();
                {
                    let doc=crate::kdbx::document::Document::create(&self.path,&self.state_path,&vault,pin,None)?;
                    self.document.replace(Some(doc));
                    self.local_settings(&vault)?;
                    self.attempts.clear()?;
                    self.unlocked=Some((Zeroizing::new(pin.to_owned()),vault));
                    return Ok(Value::Null);
                }
            }
            "unlock" | "create" | "createFromKdbx" => {
                self.index_version.set(self.index_version.get().wrapping_add(1).max(1));
                self.cloud_job = None;
                self.restore_revision = None;
                self.mcp = None;
                self.deleted_entry = None;
                self.gesture_undo = None;
                self.document.take();
                self.unlocked = None;
                let pin = arg("pin")?;
                if self.missing_external_file()? {
                    return Err("Файл хранилища отсутствует. Проверьте путь внизу окна");
                }
                let vault = if op != "unlock" {
                    if self.path.try_exists().map_err(|_| "Ошибка доступа")? {
                        return Err("Хранилище уже существует");
                    }
                    if pin.is_empty() {
                        return Err("Введите PIN");
                    }
                    let v = if op == "createFromKdbx" {
                        let keyfile = Self::keyfile(&r)?;
                        Self::read_database(
                            &r,
                            arg("password")?,
                            keyfile.as_ref().map(|f| f.as_slice()),
                        )?
                    } else {
                        Vault::from_android(None, None)?
                    };
                    {
                        let file=Self::keyfile(&r)?;
                        let doc=crate::kdbx::document::Document::create(&self.path,&self.state_path,&v,pin,file.as_deref().map(Vec::as_slice))?;
                        self.document.replace(Some(doc));
                    }
                    if self.path != self.state_path {
                        storage::persist(&self.state_path.with_extension("created"), b"1")
                            .map_err(|_| "Ошибка сохранения расположения")?;
                    }
                    v
                } else {
                    let encrypted = fs::read(&self.path).map_err(|_| "Ошибка чтения")?;
                    let opened={
                        let file=Self::keyfile(&r)?;
                        self.open_document(&encrypted,pin,file.as_deref().map(Vec::as_slice))
                    };
                    match opened {
                        Ok(mut vault) => {
                            self.attempts.clear()?;
                            let marker = self.state_path.with_extension("restored-copy");
                            if marker.try_exists().map_err(|_|"Ошибка проверки копии")? {
                                vault.disk = Default::default();
                                vault.mcp_token.clear();
                                self.write(&vault,pin)?;
                                fs::remove_file(marker).map_err(|_|"Не удалось завершить восстановление")?;
                            }
                            vault
                        }
                        Err(message) => {
                            self.attempts.failed()?;
                            return Err(message);
                        }
                    }
                };
                let result = if op == "createFromKdbx" {
                    json!({"entries":vault.entries.len(),"folders":vault.folders.len().saturating_sub(1)})
                } else {
                    Value::Null
                };
                self.unlocked = Some((Zeroizing::new(pin.to_owned()), vault));
                return Ok(result);
            }
            _ => {}
        }
        if op.starts_with("mcp") {
            return self.mcp_operation(op, &r);
        }
        if op.starts_with("disk") {
            return self.disk_operation(op, &r);
        }
        let (pin, v) = self.unlocked.as_ref().ok_or("Хранилище заблокировано")?;
        match op {
            "exportKdbx" | "importKdbx" => {
                use base64::{Engine, engine::general_purpose::STANDARD};
                let password = arg("password")?;
                let keyfile = Self::keyfile(&r)?;
                let keyfile = keyfile.as_ref().map(|k| k.as_slice());
                if op == "exportKdbx" {
                    return Ok(json!(STANDARD.encode(crate::kdbx::export_version(
                        v,
                        password,
                        keyfile,
                        r["version"].as_u64().unwrap_or(4)
                    )?)));
                }
                if r["confirmed"] != true {
                    return Err("Подтвердите замену данных");
                }
                if self.cloud_job.is_some() {
                    return Err("Дождитесь завершения синхронизации");
                }
                let mut next = Self::read_database(&r, password, keyfile)?;
                next.disk = v.disk.clone();
                next.disk.upload = None;
                next.mcp_token.clone_from(&v.mcp_token);
                next.trash.clone_from(&v.trash);
                self.mcp = None;
                let backup =
                    fs::read(&self.path).map_err(|_| "Не удалось прочитать прежнюю базу")?;
                storage::persist(&self.state_path.with_extension("before-import.kdbx"), &backup)
                    .map_err(|_| "Не удалось сохранить снимок")?;
                self.write(&next, pin)?;
                self.deleted_entry = None;
                self.unlocked.as_mut().unwrap().1 = next;
                let _ = fs::remove_file(self.state_path.with_extension("pending-upload.kdbx"));
                Ok(Value::Null)
            }
            "verifyPin" | "changePin" => {
                use subtle::ConstantTimeEq;
                if !bool::from(pin.as_bytes().ct_eq(arg("currentPin")?.as_bytes())) {
                    self.attempts.failed()?;
                    return Err("Неверный текущий PIN");
                }
                self.attempts.clear()?;
                if op == "changePin" {
                    let next = arg("newPin")?;
                    if next.is_empty() {
                        return Err("Введите PIN");
                    }
                    self.write(v, next)?;
                    self.unlocked.as_mut().unwrap().0 = Zeroizing::new(next.to_owned());
                }
                Ok(Value::Null)
            }
            "list" => {
                let folder = arg("folder")?;
                let query = arg("query")?.trim().to_lowercase();
                let mut rows: Vec<_> = v
                    .entries
                    .iter()
                    .filter(|e| {
                        if let Some((field, text)) = query.split_once(':') {
                            let text = text.trim();
                            match field {
                                "логин" => return e.values.username.to_lowercase().contains(text),
                                "сайт" => return e.values.website.to_lowercase().contains(text),
                                "папка" => return v.folders.iter().any(|f| f.id == e.values.folder_id && f.name.to_lowercase().contains(text)),
                                _ => (),
                            }
                        }
                        (!query.is_empty() || (folder == "root" && r["directOnly"] != true) || e.values.folder_id == folder)
                            && (query.is_empty()
                                || [
                                    &e.values.title,
                                    &e.values.username,
                                    &e.values.website,
                                    &e.values.note,
                                ]
                                .iter()
                                .any(|s| s.to_lowercase().contains(&query))
                                || e.values.custom_fields.iter().any(|f| {
                                    f.name.to_lowercase().contains(&query)
                                        || f.value.to_lowercase().contains(&query)
                                }))
                    })
                    .collect();
                rows.sort_by_cached_key(|e| e.values.title.to_lowercase());
                let mut entry_counts = std::collections::HashMap::new();
                for e in &v.entries {
                    *entry_counts.entry(&e.values.folder_id).or_insert(0usize) += 1;
                }
                let mut result=json!({"folders":v.folders,"entryCounts":entry_counts,"entries":rows.iter().map(|e|json!({"id":e.id,"title":e.values.title,"username":e.values.username,"folderId":e.values.folder_id,"expires":e.values.custom_fields.iter().find(|f|f.name=="Действует до" && f.kind==crate::legacy::FieldType::Text).map(|f|&f.value)})).collect::<Vec<_>>()});
                if r["finderColumns"]==true && query.is_empty() && folder!="root" {
                    let mut parents=std::collections::HashMap::<&str,Vec<Value>>::new();
                    let mut level=folder;
                    while let Some(node)=v.folders.iter().find(|f| f.id==level) {
                        if level=="root" || parents.contains_key(node.parent_id.as_str()) {break}
                        level=&node.parent_id;
                        parents.insert(level,Vec::new());
                    }
                    for entry in &v.entries {
                        if let Some(column)=parents.get_mut(entry.values.folder_id.as_str()) {
                            column.push(json!({"id":entry.id,"title":entry.values.title}));
                        }
                    }
                    result["columns"]=json!(parents);
                }
                Ok(result)
            }
            "usageHistory" => {
                let id=r["id"].as_str();
                let mut rows:Vec<_>=v.usage.values().filter(|row|id.is_none_or(|id|id==row.entry_id)).collect();
                rows.sort_by(|a,b|b.time.cmp(&a.time));
                Ok(json!(rows))
            }
            "recordAutofillUsage" => {
                let entry=v.entries.iter().find(|e|Some(e.id.as_str())==r["id"].as_str()).ok_or("Запись отсутствует")?;
                let field=arg("field")?;
                if !matches!(field,"username"|"password"|"otp"){return Err("Неизвестное поле")}
                let kind=arg("kind")?;
                let resource=match kind{
                    "website"=>https_origin(arg("resource")?).ok_or("Неизвестный сайт")?.ascii_serialization(),
                    "application"=>arg("resource")?.to_owned(),
                    _=>return Err("Неизвестный ресурс")
                };
                let mut next=v.clone();
                next.usage.insert(uuid::Uuid::new_v4().to_string(),crate::legacy::FillUsage{
                    entry_id:entry.id.clone(),title:entry.values.title.clone(),kind:kind.into(),resource,
                    application:arg("application")?.into(),field:field.into(),
                    time:chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Micros,true)
                });
                self.write(&next,pin)?;
                self.unlocked.as_mut().unwrap().1=next;
                Ok(Value::Null)
            }
            "autofillCandidates" | "autofillField" => {
                let origin = r.get("origin").map(|value| {
                    value.as_str().and_then(https_origin).ok_or("Требуется адрес HTTPS")
                }).transpose()?;
                if op == "autofillCandidates" {
                    let matches = v.entries.iter().filter(|entry| {
                    origin.as_ref().is_none_or(|site| https_origin(&entry.values.website).as_ref() == Some(site))
                    });
                    return Ok(json!(matches.map(|entry| json!({
                        "id": entry.id, "title": entry.values.title, "username": entry.values.username, "otp": if entry.values.custom_fields.iter().any(|f|f.kind==crate::legacy::FieldType::OneTimePassword){"1"}else{"0"}, "origin": https_origin(&entry.values.website).map(|o|o.ascii_serialization()).unwrap_or_default()
                    })).collect::<Vec<_>>()));
                }
                let id = arg("id")?;
                let entry = v.entries.iter().find(|entry| entry.id == id).ok_or("Запись недоступна")?;
                if origin.is_some() && origin != https_origin(&entry.values.website) {return Err("Запись недоступна");}
                match arg("field")? {
                    "username" => Ok(json!(entry.values.username)),
                    "password" => Ok(json!(entry.values.password)),
                    "otp" => entry.values.custom_fields.iter().find(|f| f.kind==crate::legacy::FieldType::OneTimePassword)
                        .and_then(|f| credentials::totp(&f.value,chrono::Utc::now().timestamp() as u64))
                        .map(Value::String).ok_or("Проверьте настройки TOTP"),
                    _ => Err("Неизвестное поле"),
                }
            }
            "connectionLogin" if cfg!(target_os="macos") => {
                let id=arg("id")?;
                let url=arg("url")?;
                let entry=v.entries.iter().find(|e| e.id==id).ok_or("Запись отсутствует")?;
                if entry.values.website != url && !entry.values.custom_fields.iter().any(|field|
                    field.kind==crate::legacy::FieldType::Text && field.value==url) {
                    return Err("Сначала сохраните адрес".into());
                }
                Ok(json!(entry.values.username))
            }
            "browserSite" if cfg!(target_os="macos") => {
                let id=arg("id")?;
                let entry=v.entries.iter().find(|e|e.id==id).ok_or("Запись отсутствует")?;
                Ok(json!({"website":entry.values.website}))
            }
            "browserSites" if cfg!(target_os="macos") => Ok(json!(v.entries.iter()
                .filter(|e| !e.values.website.is_empty())
                .map(|e| json!({"id":e.id,"title":e.values.title,"website":e.values.website}))
                .collect::<Vec<_>>())),
            "get" => {
                let id = arg("id")?;
                let entry=v.entries.iter().find(|e|e.id==id).ok_or("Запись отсутствует")?;
                if r["desktopView"]==true {crate::desktop_entry::view(entry)} else {Ok(json!(entry))}
            }
            #[cfg(target_os="macos")]
            "attachmentContent" => {
                let entry=v.entries.iter().find(|e|e.id==arg("id").unwrap_or("")).ok_or("Запись отсутствует")?;
                let snapshot;
                let values=if let Some(index)=r["index"].as_u64(){
                    let rev=entry.history.get(index as usize).ok_or("Версия отсутствует")?;
                    snapshot=serde_json::from_str::<Values>(rev.values.as_deref().ok_or("Нет вложений")?).map_err(|_|"Ошибка версии")?;
                    &snapshot
                }else{&entry.values};
                let file=values.attachments.get(arg("name")?).ok_or("Вложение отсутствует")?;
                use sha2::{Digest,Sha256};
                if format!("{:x}",Sha256::digest(file.data.as_bytes()))!=arg("digest")?{return Err("Вложение изменилось")}
                use base64::Engine;
                let bytes=base64::engine::general_purpose::STANDARD.decode(&file.data).map_err(|_|"Ошибка вложения")?;
                let path=std::path::Path::new(arg("_outputPath")?);
                storage::persist(path,&bytes).map_err(|_|"Ошибка записи вложения")?;
                Ok(Value::Null)
            }
            "validateField" => {
                let field: crate::legacy::Field = serde_json::from_value(r["field"].clone())
                    .map_err(|_| "Некорректное поле")?;
                Ok(json!(field.validate_syntax().err()))
            }
            "totp" => {
                let seconds = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map_err(|_| "Проверьте время устройства")?
                    .as_secs();
                let code = credentials::totp(arg("secret")?, seconds)
                    .ok_or("Некорректный Base32-секрет")?;
                Ok(json!({"code":code,"validUntil": (seconds/30+1)*30}))
            }
            "passwordHealth" => {
                let mut duplicates = std::collections::HashMap::new();
                let mut weak = Vec::new();
                for entry in &v.entries {
                    let password = entry.values.password.as_str();
                    if password.is_empty() { continue; }
                    let row = json!({"id":entry.id,"title":entry.values.title,"username":entry.values.username,"folder":entry.values.folder_id});
                    let mut chars = password.chars();
                    let first = chars.next();
                    if password.chars().count() < 12 || chars.all(|c| Some(c) == first) {
                        weak.push(row.clone());
                    }
                    duplicates.entry(password).or_insert_with(Vec::new).push(row);
                }
                let groups: Vec<_> = duplicates.into_values().filter(|g|g.len()>1).collect();
                Ok(json!({"weak":weak,"duplicates":groups}))
            }
            "generate" => {
                if r["mode"]=="phrase" {
                    let count=r["words"].as_u64().unwrap_or(6);
                    if !(4..=12).contains(&count) { return Err("Выберите от 4 до 12 слов"); }
                    use rand::seq::SliceRandom;
                    let words: Vec<_>=include_str!("../data/eff-large.txt").lines().collect();
                    let phrase: Vec<_>=(0..count).map(|_|*words.choose(&mut rand::rngs::OsRng).unwrap()).collect();
                    Ok(json!(phrase.join("-")))
                } else {
                    let enabled = |name: &str| r[name].as_bool().unwrap_or(true);
                    let generated=credentials::generate_from_groups(r["length"].as_u64().unwrap_or(18) as usize,
                        enabled("lower"),enabled("upper"),enabled("digits"),enabled("symbols")).ok_or("Проверьте длину и набор символов")?;
                    Ok(json!(generated.as_str()))
                }
            }
            "folderInfo" | "editFolder" | "deleteFolder" => {
                let id = arg("id")?;
                let ids = v.subtree(id)?;
                if op == "folderInfo" {
                    let info = v
                        .folders
                        .iter()
                        .find(|f| f.id == id)
                        .ok_or("Папка отсутствует")?;
                    return Ok(
                        json!({"folder":info,"choices":v.folders.iter().filter(|f|!ids.contains(&f.id)).collect::<Vec<_>>(),
                        "entries":v.entries.iter().filter(|e|ids.contains(&e.values.folder_id)).count(),"folders":ids.len()}),
                    );
                }
                let mut next = v.clone();
                if op == "deleteFolder" {
                    if r["confirmed"] != true {
                        return Err("Подтвердите удаление папки");
                    }
                    next.trash_item(id, true)?;
                } else {
                    let name = arg("name")?.trim();
                    let parent = arg("parent")?;
                    if name.is_empty()
                        || ids.contains(parent)
                        || !v.folders.iter().any(|f| f.id == parent)
                    {
                        return Err("Недопустимое название или родительская папка");
                    }
                    let item = next
                        .folders
                        .iter_mut()
                        .find(|f| f.id == id)
                        .ok_or("Папка отсутствует")?;
                    item.name = name.to_owned();
                    item.parent_id = parent.to_owned();
                }
                self.write(&next, pin)?;
                self.unlocked.as_mut().unwrap().1 = next;
                Ok(Value::Null)
            }
            "gesture" | "undoGesture" => {
                let mut next=v.clone();
                let undo=if op=="gesture" {
                    Some(crate::gestures::apply(&mut next,&r,arg("time")?)?)
                }else{
                    let previous=self.gesture_undo.as_ref().filter(|u|Some(u.token.as_str())==r["token"].as_str()).ok_or("Действие недоступно для отмены")?;
                    previous.restore(&mut next,arg("time")?)?;
                    None
                };
                self.write(&next,pin)?;
                self.unlocked.as_mut().unwrap().1=next;
                let result=json!(undo.as_ref().map(|u|&u.token));self.gesture_undo=undo;
                Ok(result)
            }
            "moveItem" => {
                let mut next = v.clone();
                crate::gestures::move_one(&mut next, &r)?;
                self.write(&next, pin)?;
                self.unlocked.as_mut().unwrap().1 = next;
                Ok(Value::Null)
            }
            "listDeleted" => Ok(v.trash_list()),
            "restoreDeleted" => {
                let mut next = v.clone();
                next.restore_item(arg("id")?)?;
                self.write(&next, pin)?;
                self.unlocked.as_mut().unwrap().1 = next;
                Ok(Value::Null)
            }
            "deleteEntry" => {
                let id = arg("id")?;
                if r["confirmed"] != true {
                    return Err("Подтвердите удаление записи");
                }
                let mut next = v.clone();
                let token = next.trash_item(id, false)?;
                self.write(&next, pin)?;
                self.unlocked.as_mut().unwrap().1 = next;
                self.deleted_entry = Some(DeletedEntry {
                    token: token.clone(),
                    expires: std::time::Instant::now() + std::time::Duration::from_secs(30),
                });
                Ok(json!(token))
            }
            "undoDelete" | "forgetDelete" => {
                let token = arg("token")?;
                let deleted = self.deleted_entry.as_ref().filter(|d| d.token == token);
                if op == "forgetDelete" {
                    if deleted.is_some() {
                        self.deleted_entry = None;
                    }
                    return Ok(Value::Null);
                }
                deleted.ok_or("Время отмены истекло")?;
                let mut next = v.clone();
                next.restore_item(token)?;
                self.write(&next, pin)?;
                self.unlocked.as_mut().unwrap().1 = next;
                self.deleted_entry = None;
                Ok(Value::Null)
            }
            "restoreRevision" => {
                let id = arg("id")?;
                let index = r["index"].as_u64().and_then(|i| usize::try_from(i).ok())
                    .ok_or("Выберите версию")?;
                let mut next = v.clone();
                let entry = next.entries.iter_mut().find(|e| e.id == id).ok_or("Запись отсутствует")?;
                let revision = entry.history.get(index).ok_or("Версия отсутствует")?;
                if entry.updated_at != arg("expectedUpdated")? || (if r["desktopView"]==true {crate::desktop_entry::revision(revision)?} else {json!(revision)}) != r["revision"] {
                    return Err("История изменилась. Откройте запись повторно.");
                }
                let values: Values = if let Some(snapshot) = &revision.values {
                    serde_json::from_str(snapshot).map_err(|_| "Не удалось прочитать версию")?
                } else {
                    let mut values = entry.values.clone();
                    values.password = revision.password.clone().ok_or("Версия пуста")?;
                    values
                };
                if !next.folders.iter().any(|f| f.id == values.folder_id) {
                    return Err("Сначала восстановите исходную папку из корзины");
                }
                Self::replace_values(entry, values, arg("time")?.to_owned())?;
                self.write(&next, pin)?;
                self.unlocked.as_mut().unwrap().1 = next;
                Ok(json!(id))
            }
            "save" | "renameEntry" | "addFolder" => {
                let mut next = v.clone();
                if op == "save"
                    && let Some(expected) = r["expectedUpdated"].as_str()
                    && !arg("id")?.is_empty()
                {
                    let old = v
                        .entries
                        .iter()
                        .find(|e| e.id == r["id"])
                        .ok_or("Запись удалена. Создайте новую, чтобы сохранить правки.")?;
                    if old.updated_at != expected {
                        return Err("Запись изменилась во время редактирования");
                    }
                }
                let id = if op == "addFolder" {
                    let parent = arg("parent")?;
                    let name = arg("name")?.trim();
                    if name.is_empty() || !next.folders.iter().any(|f| f.id == parent) {
                        return Err("Проверьте название и папку");
                    }
                    let id = Uuid::new_v4().to_string();
                    next.folders.push(Folder {
                        id: id.clone(),
                        name: name.into(),
                        parent_id: parent.into(),
                    });
                    id
                } else {
                    let values: Values = if op == "renameEntry" {
                        let id = arg("id")?;
                        let mut values = v
                            .entries
                            .iter()
                            .find(|e| e.id == id)
                            .ok_or("Запись отсутствует")?
                            .values
                            .clone();
                        values.title = arg("title")?.trim().to_owned();
                        values
                    } else {
                        serde_json::from_value(r["values"].clone())
                            .map_err(|_| "Некорректные поля")?
                    };
                    let mut changes=r.get("attachmentChanges").cloned();
                    #[cfg(target_os="macos")]
                    if let Some(paths)=r["_attachmentPaths"].as_object(){
                        use base64::{Engine,engine::general_purpose::STANDARD};
                        let files=changes.get_or_insert_with(||json!({}));
                        for(name,path) in paths{
                            let bytes=fs::read(path.as_str().ok_or("Ошибка вложения")?).map_err(|_|"Ошибка чтения вложения")?;
                            files[name]=json!({"protected":true,"data":STANDARD.encode(bytes)});
                        }
                    }
                    Self::save_entry(
                        &mut next,
                        arg("id")?,
                        values,
                        arg("time")?.to_owned(),
                        false,
                        changes.as_ref(),
                    )?
                };
                self.write(&next, pin)?;
                self.unlocked.as_mut().unwrap().1 = next;
                if op=="save" && r["returnEntry"]==true {
                    let entry=self.unlocked.as_ref().unwrap().1.entries.iter().find(|e|e.id==id).ok_or("Запись отсутствует")?;
                    return crate::desktop_entry::view(entry);
                }
                Ok(json!(id))
            }
            _ => Err("Неизвестная операция"),
        }
    }
    fn content_digest(v: &Vault) -> Result<String, &'static str> {
        use sha2::{Digest, Sha256};
        let mut hash = Sha256::new();
        serde_json::to_writer(&mut hash, &(&v.folders, &v.entries))
            .map_err(|_| "Ошибка сравнения версий")?;
        Ok(format!("{:x}", hash.finalize()))
    }
    fn disk_operation(&mut self, op: &str, r: &Value) -> Result<Value, &'static str> {
        use crate::yandex::{Client, Job, Outcome};
        use sha2::{Digest, Sha256};
        let arg = |k: &str| r[k].as_str().ok_or("Некорректный запрос");
        let (pin, v) = self.unlocked.as_ref().ok_or("Хранилище заблокировано")?;
        // Shared credentials live in the native credential store and only enter the network job.
        let mut account = v.disk.clone();
        if let Some(binding) = &v.disk.shared_binding {
            account.token.clear();
            if !binding.is_empty() && Some(binding.as_str()) == r["accountBinding"].as_str() {
                account.token = r["accountToken"].as_str().unwrap_or("").to_owned();
            }
        }
        if op == "diskStatus" {
            return Ok(
                json!({"automatic":!v.disk.auto_password.is_empty(),"client":v.disk.client,"folder":v.disk.folder,"enabled":v.disk.shared_binding.as_ref().map_or(!v.disk.token.is_empty(), |id|!id.is_empty()),"shared":v.disk.shared_binding.is_some(),"connected":!account.token.is_empty(),"busy":self.cloud_job.is_some(),"pendingUpload":v.disk.upload.is_some(),"localModified":fs::metadata(&self.path).and_then(|m|m.modified()).ok().and_then(|t|t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d|d.as_secs())}),
            );
        }
        if op == "diskPoll" {
            let job = self.cloud_job.as_ref().ok_or("Нет операции")?;
            let result = job.poll();
            if matches!(result, Ok(None)) {
                return Ok(json!({"pending":true}));
            }
            self.cloud_job = None;
            let expected = self.restore_revision.take();
            let value = match result?.ok_or("Нет результата")? {
                Outcome::Info(mut value) => {
                    if let (Some(remote), Some(synced)) =
                        (value.get("remote"), v.disk.synced.as_ref())
                    {
                        value["conflict"] = json!(
                            remote["sha256"].as_str() != Some(&synced.remote)
                                && Self::content_digest(v)? != synced.local
                        );
                    }
                    if value["uploaded"] == true
                        && let Some(upload) = &v.disk.upload
                    {
                        let mut next = v.clone();
                        next.disk.synced = Some(crate::yandex::SyncVersion {
                            local: upload.local.clone(),
                            remote: upload.sha256.clone(),
                        });
                        next.disk.upload = None;
                        self.write(&next, pin)?;
                        self.unlocked.as_mut().unwrap().1 = next;
                        let _ =
                            fs::remove_file(self.state_path.with_extension("pending-upload.kdbx"));
                    }
                    value
                }
                Outcome::Token(token) => {
                    let mut next = v.clone();
                    next.disk.token = token.to_string();
                    self.write(&next, pin)?;
                    self.unlocked.as_mut().unwrap().1 = next;
                    json!({"connected":true})
                }
                outcome @ (Outcome::Restore(..) | Outcome::Merged(..) | Outcome::Automatic(..)) => {
                    let automatic = matches!(outcome, Outcome::Automatic(..));
                    let current = fs::read(&self.path).map_err(|_| "Ошибка чтения")?;
                    if expected != Some(Sha256::digest(&current).to_vec()) {
                        return Err(
                            "Локальная база изменилась во время обмена и сохранена. Снова проверьте версии.",
                        );
                    }
                    let (mut next, remote_digest) = match outcome {
                        Outcome::Restore(data, password) => (
                            crate::kdbx::import(&data, &password, None)?,
                            format!("{:x}", Sha256::digest(&data)),
                        ),
                        Outcome::Merged(vault, digest) | Outcome::Automatic(vault, digest) => {
                            (*vault, digest)
                        }
                        _ => unreachable!(),
                    };
                    next.disk = v.disk.clone();
                    next.disk.auto_base = crate::yandex::automatic::baseline(&next)?;
                    next.disk.synced = Some(crate::yandex::SyncVersion {
                        remote: remote_digest,
                        local: Self::content_digest(&next)?,
                    });
                    next.disk.upload = None;
                    next.mcp_token.clone_from(&v.mcp_token);
                    next.trash.clone_from(&v.trash);
                    let refreshed =
                        !automatic || next.entries != v.entries || next.folders != v.folders;
                    if refreshed {
                        storage::persist(
                            &self.state_path.with_extension("before-restore.kdbx"),
                            &current,
                        )
                        .map_err(|_| "Не удалось сохранить локальный снимок")?;
                    }
                    if !automatic {
                        self.mcp = None;
                    }
                    self.write(&next, pin)?;
                    self.deleted_entry = None;
                    self.unlocked.as_mut().unwrap().1 = next;
                    let _ = fs::remove_file(self.state_path.with_extension("pending-upload.kdbx"));
                    json!({"restored":refreshed})
                }
            };
            return Ok(json!({"pending":false,"result":value}));
        }
        if self.cloud_job.is_some() {
            return Err("Дождитесь завершения текущей операции");
        }
        match op {
            "diskAutoConfigure" | "diskBind" | "diskConfigure" | "diskAuthorize"
            | "diskDisconnect" | "diskCallback" | "diskCancelUpload" => {
                let mut next = v.clone();
                let value = match op {
                    "diskAutoConfigure" => {
                        next.disk.auto_password = if r["enabled"] == true {
                            if account.token.is_empty() {
                                return Err("Сначала подключите Яндекс Диск");
                            }
                            let password = arg("password")?;
                            if password.is_empty() {
                                return Err("Введите пароль облачной базы KeePass");
                            }
                            if next.disk.auto_password != password {
                                next.disk.synced = None;
                                next.disk.auto_base.clear();
                            }
                            password.into()
                        } else {
                            String::new()
                        };
                        Value::Null
                    }
                    "diskBind" => {
                        let enabled = r["enabled"]
                            .as_bool()
                            .ok_or("Выберите режим синхронизации")?;
                        let binding = if enabled { arg("accountBinding")? } else { "" };
                        if enabled && binding.is_empty() {
                            return Err("Сначала настройте подключение в общих настройках");
                        }
                        let folder = if enabled {
                            arg("folder")?.trim()
                        } else {
                            &v.disk.folder
                        };
                        if v.disk.shared_binding.as_deref() == Some(binding)
                            && folder == v.disk.folder
                        {
                            return Ok(Value::Null);
                        }
                        next.disk.disconnect();
                        next.disk.configure("", folder)?;
                        next.disk.shared_binding = Some(binding.into());
                        Value::Null
                    }
                    "diskConfigure" => {
                        let client = arg("client")?.trim();
                        let folder = arg("folder")?.trim();
                        if client == v.disk.client && folder == v.disk.folder {
                            return Ok(Value::Null);
                        }
                        next.disk.configure(client, folder)?;
                        Value::Null
                    }
                    "diskAuthorize" => json!(next.disk.authorize()?),
                    "diskCancelUpload" => {
                        next.disk.upload = None;
                        Value::Null
                    }
                    "diskDisconnect" => {
                        next.disk.disconnect();
                        Value::Null
                    }
                    _ => {
                        let (code, verifier) = next.disk.callback(arg("callback")?)?;
                        self.write(&next, pin)?;
                        self.cloud_job = Some(Job::start(
                            move |c| c.exchange(code, verifier),
                            next.disk.clone(),
                        ));
                        self.unlocked.as_mut().unwrap().1 = next;
                        return Ok(Value::Null);
                    }
                };
                self.write(&next, pin)?;
                self.unlocked.as_mut().unwrap().1 = next;
                if self.unlocked.as_ref().unwrap().1.disk.upload.is_none() {
                    let _ = fs::remove_file(self.state_path.with_extension("pending-upload.kdbx"));
                }
                return Ok(value);
            }
            _ => {}
        }
        if account.token.is_empty() {
            return Err("Сначала подключите Яндекс Диск");
        }
        let job = match op {
            "diskRetryUpload" => {
                let pending = v.disk.upload.as_ref().ok_or("Нет отложенной отправки")?;
                let bytes = fs::read(self.state_path.with_extension("pending-upload.kdbx"))
                    .map_err(|_| "Нет файла отложенной отправки. Проверьте версии.")?;
                if format!("{:x}", Sha256::digest(&bytes)) != pending.sha256 {
                    return Err("Копия для отправки изменилась. Проверьте версии.");
                }
                let expected = pending.expected.clone();
                Job::start(move |c| c.upload(bytes, expected), account)
            }
            "diskAutoSync" => {
                if account.auto_password.is_empty() || account.upload.is_some() {
                    return Err("Автообмен выключен или ожидает ручной отправки");
                }
                let mut local = v.clone();
                local.disk = Default::default();
                local.mcp_token.clear();
                let digest = Self::content_digest(v)?;
                self.restore_revision = Some(
                    Sha256::digest(fs::read(&self.path).map_err(|_| "Ошибка чтения")?).to_vec(),
                );
                let choices = r["choices"].clone();
                if choices["versions"].is_object() {
                    let snapshot=fs::read(&self.path).map_err(|_|"Ошибка чтения локальной базы")?;
                    storage::persist(&self.state_path.with_extension("before-restore.kdbx"),&snapshot)
                        .map_err(|_|"Не удалось сохранить локальный снимок")?;
                }
                Job::start(move |c| c.automatic(local, digest, choices), account)
            }
            "diskInspect" => Job::start(Client::inspect, account),
            "diskFolders" | "diskVersions" => {
                let versions = op == "diskVersions";
                Job::start(move |c| c.list(versions), account)
            }
            "diskUpload" | "diskRestore" | "diskMerge" => {
                if r["confirmed"] != true || r.get("expected").is_none() {
                    return Err("Подтвердите операцию после проверки облачной версии");
                }
                let password = Zeroizing::new(arg("password")?.to_owned());
                let expected = r["expected"].clone();
                if op == "diskUpload" {
                    let bytes = crate::kdbx::export(v, &password, None)?;
                    let mut next = v.clone();
                    next.disk.upload = Some(crate::yandex::PendingUpload {
                        local: Self::content_digest(v)?,
                        expected: expected.clone(),
                        sha256: format!("{:x}", Sha256::digest(&bytes)),
                    });
                    storage::persist(
                        &self.state_path.with_extension("pending-upload.kdbx"),
                        &bytes,
                    )
                    .map_err(|_| "Не удалось сохранить файл для повторной отправки")?;
                    self.write(&next, pin)?;
                    self.unlocked.as_mut().unwrap().1 = next;
                    Job::start(move |c| c.upload(bytes, expected), account)
                } else {
                    self.restore_revision = Some(
                        Sha256::digest(fs::read(&self.path).map_err(|_| "Ошибка чтения")?).to_vec(),
                    );
                    let version = r["version"].as_str().unwrap_or_default().to_owned();
                    if op == "diskMerge" {
                        if !version.is_empty() || expected.is_null() {
                            return Err("Для объединения выберите текущую облачную базу");
                        }
                        let mut local = v.clone();
                        local.disk = Default::default();
                        local.mcp_token.clear();
                        Job::start(move |c| c.merge(local, password, expected), account)
                    } else {
                        let bytes = crate::kdbx::export(v, &password, None)?;
                        Job::start(
                            move |c| c.restore(bytes, password, version, expected),
                            account,
                        )
                    }
                }
            }
            _ => return Err("Неизвестная операция Диска"),
        };
        self.cloud_job = Some(job);
        Ok(Value::Null)
    }
}

fn https_origin(website: &str) -> Option<url::Origin> {
    let url = url::Url::parse(website).ok()?;
    (url.scheme() == "https" && url.has_host() && url.username().is_empty()
        && url.password().is_none()).then(|| url.origin())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unsupported_file_is_rejected_before_creating_state() {
        let dir=tempfile::tempdir().unwrap();
        let old=dir.path().join("archive.kk");
        fs::write(&old,b"existing vault").unwrap();
        assert!(Session::new(old.clone(),[1;32]).is_err());
        assert_eq!(fs::read(old).unwrap(),b"existing vault");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(),1);
    }
    #[test]
    fn kdbx_document_edits_reopens_and_rejects_overwrite() {
        let dir=tempfile::tempdir().unwrap();
        let path=dir.path().join("portable.kdbx");
        let mut legacy=Session::new(path.clone(),[8;32]).unwrap();
        legacy.call(json!({"op":"create","pin":"portable"})).unwrap();
        let mut values=json!({"title":"Example","username":"fixture","password":"test","customFields":[{"name":"Test","value":"abc","type":"protected"}]});
        let id=legacy.call(json!({"op":"save","id":"","values":values,"time":"2026-01-01T00:00:00Z","attachmentChanges":{"test.bin":{"data":"AAEC","protected":true}}})).unwrap();
        values["note"]=json!("edited");
        legacy.call(json!({"op":"save","id":id,"values":values,"time":"2026-01-02T00:00:00Z"})).unwrap();
        drop(legacy);
        let mut session=Session::new(path.clone(),[77;32]).unwrap();
        let open=json!({"op":"unlock","pin":"portable"});
        session.call(open.clone()).unwrap();
        let get=json!({"op":"get","id":id});
        let entry=session.call(get.clone()).unwrap();
        assert_eq!(entry["attachments"]["test.bin"]["data"],"AAEC");
        assert_eq!(entry["history"].as_array().unwrap().len(),1);
        assert_eq!(entry["customFields"][0]["value"],"abc");
        values["note"]=json!("edited again");
        session.call(json!({"op":"save","id":id,"values":values,"time":"2026-01-03T00:00:00Z","attachmentChanges":{"test.bin":null}})).unwrap();
        session.call(json!({"op":"lock"})).unwrap();
        session.call(open).unwrap();
        let entry=session.call(get).unwrap();
        assert_eq!(entry["note"],"edited again");
        let revisions=entry["history"].as_array().unwrap();
        assert_eq!(revisions.len(),2);
        for rev in revisions {
            let snapshot:Value=serde_json::from_str(rev["values"].as_str().unwrap()).unwrap();
            assert_eq!(snapshot["attachments"]["test.bin"]["data"],"AAEC");
        }
        let external=b"external replacement";
        fs::write(&path,external).unwrap();
        assert!(session.call(json!({"op":"addFolder","parent":"root","name":"Conflict"})).is_err());
        assert_eq!(fs::read(path).unwrap(),external);
    }
    #[test]
    fn batch_gestures_preserve_entries_and_undo_atomically() {
        let dir = tempfile::tempdir().unwrap();
        let mut session = Session::new(dir.path().join("fixture.kdbx"), [2; 32]).unwrap();
        session.call(json!({"op":"create","pin":"test"})).unwrap();
        let parent=session.call(json!({"op":"addFolder","parent":"root","name":"Lab"})).unwrap();
        let mut items=Vec::new();
        for title in ["one","two"] {
            let id=session.call(json!({"op":"save","id":"","time":"test","values":{"title":title,"username":"a","password":"b"}})).unwrap();
            items.push(json!({"kind":"entry","id":id,"from":"root"}));
        }
        let get=|item:&Value|json!({"op":"get","id":item["id"]});
        let undo=|token:Value|json!({"op":"undoGesture","time":"test","token":token});
        for action in ["move","group","archive","trash"] {
            let token=session.call(json!({"op":"gesture","action":action,"to":parent,"items":items,"name":"Pair","time":"test"})).unwrap();
            for item in &items {
                let record=session.call(get(item));
                if action=="trash"{assert!(record.is_err())}
                else{assert_ne!(record.unwrap()["folderId"],"root")}
            }
            session.call(undo(token)).unwrap();
            for item in &items{assert_eq!(session.call(get(item)).unwrap()["folderId"],"root")}
            assert_eq!(session.unlocked.as_ref().unwrap().1.folders.len(),2);
        }
        let bad=json!([items[0],{"kind":"entry","id":"missing","from":"root"}]);
        assert!(session.call(json!({"op":"gesture","action":"group","to":parent,"name":"Pair","items":bad,"time":"test"})).is_err());
        assert_eq!(session.call(get(&items[0])).unwrap()["folderId"],"root");
        assert_eq!(session.unlocked.as_ref().unwrap().1.folders.len(),2);
        let group=json!([{"kind":"folder","id":parent,"from":"root"}]);
        for action in ["archive","trash"] {
            let token=session.call(json!({"op":"gesture","action":action,"items":group,"time":"test"})).unwrap();
            session.call(undo(token)).unwrap();
            assert!(session.unlocked.as_ref().unwrap().1.folders.iter().any(|f| f.id==parent && f.parent_id=="root"));
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn connection_addresses_are_bound_to_unlocked_entries() {
        let dir = tempfile::tempdir().unwrap();
        let mut session = Session::new(dir.path().join("vault.kdbx"), [7; 32]).unwrap();
        session.call(json!({"op":"create","pin":"fixture"})).unwrap();
        let folder = session.call(json!({"op":"addFolder","name":"Lab","parent":"root"})).unwrap();
        let id = session.call(json!({"op":"save","id":"","time":"2026-01-01T00:00:00Z","values":{
            "title":"Server","username":"demo","password":"","website":"ssh://host.test",
            "customFields":[{"name":"Files","type":"text","value":"sftp://host.test"}]}})).unwrap();
        let login = |address| json!({"op":"connectionLogin","id":id,"url":address});
        assert_eq!(session.call(login("sftp://host.test")).unwrap(), "demo");
        assert!(session.call(login("ssh://other.test")).is_err());
        let list=session.call(json!({"op":"list","folder":folder,"query":"","directOnly":true,"finderColumns":true})).unwrap();
        assert_eq!(list["columns"]["root"],json!([{"id":id,"title":"Server"}]));
        session.call(json!({"op":"lock"})).unwrap();
        assert!(session.call(login("ssh://host.test")).is_err());
    }

    #[test]
    fn autofill_checks_origin_and_lock_again_when_releasing_field() {
        let dir = tempfile::tempdir().unwrap();
        let mut session = Session::new(dir.path().join("vault.kdbx"), [7; 32]).unwrap();
        session.call(json!({"op":"create","pin":"fixture"})).unwrap();
        let origin = "https://login.example.test";
        let save = |username| json!({"op":"save","id":"","time":"2026-01-01T00:00:00Z","values":{
            "title":"Account","username":username,"password":"fixture-secret","customFields":[{"name":"OTP","type":"oneTimePassword","value":"JBSWY3DPEHPK3PXP"}],"website":"https://login.example.test/path"}});
        let id = session.call(save("first")).unwrap();
        session.call(save("second")).unwrap();
        let list = session.call(json!({"op":"autofillCandidates","origin":origin})).unwrap();
        assert_eq!(list.as_array().unwrap().len(), 2);
        assert!(!list.to_string().contains("fixture-secret"));
        assert!(!list.to_string().contains("JBSWY3DPEHPK3PXP"));
        assert_eq!(list[0]["otp"],"1");
        let otp=session.call(json!({"op":"autofillField","id":id,"origin":origin,"field":"otp"})).unwrap();
        assert!(otp.as_str().is_some_and(|s|s.len()==6 && s.bytes().all(|b|b.is_ascii_digit())));
        let read = |site| json!({"op":"autofillField","id":id,"origin":site,"field":"password"});
        assert_eq!(session.call(read(origin)).unwrap(), "fixture-secret");
        for site in ["http://login.example.test","https://login.example.test.evil.test",
            "https://login.example.test:444","https://login.example.test@other.test"] {
            assert!(session.call(read(site)).is_err());
        }
        session.call(json!({"op":"lock"})).unwrap();
        assert!(session.call(read(origin)).is_err());
    }

    #[test]
    fn fill_usage_survives_lock_and_reopen_without_secret_values() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("vault.kdbx");
        let open = || Session::new(path.clone(), [7; 32]).unwrap();
        let mut session = open();
        session.call(json!({"op":"create","pin":"fixture"})).unwrap();
        let save = |title| json!({"op":"save","id":"","time":"2026-01-01T00:00:00Z",
            "values":{"title":title,"username":"fixture-private","password":"fixture-secret"}});
        let first = session.call(save("Web account")).unwrap();
        let second = session.call(save("App account")).unwrap();
        let all = json!({"op":"usageHistory"});
        assert_eq!(session.call(all.clone()).unwrap(), json!([]));
        for (id,kind,resource,app,field) in [
            (&first,"website","https://example.test/login?fixture-private","Browser","username"),
            (&second,"application","org.example.client","Client","password")
        ] {
            session.call(json!({"op":"recordAutofillUsage","id":id,"kind":kind,
                "resource":resource,"application":app,"field":field})).unwrap();
        }
        session.call(json!({"op":"lock"})).unwrap();
        assert!(session.call(all.clone()).is_err());
        drop(session);
        let mut reopened = open();
        reopened.call(json!({"op":"unlock","pin":"fixture"})).unwrap();
        let rows = reopened.call(all).unwrap();
        assert_eq!(rows.as_array().unwrap().len(),2);
        assert_eq!(rows[0]["resource"],"org.example.client");
        assert_eq!(rows[1]["resource"],"https://example.test");
        assert_eq!(rows[1]["title"],"Web account");
        assert!(!rows.to_string().contains("fixture-"));
        assert_eq!(reopened.call(json!({"op":"usageHistory","id":first})).unwrap(),json!([rows[1]]));
    }

    #[test]
    fn user_selected_file_survives_reopen_and_missing_file_is_not_recreated() {
        let folder = tempfile::tempdir().unwrap();
        let profile = tempfile::tempdir().unwrap();
        let path = folder.path().join("Работа.kdbx");
        let state = profile.path().join("vault.kdbx");
        let open = || Session::with_state(path.clone(), state.clone(), [42; 32]).unwrap();
        let create = json!({"op":"create","pin":"fixture-pin"});
        open().call(create.clone()).unwrap();
        assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 1);
        let mut session = open();
        session
            .call(json!({"op":"unlock","pin":"fixture-pin"}))
            .unwrap();
        let moved = folder.path().join("Перенесено.kdbx");
        fs::rename(&path, &moved).unwrap();
        assert_eq!(
            session.call(json!({"op":"status"})).unwrap()["exists"],
            true
        );
        assert!(session.call(create.clone()).is_err());
        assert!(!path.exists());
        fs::rename(moved, &path).unwrap();
        let bytes = fs::read(&path).unwrap();
        assert!(storage::persist_new(&path, b"replacement").is_err());
        assert_eq!(fs::read(&path).unwrap(), bytes);
    }

    #[test]
    fn trash_survives_process_restart_and_restores_tree() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("vault.kdbx");
        let mut session = Session::new(path.clone(), [23; 32]).unwrap();
        session
            .call(json!({"op":"create","pin":"fixture-pin"}))
            .unwrap();
        let parent = session
            .call(json!({"op":"addFolder","parent":"root","name":"Parent"}))
            .unwrap();
        let child = session
            .call(json!({"op":"addFolder","parent":parent,"name":"Child"}))
            .unwrap();
        let id=session.call(json!({"op":"save","id":"","time":"2026-01-01T00:00:00Z","values":{"title":"Example","username":"demo","password":"test-only","folderId":child}})).unwrap();
        session
            .call(json!({"op":"deleteFolder","id":parent,"confirmed":true}))
            .unwrap();
        drop(session);
        let mut session = Session::new(path, [23; 32]).unwrap();
        session
            .call(json!({"op":"unlock","pin":"fixture-pin"}))
            .unwrap();
        let items = session.call(json!({"op":"listDeleted"})).unwrap();
        assert_eq!(items[0]["name"], "Parent");
        assert!(!items.to_string().contains("test-only"));
        session
            .call(json!({"op":"restoreDeleted","id":items[0]["id"]}))
            .unwrap();
        assert_eq!(
            session.call(json!({"op":"get","id":id})).unwrap()["folderId"],
            child
        );
        assert_eq!(
            session.call(json!({"op":"folderInfo","id":child})).unwrap()["folder"]["parentId"],
            parent
        );
    }

    #[test]
    fn restore_revision_preserves_files_and_rejects_stale_selection() {
        let dir = tempfile::tempdir().unwrap();
        let mut session = Session::new(dir.path().join("vault.kdbx"), [42; 32]).unwrap();
        session.call(json!({"op":"create","pin":"fixture"})).unwrap();
        let values = json!({"title":"Fixture","username":"demo","password":"old"});
        let file = json!({"data":"YQ==","protected":true});
        let id = session.call(json!({"op":"save","id":"","time":"t1","values":values,
            "attachmentChanges":{"a.txt":file}})).unwrap();
        let mut newer = values.clone();
        newer["password"] = json!("new");
        session.call(json!({"op":"save","id":id,"time":"t2","values":newer,
            "attachmentChanges":{"a.txt":null}})).unwrap();
        let get = json!({"op":"get","id":id});
        let before = session.call(get.clone()).unwrap();
        let restore = json!({"op":"restoreRevision","id":id,"time":"t3","expectedUpdated":"t2",
            "index":0,"revision":before["history"][0]});
        session.call(restore.clone()).unwrap();
        assert!(session.call(restore).is_err());
        let after = session.call(get).unwrap();
        assert_eq!(after["password"], "old");
        assert_eq!(after["attachments"]["a.txt"], file);
        assert_eq!(after["history"].as_array().unwrap().len(), 2);
        assert_eq!(after["history"][0], before["history"][0]);
    }

    #[cfg(target_os="macos")]
    #[test]
    fn native_files_roundtrip_without_web_payloads() {
        let dir=tempfile::tempdir().unwrap();
        let mut session=Session::new(dir.path().join("v.kdbx"),[2;32]).unwrap();
        session.call(json!({"op":"create","pin":"test"})).unwrap();
        let path=dir.path().join("blob.bin");
        let bytes=(0u8..=255).cycle().take(2*1024*1024).collect::<Vec<_>>();
        fs::write(&path,&bytes).unwrap();
        let values=json!({"title":"Fixture","username":"user","password":"fixture"});
        let saved=session.call(json!({"op":"save","id":"","values":values,"time":"t1",
            "_attachmentPaths":{"blob.bin":path},"returnEntry":true})).unwrap();
        assert!(saved.to_string().len()<1024);
        let id=&saved["id"];
        let exported=dir.path().join("copy.bin");
        let export=json!({"op":"attachmentContent","id":id,"name":"blob.bin",
            "digest":saved["attachments"]["blob.bin"]["digest"],"_outputPath":exported});
        session.call(export.clone()).unwrap();
        assert_eq!(fs::read(&exported).unwrap(),bytes);
        let updated=session.call(json!({"op":"save","id":id,"time":"t2","values":values,
            "attachmentChanges":{"blob.bin":null},"returnEntry":true})).unwrap();
        assert!(updated.to_string().len()<2048);
        assert!(session.call(export.clone()).is_err());
        let mut historical=export.clone();historical["index"]=json!(0);
        session.call(historical).unwrap();
        session.call(json!({"op":"restoreRevision","id":id,"index":0,"expectedUpdated":"t2",
            "revision":updated["history"][0],"desktopView":true,"time":"t3"})).unwrap();
        session.call(export).unwrap();
        assert_eq!(fs::read(&exported).unwrap(),bytes);

        let db=dir.path().join("exchange.kdbx");
        let unlocked=&session.unlocked.as_ref().unwrap().1;
        fs::write(&db,crate::kdbx::export(unlocked,"test",None).unwrap()).unwrap();
        let mut imported=Session::new(dir.path().join("second.kdbx"),[3;32]).unwrap();
        imported.call(json!({"op":"createFromKdbx","pin":"test","password":"test","_databasePath":db})).unwrap();
        let entry=&imported.unlocked.as_ref().unwrap().1.entries[0];
        assert_eq!(entry.values.attachments["blob.bin"].data,unlocked.entries[0].values.attachments["blob.bin"].data);
        assert_eq!(entry.history.len(),unlocked.entries[0].history.len());
    }

    #[test]
    fn undo_expires_and_cannot_cross_sessions() {
        let dir = tempfile::tempdir().unwrap();
        let mut session = Session::new(dir.path().join("vault.kdbx"), [42; 32]).unwrap();
        session
            .call(json!({"op":"create","pin":"fixture-pin"}))
            .unwrap();
        for lock in [false, true] {
            let id = session.call(json!({"op":"save","id":"","time":"2026-01-01T00:00:00Z",
                "values":{"folderId":"root","title":"Example","username":"demo","password":"fixture-only"}})).unwrap();
            let token = session
                .call(json!({"op":"deleteEntry","id":id,"confirmed":true}))
                .unwrap();
            if lock {
                session.call(json!({"op":"lock"})).unwrap();
                session
                    .call(json!({"op":"unlock","pin":"fixture-pin"}))
                    .unwrap();
            } else {
                session.deleted_entry.as_mut().unwrap().expires = std::time::Instant::now();
            }
            assert!(
                session
                    .call(json!({"op":"undoDelete","token":token}))
                    .is_err()
            );
            assert!(session.call(json!({"op":"get","id":id})).is_err());
            assert!(session.deleted_entry.is_none());
        }
    }
}
