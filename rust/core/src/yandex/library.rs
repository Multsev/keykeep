//! Device-local bindings for an account's directory of ordinary encrypted KDBX documents.
use super::*;
use crate::storage;
use std::os::fd::AsRawFd;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
};

const INVALID: &str = "Некорректный файл или папка";
const LOCAL: &str = "Не удалось прочитать или сохранить локальную копию";
const MAX: u64 = 64 << 20;
pub(crate) static DOCUMENT_WRITE: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[derive(Default, Serialize, Deserialize)]
struct Binding {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    folder: Option<String>,
    name: String,
    #[serde(default)]
    report: Value,
    #[serde(default)]
    last: u64,
    #[serde(default)]
    backup: u64,
}
#[derive(Serialize, Deserialize)]
struct Library {
    folder: String,
    files: BTreeMap<String, Binding>,
}
impl Default for Library {
    fn default() -> Self {
        Self {
            folder: "KeyKeep".into(),
            files: Default::default(),
        }
    }
}
fn digest(data: &[u8]) -> String {
    hex::encode(Sha256::digest(data))
}
fn checked_name(name: &str) -> Result<&str> {
    if component(name) && name.to_ascii_lowercase().ends_with(".kdbx") {
        Ok(name)
    } else {
        Err(INVALID)
    }
}
fn disk_root(folder: &str) -> String {
    if folder.is_empty() { "disk:".into() } else { format!("disk:/{folder}") }
}
fn valid_folder(folder: &str) -> bool {
    folder.is_empty() || folder.split('/').all(component)
}
fn read_kdbx(path: &Path) -> Result<Vec<u8>> {
    if fs::metadata(path).map_err(|_| LOCAL)?.len() > MAX {
        return Err("Размер базы превышает 64 МБ");
    }
    let bytes = fs::read(path).map_err(|_| LOCAL)?;
    validate(&bytes)?;
    Ok(bytes)
}
fn validate(bytes: &[u8]) -> Result<()> {
    if bytes.len() < 12 || !bytes.starts_with(&[3, 217, 162, 154, 103, 251, 75, 181]) {
        Err(INVALID)
    } else {
        Ok(())
    }
}
fn save(path: &Path, lib: &Library) -> Result<()> {
    storage::persist(path, &serde_json::to_vec(lib).map_err(|_| LOCAL)?).map_err(|_| LOCAL)
}
impl Client {
    fn directory(&self, path: &str) -> Result<()> {
        let r = self.api("PUT", "", &[("path", path)])?;
        if matches!(r.status(), 201 | 409) {
            Ok(())
        } else {
            Err(SERVICE)
        }
    }
    fn ensure_path(&self, folder: &str) -> Result<()> {
        if folder.is_empty() { return Ok(()); }
        let mut path = String::from("disk:");
        for part in folder.split('/') {
            if !component(part) {
                return Err(INVALID);
            }
            path.push('/');
            path.push_str(part);
            self.directory(&path)?;
        }
        Ok(())
    }
    fn children(&self, path: &str, folders: bool) -> Result<Value> {
        let mut items = Vec::new();
        let mut offset = 0;
        loop {
            let r = self.api(
                "GET",
                "",
                &[
                    ("path", path),
                    ("limit", "200"),
                    ("offset", &offset.to_string()),
                ],
            )?;
            if r.status() == 404 && offset == 0 {
                break;
            }
            if r.status() != 200 {
                return Err(SERVICE);
            }
            let page = payload(r)?;
            let list = page["_embedded"]["items"].as_array().ok_or(SERVICE)?;
            for item in list {
                if item["name"].as_str().is_some_and(|n| {
                    if folders {
                        item["type"] == "dir" && component(n)
                    } else {
                        item["type"] == "file" && checked_name(n).is_ok()
                    }
                }) {
                    items.push(json!({"name":item["name"],"modified":item["modified"]}));
                }
            }
            offset += list.len();
            if list.is_empty()
                || offset >= page["_embedded"]["total"].as_u64().ok_or(SERVICE)? as usize
            {
                break;
            }
        }
        Ok(json!({"items":items}))
    }
    fn discover_page(&self, offset: u64, limit: u64) -> Result<Value> {
        let response = self.api("GET", "/files", &[("limit", &limit.to_string()), ("offset", &offset.to_string()),
            ("fields", "items.path,limit,offset")])?;
        if response.status() != 200 { return Err(SERVICE); }
        let page = payload(response)?;
        let items = page["items"].as_array().ok_or(SERVICE)?;
        let mut found = Vec::new();
        for item in items {
            let path = item["path"].as_str().and_then(|p| p.strip_prefix("disk:/")).ok_or(SERVICE)?;
            let (folder, name) = path.rsplit_once('/').unwrap_or(("", path));
            if checked_name(name).is_ok() && valid_folder(folder) && !folder.split('/').any(|p| p == "Резервные копии") {
                found.push(json!({"name":name, "folder":folder}));
            }
        }
        let more = !items.is_empty() && items.len() >= page["limit"].as_u64().unwrap_or(1000) as usize;
        Ok(json!({"items":found, "count":items.len(), "next":more.then_some(offset + items.len() as u64)}))
    }
    fn checked_download(&self, path: &str, info: &Value) -> Result<Vec<u8>> {
        let bytes = self.download(path)?;
        if info["sha256"] != digest(&bytes) {
            return Err(STALE);
        }
        validate(&bytes)?;
        Ok(bytes)
    }
    fn copy_version(&self, folder: &str, name: &str, bytes: &[u8]) -> Result<()> {
        let dir = format!("{}Резервные копии/{name}", if folder.is_empty() { String::new() } else { format!("{folder}/") });
        self.ensure_path(&dir)?;
        let path = format!(
            "disk:/{dir}/{}-{}.kdbx",
            chrono::Utc::now().format("%Y-%m-%d_%H-%M-%S"),
            uuid::Uuid::new_v4()
        );
        self.put(&path, bytes, false)?;
        if self.info(&path)?["sha256"] != digest(bytes) {
            return Err(STALE);
        }
        Ok(())
    }
    // The local receipt survives termination between a successful write and its acknowledgement.
    fn release_lease(&self, remote: &str, receipt: &Path) -> Result<()> {
        let ticket = match fs::read(receipt) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(_) => return Err(LOCAL),
        };
        let info = self.info(remote)?;
        if info["sha256"] == digest(&ticket) {
            let r = self.api("DELETE", "", &[("path", remote), ("permanently", "true")])?;
            if !(200..300).contains(&r.status()) && r.status() != 404 {
                return Err(SERVICE);
            }
        }
        fs::remove_file(receipt).map_err(|_| LOCAL)
    }
    fn publish_library(
        &self,
        folder: &str,
        name: &str,
        local: &[u8],
        expected: &Value,
        lock: &str,
        receipt: &Path,
    ) -> Result<bool> {
        self.ensure_path(folder)?;
        let path = format!("{}/{name}", disk_root(folder));
        if !self.info(lock)?.is_null() {
            return Err("Диск занят другим клиентом");
        }
        let ticket = uuid::Uuid::new_v4().to_string();
        storage::persist(receipt, ticket.as_bytes()).map_err(|_| LOCAL)?;
        self.put(lock, ticket.as_bytes(), false)?;
        if self.info(lock)?["sha256"] != digest(ticket.as_bytes()) {
            return Err("Диск занят другим клиентом");
        }
        let result = (|| {
            if self.info(&path)? != *expected {
                return Err(STALE);
            }
            if !expected.is_null() {
                self.copy_version(folder, name, &self.checked_download(&path, expected)?)?;
            }
            if self.info(&path)? != *expected {
                return Err(STALE);
            }
            self.put(&path, local, !expected.is_null())?;
            if self.info(&path)?["sha256"] != digest(local) {
                return Err(STALE);
            }
            Ok(!expected.is_null())
        })();
        self.release_lease(lock, receipt)?;
        result
    }
}

