//! Edit a KeePass document in place, retaining metadata that the UI does not represent.
use super::*;
use crate::trash::TrashItem;
use keepass::db::{CustomDataItem, CustomDataValue, EntryMut, GroupId, Times};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::{fs, path::Path};

const TRASH_LOCATIONS: &str = "org.keykeep.TrashLocations";
#[derive(Serialize, Deserialize)]
struct TrashLocation {
    token: String,
    ancestors: Vec<Folder>,
}

pub(crate) struct Document {
    database: Database,
    key: DatabaseKey,
    digest: [u8; 32],
}
fn group_id(root: GroupId, id: &str) -> GroupId {
    if id == "root" {
        root
    } else {
        exchange_id("folder", id).into()
    }
}
fn set_values(
    entry: &mut EntryMut<'_>,
    old: Option<&Values>,
    v: &Values,
) -> Result<(), &'static str> {
    for (name, value, previous) in [
        (TITLE, &v.title, old.map(|v| &v.title)),
        (USERNAME, &v.username, old.map(|v| &v.username)),
        (PASSWORD, &v.password, old.map(|v| &v.password)),
        (URL, &v.website, old.map(|v| &v.website)),
        (NOTES, &v.note, old.map(|v| &v.note)),
    ] {
        if previous == Some(value) {
            continue;
        }
        if name == PASSWORD || entry.fields.get(name).is_some_and(|f| f.is_protected()) {
            entry.set_protected(name, value);
        } else {
            entry.set_unprotected(name, value);
        }
    }
    if old.map(|v| &v.custom_fields) != Some(&v.custom_fields) {
        if let Some(old) = old {
            for f in &old.custom_fields {
                if !v.custom_fields.iter().any(|n| n.name == f.name) {
                    entry.fields.remove(&f.name);
                }
            }
        }
        let mut layout = Vec::new();
        for f in &v.custom_fields {
            if KNOWN_FIELDS.contains(&f.name.as_str())
                || matches!(f.name.as_str(), ORDER | UPDATED | HISTORY)
            {
                return Err(INVALID);
            }
            if matches!(
                f.kind,
                FieldType::Text | FieldType::Phone | FieldType::Email | FieldType::Website
            ) {
                entry.set_unprotected(&f.name, &f.value);
            } else {
                entry.set_protected(&f.name, &f.value);
            }
            layout.push((&f.name, &f.kind));
        }
        if layout.is_empty() {
            entry.fields.remove(ORDER);
        } else {
            entry.set_protected(ORDER, serde_json::to_string(&layout).map_err(|_| INVALID)?);
        }
    }
    if let Some(old) = old {
        for name in old.attachments.keys() {
            if !v.attachments.contains_key(name) {
                entry.unlink_attachment(name);
            }
        }
    }
    for (name, a) in &v.attachments {
        if old.and_then(|v| v.attachments.get(name)) == Some(a) {
            continue;
        }
        if entry.as_ref().attachment_by_name(name).is_some() {
            entry.unlink_attachment(name);
        }
        let bytes = STANDARD.decode(&a.data).map_err(|_| INVALID)?;
        entry.add_attachment(
            name,
            if a.protected {
                db::Value::protected(bytes)
            } else {
                db::Value::unprotected(bytes)
            },
        );
    }
    Ok(())
}
fn timestamp(date: &str) -> Option<chrono::NaiveDateTime> {
    chrono::DateTime::parse_from_rfc3339(date)
        .ok()
        .map(|d| d.naive_utc())
}
fn revision_values(rev: &Revision, entry: &Entry) -> Result<Values, &'static str> {
    if let Some(json) = &rev.values {
        return serde_json::from_str(json).map_err(|_| INVALID);
    }
    let mut values = entry.values.clone();
    values.password = rev.password.clone().ok_or(INVALID)?;
    Ok(values)
}

fn mapped_parent(id: &str) -> String {
    if id == "root" {
        id.into()
    } else {
        exchange_id("folder", id).to_string()
    }
}

