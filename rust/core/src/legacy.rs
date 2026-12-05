use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

fn root() -> String {
    "root".into()
}

#[derive(Deserialize, Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    pub id: String,
    pub name: String,
    #[serde(default = "root")]
    pub parent_id: String,
}

#[derive(Deserialize, Serialize, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub enum FieldType {
    #[default]
    Text,
    Protected,
    OneTimePassword,
    Phone,
    Website,
    Email,
}

#[derive(Deserialize, Serialize, Clone, PartialEq)]
pub struct Field {
    pub name: String,
    pub value: String,
    #[serde(default, rename = "type")]
    pub kind: FieldType,
}

impl Field {
    pub fn validate_syntax(&self) -> Result<(), &'static str> {
        let text = self.value.as_str();
        match self.kind {
            FieldType::Phone => {
                let mut digits = 0;
                let mut group = None;
                for (index, c) in text.chars().enumerate() {
                    match c {
                        '0'..='9' => digits += 1,
                        '+' if index == 0 => (),
                        '(' if group.is_none() => group = Some(digits),
                        ')' if group.is_some_and(|start| start < digits) => group = None,
                        ' ' | '-' => (),
                        _ => return Err("Проверьте номер телефона"),
                    }
                }
                if group.is_some() || !(3..=15).contains(&digits) {
                    return Err("Проверьте номер телефона");
                }
            }
            FieldType::Website => {
                let valid = text.split_once("://").is_some_and(|(scheme, rest)| {
                    (scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https"))
                        && !rest.is_empty()
                        && !rest.starts_with('/')
                }) && !text
                    .chars()
                    .any(|c| c.is_whitespace() || c.is_control() || c == '\\')
                    && url::Url::parse(text).is_ok_and(|url| url.has_host());
                if !valid {
                    return Err("Укажите адрес сайта с http:// или https://");
                }
            }
            FieldType::Email => {
                let valid = text.split_once('@').is_some_and(|(local, domain)| {
                    local.len() <= 64
                        && text.len() <= 254
                        && local.split('.').all(|part| {
                            !part.is_empty()
                                && part.bytes().all(|c| {
                                    c.is_ascii_alphanumeric() || b"!#$%&'*+-/=?^_`{|}~".contains(&c)
                                })
                        })
                        && domain.split('.').all(|part| {
                            !part.is_empty()
                                && part.len() <= 63
                                && !part.starts_with('-')
                                && !part.ends_with('-')
                                && part.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
                        })
                });
                if !valid {
                    return Err("Проверьте email, например name@example.com");
                }
            }
            _ => (),
        }
        Ok(())
    }
}

#[derive(Deserialize, Serialize, Clone, PartialEq)]
pub struct Attachment {
    pub data: String,
    pub protected: bool,
}

#[derive(Deserialize, Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Values {
    pub title: String,
    pub username: String,
    pub password: String,
    #[serde(default)]
    pub website: String,
    #[serde(default)]
    pub note: String,
    #[serde(default = "root")]
    pub folder_id: String,
    #[serde(default)]
    pub custom_fields: Vec<Field>,
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub attachments: std::collections::BTreeMap<String, Attachment>,
}

#[derive(Deserialize, Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Revision {
    pub changed_at: String,
    // Preserve both Dart history encodings verbatim for lossless export.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub values: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
}

#[derive(Deserialize, Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub id: String,
    #[serde(flatten)]
    pub values: Values,
    pub updated_at: String,
    #[serde(default)]
    pub history: Vec<Revision>,
}

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FillUsage {
    pub entry_id: String,
    pub title: String,
    pub kind: String,
    pub resource: String,
    pub application: String,
    pub field: String,
    pub time: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Vault {
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub(crate) usage: std::collections::BTreeMap<String,FillUsage>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) trash: Vec<crate::trash::TrashItem>,
    #[serde(default)]
    pub(crate) disk: crate::yandex::Account,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub(crate) mcp_token: String,
    pub folders: Vec<Folder>,
    pub entries: Vec<Entry>,
}

impl Vault {
    pub fn subtree(&self, id: &str) -> Result<HashSet<String>, &'static str> {
        if id == "root" || !self.folders.iter().any(|f| f.id == id) {
            return Err("Выберите пользовательскую папку");
        }
        let mut ids = HashSet::new();
        let mut pending = vec![id.to_owned()];
        while let Some(parent) = pending.pop() {
            if ids.insert(parent.clone()) {
                pending.extend(
                    self.folders
                        .iter()
                        .filter(|f| f.parent_id == parent)
                        .map(|f| f.id.clone()),
                );
            }
        }
        Ok(ids)
    }

    /// Parse both decrypted preference values together. Errors never include user data.
    pub fn from_android(
        folders: Option<&str>,
        entries: Option<&str>,
    ) -> Result<Self, &'static str> {
        let folders: Vec<Folder> = match folders {
            Some(raw) => serde_json::from_str(raw).map_err(|_| "Не удалось прочитать папки")?,
            None => vec![Folder {
                id: root(),
                name: "Все записи".into(),
                parent_id: root(),
            }],
        };
        let entries: Vec<Entry> = serde_json::from_str(entries.unwrap_or("[]"))
            .map_err(|_| "Не удалось прочитать записи")?;
        let vault = Self {
            usage: Default::default(),
            mcp_token: String::new(),
            trash: Vec::new(),
            folders,
            entries,
            disk: Default::default(),
        };
        vault.validate()?;
        Ok(vault)
    }
    pub(crate) fn validate(&self) -> Result<(), &'static str> {
        let parents: HashMap<_, _> = self
            .folders
            .iter()
            .map(|f| (f.id.as_str(), f.parent_id.as_str()))
            .collect();
        if parents.len() != self.folders.len() || parents.get("root") != Some(&"root") {
            return Err("Повреждён список папок");
        }
        for folder in &self.folders {
            let mut path = HashSet::new();
            let mut current = folder.id.as_str();
            while current != "root" {
                if !path.insert(current) {
                    return Err("Цикл в дереве папок");
                }
                current = parents
                    .get(current)
                    .ok_or("Отсутствует родительская папка")?;
            }
        }
        let mut ids = HashSet::new();
        for entry in &self.entries {
            if !ids.insert(&entry.id) || !parents.contains_key(entry.values.folder_id.as_str()) {
                return Err("Повреждена привязка записи");
            }
        }
        Ok(())
    }
}