pub(crate) fn run(client: &Client, r: &Value) -> Result<Value> {
    let string = |k: &str| r[k].as_str().ok_or(INVALID);
    let base = PathBuf::from(string("stateDir")?).join(digest(string("binding")?.as_bytes()));
    fs::create_dir_all(&base).map_err(|_| LOCAL)?;
    let guard = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(base.join("library.lock"))
        .map_err(|_| LOCAL)?;
    if unsafe { libc::flock(guard.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
        return Err("Библиотека занята. Повторите обмен");
    }
    let config = base.join("library.json");
    let mut lib: Library = match fs::read(&config) {
        Ok(data) => serde_json::from_slice(&data).map_err(|_| LOCAL)?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Library::default(),
        Err(_) => return Err(LOCAL),
    };

    let id = r["id"].as_str().unwrap_or("");
    let folder = r["sourceFolder"].as_str().or_else(|| lib.files.get(id)?.folder.as_deref()).unwrap_or(&lib.folder).to_owned();
    if !valid_folder(&folder) { return Err(INVALID); }
    let root = disk_root(&folder);
    let baseline = base.join(digest(format!("{folder}/{id}").as_bytes()));
    if let Some(context) = r["context"].as_str() {
        if context != digest(string("binding")?.as_bytes()) {
            return Err("Аккаунт изменился. Проверьте выбор хранилищ");
        }
    }
    match string("action")? {
        "status" => Ok(
            json!({"folder":lib.folder,"files":lib.files,"context":digest(string("binding")?.as_bytes())}),
        ),
        "folders" => {
            let folder = r["parent"].as_str().unwrap_or("").trim_matches('/');
            if !folder.is_empty() && !folder.split('/').all(component) {
                return Err(INVALID);
            }
            client.children(&format!("disk:/{folder}"), true)
        }
        "archives" => client.children(&format!("{root}/Резервные копии"), true),
        "discover" => client.discover_page(r["offset"].as_u64().unwrap_or(0), 1000),
        "discoverProbe" => client.discover_page(r["offset"].as_u64().ok_or(INVALID)?, 1),
        "rootFiles" => client.children("disk:/", false),
        "list" => client.children(&root, false),
        "apply" => {
            let folder = string("folder")?.trim_matches('/');
            if folder.is_empty() || !folder.split('/').all(component) {
                return Err(INVALID);
            }
            let selected: BTreeMap<String, String> =
                serde_json::from_value(r["files"].clone()).map_err(|_| INVALID)?;
            let mut unique = BTreeSet::new();
            let sources: BTreeMap<String,String> = serde_json::from_value(r.get("sourceFolders").cloned().unwrap_or(json!({}))).map_err(|_| INVALID)?;
            for (key,name) in &selected {
                let source = sources.get(key).map(String::as_str).or_else(||lib.files.get(key)?.folder.as_deref()).unwrap_or(folder);
                if !valid_folder(source) { return Err(INVALID); }
                checked_name(name)?;
                if !unique.insert((source.to_owned(),name.to_lowercase())) {
                    return Err("Выбраны два файла с одинаковым именем");
                }
            }
            for (old_id, binding) in &lib.files {
                if (folder != lib.folder && binding.folder.is_none()) || sources.get(old_id).is_some_and(|new| Some(new) != binding.folder.as_ref()) || selected.get(old_id) != Some(&binding.name) {
                    let old_folder = binding.folder.as_deref().unwrap_or(&lib.folder);
                    let root = disk_root(old_folder);
                    let receipt = base
                        .join(digest(format!("{old_folder}/{old_id}").as_bytes()))
                        .with_extension("lease");
                    client.release_lease(
                        &format!("{root}/.keykeep-{}.lock", digest(binding.name.as_bytes())),
                        &receipt,
                    )?;
                }
            }
            if folder != lib.folder {
                lib.files.retain(|_, file| file.folder.is_some());
                lib.folder = folder.into();
            }
            lib.files.retain(|id, _| selected.contains_key(id));
            for (id, name) in selected {
                if lib
                    .files
                    .get(&id)
                    .is_none_or(|binding| binding.name != name || sources.get(&id).is_some_and(|new| Some(new) != binding.folder.as_ref()))
                {
                    let source = sources.get(&id).cloned().or_else(||lib.files.get(&id)?.folder.clone());
                    let old = base.join(digest(format!("{}/{id}",source.as_deref().unwrap_or(folder)).as_bytes()));
                    if old.exists() {
                        fs::remove_file(old).map_err(|_| LOCAL)?
                    }
                    lib.files.insert(
                        id,
                        Binding {
                            folder:source,
                            name,
                            ..Default::default()
                        },
                    );
                }
            }
            save(&config, &lib)?;
            Ok(json!({}))
        }
        "attach" => {
            let name = checked_name(string("name")?)?;
            if id.is_empty() || lib.files.contains_key(id) || lib.files.values().any(|f|
                f.folder.as_deref().unwrap_or(&lib.folder) == folder && f.name == name) {
                return Err("Это хранилище уже подключено");
            }
            let path = format!("{root}/{name}");
            let data = client.checked_download(&path, &client.info(&path)?)?;
            let destination = Path::new(string("destination")?);
            storage::persist_new(destination, &data).map_err(|_| LOCAL)?;
            lib.files.insert(id.into(), Binding {
                name: name.into(), folder: Some(folder), last: now(), ..Default::default()
            });
            if let Err(error) = storage::persist(&baseline, &data).map_err(|_| LOCAL).and_then(|_| save(&config, &lib)) {
                let _ = fs::remove_file(destination);
                let _ = fs::remove_file(&baseline);
                return Err(error);
            }
            Ok(json!({"id":id}))
        }
        "restore" => {
            let name = checked_name(string("name")?)?;
            let path = if let Some(file) = r["version"].as_str() {
                format!("{root}/Резервные копии/{name}/{}", checked_name(file)?)
            } else {
                format!("{root}/{name}")
            };
            let data = client.checked_download(&path, &client.info(&path)?)?;
            storage::persist_new(Path::new(string("destination")?), &data)
                .map_err(|_| "Выберите новое имя для восстановленного файла")?;
            Ok(json!({}))
        }
        "versions" => client.children(
            &format!("{root}/Резервные копии/{}", checked_name(string("name")?)?),
            false,
        ),
        action => {
            let result = (|| -> Result<Value> {
                let file = lib.files.get_mut(id).ok_or("Синхронизация выключена")?;
                let path = Path::new(string("file")?);
                let local = read_kdbx(path)?;
                if action == "backup" {
                    client.copy_version(&folder, &file.name, &local)?;
                    file.backup = now();
                    save(&config, &lib)?;
                    return Ok(json!({}));
                }
                if action != "sync" && action != "republish" {
                    return Err(INVALID);
                }
                let remote_path = format!("{root}/{}", file.name);
                let lock = format!("{root}/.keykeep-{}.lock", digest(file.name.as_bytes()));
                let receipt = baseline.with_extension("lease");
                client.release_lease(&lock, &receipt)?;
                let remote = client.info(&remote_path)?;
                let hash = digest(&local);
                let old = match fs::read(&baseline) {
                    Ok(b) => Some(digest(&b)),
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
                    Err(_) => return Err(LOCAL),
                };
                let mut changed = false;
                if remote["sha256"] == hash {
                    if old.as_deref() == Some(&hash) && file.last != 0 {
                        return Ok(json!({"status":"synced","changed":false}));
                    }
                    storage::persist(&baseline, &local).map_err(|_| LOCAL)?;
                } else if remote.is_null() && old.is_some() && action != "republish" {
                    return Ok(json!({"status":"deleted"}));
                } else if remote.is_null()
                    || (old.is_some() && remote["sha256"].as_str() == old.as_deref())
                {
                    if client.publish_library(
                        &folder,
                        &file.name,
                        &local,
                        &remote,
                        &lock,
                        &receipt,
                    )? {
                        file.backup = now()
                    }
                    storage::persist(&baseline, &local).map_err(|_| LOCAL)?;
                } else if old.as_deref() == Some(&hash) {
                    let data = client.checked_download(&remote_path, &remote)?;
                    let _lock = DOCUMENT_WRITE.lock().map_err(|_| LOCAL)?;
                    if digest(&read_kdbx(path)?) != hash {
                        return Err(STALE);
                    }
                    storage::persist(path, &data).map_err(|_| LOCAL)?;
                    storage::persist(&baseline, &data).map_err(|_| LOCAL)?;
                    changed = true;
                } else {
                    if old.is_some() {
                        let data = client.checked_download(&remote_path, &remote)?;
                        storage::persist(&baseline.with_extension("incoming"), &data)
                            .map_err(|_| LOCAL)?;
                    }
                    return Ok(
                        json!({"status":if old.is_none(){"collision"}else{"conflict"},"base":baseline,"remote":remote["sha256"],"remoteModified":remote["modified"],"localModified":fs::metadata(path).ok().and_then(|m|m.modified().ok()).and_then(|t|t.duration_since(UNIX_EPOCH).ok()).map(|d|d.as_secs())}),
                    );
                }
                file.last = now();
                save(&config, &lib)?;
                let expected = if changed {
                    remote["sha256"].as_str().ok_or(STALE)?
                } else {
                    &hash
                };
                let status = if digest(&read_kdbx(path)?) == expected {
                    "synced"
                } else {
                    "pending"
                };
                Ok(json!({"status":status,"changed":changed}))
            })();
            if matches!(action, "sync" | "republish") {
                if let Some(file) = lib.files.get_mut(id) {
                    let report = match &result {
                        Ok(v) => {
                            json!({"status":v["status"],"localModified":v["localModified"],"remoteModified":v["remoteModified"]})
                        }
                        Err(e) => json!({"error":e}),
                    };
                    if file.report != report {
                        file.report = report;
                        save(&config, &lib)?
                    }
                }
            }
            result
        }
    }
}

pub(crate) fn merge_items<T: Clone + PartialEq>(
    base: &[T],
    local: &[T],
    remote: &[T],
    identify: impl Fn(&T) -> (&String, &String),
    kind: &str,
    choices: &Value,
    conflicts: &mut Vec<Value>,
) -> Vec<T> {
    let map = |items: &[T]| {
        items
            .iter()
            .map(|v| (identify(v).0.clone(), v.clone()))
            .collect::<BTreeMap<_, _>>()
    };
    let (a, l, r) = (map(base), map(local), map(remote));
    let ids: BTreeSet<_> = l.keys().chain(r.keys()).collect();
    let mut result = vec![];
    for id in ids {
        let (old, left, right) = (a.get(id), l.get(id), r.get(id));
        let key = format!("{kind}/{id}");
        let chosen = if left == right || right == old {
            left
        } else if left == old {
            right
        } else {
            match choices[&key].as_str() {
                Some("local") => left,
                Some("remote") => right,
                _ => {
                    if let Some(item) = left.or(right) {
                        conflicts.push(json!({"id":key,"name":identify(item).1,
                    "localExists":left.is_some(),"remoteExists":right.is_some()}));
                    }
                    left
                }
            }
        };
        if let Some(value) = chosen {
            result.push(value.clone())
        }
    }
    result
}