fn verify_migration(
    database: &Database,
    folders: &[Folder],
    entries: &[Entry],
) -> Result<(), &'static str> {
    const ERROR: &str = "Проверка данных нового KDBX не пройдена";
    let root = database.root().id();
    for f in folders.iter().filter(|f| f.id != "root") {
        let g = database.group(group_id(root, &f.id)).ok_or(ERROR)?;
        if g.name != f.name || g.parent().map(|p| p.id()) != Some(group_id(root, &f.parent_id)) {
            return Err(ERROR);
        }
    }
    if database.iter_all_entries().count() != entries.len() {
        return Err(ERROR);
    }
    for source in entries {
        let entry = database
            .entry(exchange_id("entry", &source.id).into())
            .ok_or(ERROR)?;
        let parent = mapped_parent(&source.values.folder_id);
        let mut expected = source.values.clone();
        expected.folder_id = parent.clone();
        if entry.parent().id() != group_id(root, &source.values.folder_id)
            || read_values(&entry, &parent)? != expected
            || modified(&entry) != source.updated_at
        {
            return Err(ERROR);
        }
        let count = entry.history.as_ref().map_or(0, |h| h.get_entries().len());
        if count != source.history.len() {
            return Err(ERROR);
        }
        for (index, revision) in source.history.iter().rev().enumerate() {
            let native = entry.historical(index).ok_or(ERROR)?;
            let mut values = revision_values(revision, source)?;
            values.folder_id = mapped_parent(&values.folder_id);
            if read_values(&native, &values.folder_id)? != values
                || modified(&native) != revision.changed_at
            {
                return Err(ERROR);
            }
        }
    }
    Ok(())
}
fn new_entry(doc: &mut Database, parent: GroupId, e: &Entry) -> Result<(), &'static str> {
    let mut group = doc.group_mut(parent).ok_or(INVALID)?;
    let mut item = group
        .add_entry_with_id(exchange_id("entry", &e.id).into())
        .map_err(|_| INVALID)?;
    let mut last = None;
    for rev in &e.history {
        let values = revision_values(rev, e)?;
        set_values(&mut item, last.as_ref(), &values)?;
        item.times.last_modification = timestamp(&rev.changed_at);
        item.set_protected(UPDATED, &rev.changed_at);
        drop(item.track_changes());
        last = Some(values);
    }
    set_values(&mut item, last.as_ref(), &e.values)?;
    item.times.last_modification = timestamp(&e.updated_at);
    item.set_protected(UPDATED, &e.updated_at);
    Ok(())
}
impl Document {
    pub(crate) fn open(
        bytes: &[u8],
        password: &str,
        keyfile: Option<&[u8]>,
    ) -> Result<(Self, Vault), &'static str> {
        let key = key(password, keyfile)?;
        if password.is_empty() {
            if let Some(mut file) = keyfile {
                let only = DatabaseKey::new().with_keyfile(&mut file).map_err(|_| "Ошибка ключевого файла")?;
                if let Ok(opened) = Self::from_key(bytes, only) { return Ok(opened); }
            }
        }
        Self::from_key(bytes,key)
    }
    pub(crate) fn reload(&self, bytes:&[u8])->Result<Option<(Self,Vault)>, &'static str>{
        if Sha256::digest(bytes)[..]==self.digest{return Ok(None)}
        Self::from_key(bytes,self.key.clone()).map(Some)
    }
    pub(crate) fn cloud_version(&self,bytes:&[u8])->Result<Vault,&'static str>{
        Self::from_key(bytes,self.key.clone()).map(|(_,v)|v)
    }
    fn from_key(bytes:&[u8],key:DatabaseKey)->Result<(Self,Vault), &'static str>{
        let database = Database::parse(bytes, key.clone())
            .map_err(|_| "Проверьте пароль и ключевой файл KeePass")?;
        if !matches!(
            database.config.version,
            keepass::config::DatabaseVersion::KDB4(0 | 1)
        ) {
            return Err("Для прямой записи нужен KDBX 4.0 или 4.1. Сохраните копию в KDBX 4.1.");
        }
        let mut vault = Vault::from_android(None, None)?;
        read_group(database.root(), "root", &mut vault, 0)?;
        load_usage(&database,&mut vault)?;
        // Project native trash into the UI without discarding the original document.
        if let Some(bin) = database.meta.recyclebin_uuid.map(|u| u.to_string()) {
            let locations: HashMap<String, TrashLocation> = match database
                .meta
                .custom_data
                .get(TRASH_LOCATIONS)
                .and_then(|i| i.value.as_ref())
            {
                Some(CustomDataValue::String(s)) => serde_json::from_str(s).map_err(|_| INVALID)?,
                None => HashMap::new(),
                _ => return Err(INVALID),
            };
            let objects: Vec<_> = vault
                .entries
                .iter()
                .filter(|e| e.values.folder_id == bin)
                .map(|e| (e.id.clone(), false))
                .chain(
                    vault
                        .folders
                        .iter()
                        .filter(|f| f.parent_id == bin && f.id != bin)
                        .map(|f| (f.id.clone(), true)),
                )
                .collect();
            for (id, folder) in objects {
                vault.trash_item(&id, folder)?;
                let t = vault.trash.last_mut().unwrap();
                t.ancestors = locations
                    .get(&id)
                    .map(|l| l.ancestors.clone())
                    .unwrap_or_default();
                t.id = locations
                    .get(&id)
                    .map(|l| l.token.clone())
                    .unwrap_or_else(|| id.clone());
                let parent = t.ancestors.last().map_or("root", |f| &f.id).to_owned();
                if folder {
                    t.folders
                        .iter_mut()
                        .find(|f| f.id == id)
                        .ok_or(INVALID)?
                        .parent_id = parent;
                } else {
                    t.entries[0].values.folder_id = parent;
                }
            }
            vault.folders.retain(|f| f.id != bin);
        }
        vault.validate()?;
        Ok((
            Self {
                database,
                key,
                digest: Sha256::digest(bytes).into(),
            },
            vault,
        ))
    }
    pub(crate) fn create(
        path: &Path,
        state: &Path,
        v: &Vault,
        password: &str,
        keyfile: Option<&[u8]>,
    ) -> Result<Self, &'static str> {
        let mut database = Database::new();
        database.config.kdf_config = keepass::config::KdfConfig::Argon2id {
            iterations: 3,
            memory: 64 * 1024 * 1024,
            parallelism: 2,
            version: Default::default(),
        };
        database.root_mut().name = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("KeyKeep")
            .to_owned();
        let mut doc = Self {
            database,
            key: key(password, keyfile)?,
            digest: [0; 32],
        };
        doc.commit(path, state, None, v, password)?;
        Ok(doc)
    }
    pub(crate) fn commit(
        &mut self,
        path: &Path,
        state: &Path,
        old: Option<&Vault>,
        v: &Vault,
        password: &str,
    ) -> Result<(), &'static str> {
        let mut doc = self.database.clone();
        if old.is_none_or(|old|old.usage!=v.usage){save_usage(&mut doc,v)?;}
        let need_bin = !v.trash.is_empty() || old.is_some_and(|x| !x.trash.is_empty());
        let root = doc.root().id();
        let bin = if need_bin {
            match doc
                .meta
                .recyclebin_uuid
                .filter(|id| doc.group((*id).into()).is_some())
            {
                Some(id) => Some(id.to_string()),
                None => {
                    let mut g = doc.root_mut();
                    let mut bin = g.add_group();
                    bin.name = "Корзина".into();
                    let id = bin.id().uuid();
                    doc.meta.recyclebin_uuid = Some(id);
                    doc.meta.recyclebin_enabled = Some(true);
                    Some(id.to_string())
                }
            }
        } else {
            None
        };
        let expand = |v: &Vault| {
            let mut folders = v.folders.clone();
            let mut entries = v.entries.clone();
            let mut locations = HashMap::new();
            for t in &v.trash {
                let bin = bin.as_ref().ok_or(INVALID)?;
                let id = trash_root(t).ok_or(INVALID)?;
                for mut f in t.folders.clone() {
                    if f.id == id {
                        f.parent_id = bin.clone()
                    }
                    folders.push(f);
                }
                for mut e in t.entries.clone() {
                    if e.id == id {
                        e.values.folder_id = bin.clone()
                    }
                    entries.push(e);
                }
                let native_id =
                    exchange_id(if t.kind == "entry" { "entry" } else { "folder" }, id).to_string();
                let mut ancestors = t.ancestors.clone();
                for ancestor in &mut ancestors {
                    ancestor.id = exchange_id("folder", &ancestor.id).to_string();
                    if ancestor.parent_id != "root" {
                        ancestor.parent_id = exchange_id("folder", &ancestor.parent_id).to_string();
                    }
                }
                locations.insert(
                    native_id,
                    TrashLocation {
                        token: t.id.clone(),
                        ancestors,
                    },
                );
            }
            Ok::<_, &'static str>((folders, entries, locations))
        };
        let (folders, entries, locations) = expand(v)?;
        let (prior_folders, prior_entries, _) = old.map(expand).transpose()?.unwrap_or_default();
        if need_bin {
            doc.meta.custom_data.insert(
                TRASH_LOCATIONS.into(),
                CustomDataItem {
                    value: Some(CustomDataValue::String(
                        serde_json::to_string(&locations).map_err(|_| INVALID)?,
                    )),
                    last_modification_time: Some(Times::now()),
                },
            );
        }
        let mut pending: Vec<_> = folders.iter().filter(|f| f.id != "root").collect();
        // Parents may appear after their children in a migrated vault.
        while !pending.is_empty() {
            let was = pending.len();
            let mut later = Vec::new();
            for f in pending {
                let id = group_id(root, &f.id);
                let parent = group_id(root, &f.parent_id);
                if doc.group(parent).is_none() {
                    later.push(f);
                    continue;
                }
                if doc.group(id).is_none() {
                    doc.group_mut(parent)
                        .ok_or(INVALID)?
                        .add_group_with_id(id)
                        .map_err(|_| INVALID)?;
                }
                if doc.group(id).and_then(|g| g.parent().map(|p| p.id())) != Some(parent) {
                    doc.group_mut(id)
                        .ok_or(INVALID)?
                        .move_to(parent)
                        .map_err(|_| INVALID)?;
                }
                let mut g = doc.group_mut(id).ok_or(INVALID)?;
                if g.name != f.name {
                    g.name = f.name.clone();
                    g.times.last_modification = Some(Times::now());
                }
            }
            if later.len() == was {
                return Err(INVALID);
            }
            pending = later;
        }
        let prior: HashMap<_, _> = prior_entries.iter().map(|e| (&e.id, e)).collect();
        for e in &entries {
            let id = exchange_id("entry", &e.id).into();
            let parent = group_id(root, &e.values.folder_id);
            let Some(before) = prior.get(&e.id) else {
                new_entry(&mut doc, parent, e)?;
                continue;
            };
            if before.values == e.values && before.history == e.history {
                continue;
            }
            let mut item = doc.entry_mut(id).ok_or(INVALID)?;
            if before.values.folder_id != e.values.folder_id {
                item.move_to(parent).map_err(|_| INVALID)?;
            }
            // A sync can append several revisions while leaving the current fields untouched.
            let ordinary_edit = e.history == before.history
                || (e.history.len() == before.history.len() + 1
                    && e.history.starts_with(&before.history)
                    && before.values != e.values);
            if !ordinary_edit {
                let native = item.history.take().unwrap_or_default();
                let mut rebuilt = keepass::db::History::default();
                let mut previous = before.values.clone();
                let mut used = vec![false; before.history.len()];
                for revision in &e.history {
                    let matched = before
                        .history
                        .iter()
                        .enumerate()
                        .find(|(i, r)| !used[*i] && *r == revision)
                        .map(|(i, _)| i);
                    if let Some(i) = matched {
                        used[i] = true;
                        if let Some(snapshot) =
                            native.get_entries().get(before.history.len() - 1 - i)
                        {
                            rebuilt.add_entry(snapshot.clone());
                            continue;
                        }
                    }
                    let values = revision_values(revision, e)?;
                    set_values(&mut item, Some(&previous), &values)?;
                    item.times.last_modification = timestamp(&revision.changed_at);
                    item.set_protected(UPDATED, &revision.changed_at);
                    item.fields.remove(HISTORY);
                    drop(item.track_changes());
                    rebuilt.add_entry(item.history.take().ok_or(INVALID)?.get_entries()[0].clone());
                    previous = values;
                }
                set_values(&mut item, Some(&previous), &e.values)?;
                item.history = Some(rebuilt);
                item.times.last_modification = timestamp(&e.updated_at);
                item.set_protected(UPDATED, &e.updated_at);
                item.fields.remove(HISTORY);
                continue;
            }
            if before.values != e.values {
                let mut track = item.track_changes();
                let mut edit = track.as_mut();
                set_values(&mut edit, Some(&before.values), &e.values)?;
                edit.times.last_modification =
                    timestamp(&e.updated_at).or_else(|| Some(Times::now()));
                edit.set_protected(UPDATED, &e.updated_at);
            }
        }
        let kept_entries: HashSet<_> = entries.iter().map(|e| &e.id).collect();
        for e in prior_entries
            .iter()
            .filter(|e| !kept_entries.contains(&e.id))
        {
            if let Some(item) = doc.entry_mut(exchange_id("entry", &e.id).into()) {
                item.remove();
            }
        }
        let kept_groups: HashSet<_> = folders.iter().map(|f| &f.id).collect();
        for f in prior_folders
            .iter()
            .filter(|f| f.id != "root" && !kept_groups.contains(&f.id))
        {
            if let Some(g) = doc.group_mut(group_id(root, &f.id)) {
                g.remove();
            }
        }
        let key = if password.is_empty() { self.key.clone() } else { self.key.clone().with_password(password) };
        let mut bytes = Vec::new();
        doc.save(&mut bytes, key.clone())
            .map_err(|_| "Ошибка записи KeePass")?;
        if old.is_none() {
            let reopened = Database::parse(&bytes, key.clone())
                .map_err(|_| "Не удалось проверить новый KDBX")?;
            verify_migration(&reopened, &folders, &entries)?;
        }
        let _guard=crate::yandex::library::DOCUMENT_WRITE.lock().map_err(|_| INVALID)?;
        if old.is_some() {
            let disk = fs::read(path).map_err(|_| "Не удалось проверить исходный файл")?;
            if Sha256::digest(&disk)[..] != self.digest {
                return Err(
                    "Файл изменён другим приложением. Откройте его повторно перед сохранением.",
                );
            }
        }
        crate::storage::persist_vault(path, state, &bytes, old.is_some())
            .map_err(|_| "Ошибка сохранения файла KeePass")?;
        self.digest = Sha256::digest(&bytes).into();
        self.key = key;
        self.database = doc;
        Ok(())
    }
}
fn trash_root(t: &TrashItem) -> Option<&str> {
    if t.kind == "entry" {
        return t.entries.first().map(|e| e.id.as_str());
    }
    t.folders
        .iter()
        .find(|f| !t.folders.iter().any(|parent| parent.id == f.parent_id))
        .map(|f| f.id.as_str())
}

#[cfg(test)]
mod login_tests {
    use super::*;

    #[test]
    fn file_only_database_keeps_its_key_on_save() {
        let keyfile = b"synthetic external key";
        let key = DatabaseKey::new().with_keyfile(&mut keyfile.as_slice()).unwrap();
        let mut bytes = Vec::new();
        Database::new().save(&mut bytes, key.clone()).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("vault.kdbx");
        fs::write(&path, &bytes).unwrap();
        let (mut doc, vault) = Document::open(&bytes, "", Some(keyfile)).unwrap();
        doc.commit(&path, &path, Some(&vault), &vault, "").unwrap();
        let saved = fs::read(&path).unwrap();
        assert!(Database::parse(&saved, key).is_ok());
        assert!(Document::open(&saved, "", None).is_err());
    }
}
