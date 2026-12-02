use crate::{
    legacy::{Folder, Vault},
    session::Session,
};
use serde::Deserialize;
use serde_json::Value;
use uuid::Uuid;

#[derive(Deserialize, Clone)]
struct Item {
    kind: String,
    id: String,
    from: String,
}

pub(crate) struct Undo {
    pub token: String,
    moved: Vec<(Item, String)>,
    deleted: Vec<String>,
    created: Option<Folder>,
}

fn relocate(v: &mut Vault, item: &Item, to: &str, time: &str) -> Result<(), &'static str> {
    if !v.folders.iter().any(|f| f.id == to) {
        return Err("Папка назначения отсутствует");
    }
    match item.kind.as_str() {
        "folder" => {
            if v.subtree(&item.id)?.contains(to) {
                return Err("Нельзя переместить папку внутрь себя");
            }
            let f = v
                .folders
                .iter_mut()
                .find(|f| f.id == item.id && f.parent_id == item.from)
                .ok_or("Папка изменилась")?;
            f.parent_id = to.into();
        }
        "entry" => {
            let e = v
                .entries
                .iter_mut()
                .find(|e| e.id == item.id && e.values.folder_id == item.from)
                .ok_or("Запись изменилась")?;
            let mut values = e.values.clone();
            values.folder_id = to.into();
            Session::replace_values(e, values, time.into())?;
        }
        _ => return Err("Неизвестный тип объекта"),
    }
    Ok(())
}

pub(crate) fn move_one(v: &mut Vault, request: &Value) -> Result<(), &'static str> {
    let item: Item = serde_json::from_value(request.clone()).map_err(|_| "Некорректный запрос")?;
    let to = request["to"].as_str().ok_or("Укажите папку назначения")?;
    let time = if item.kind == "entry" {
        request["time"].as_str().ok_or("Некорректный запрос")?
    } else {
        ""
    };
    relocate(v, &item, to, time)
}

pub(crate) fn apply(v: &mut Vault, r: &Value, time: &str) -> Result<Undo, &'static str> {
    let items: Vec<Item> =
        serde_json::from_value(r["items"].clone()).map_err(|_| "Выберите объекты")?;
    if items.is_empty() {
        return Err("Выберите объекты");
    }
    let mut undo = Undo {
        token: Uuid::new_v4().to_string(),
        moved: vec![],
        deleted: vec![],
        created: None,
    };
    let action = r["action"].as_str().ok_or("Укажите действие")?;
    let mut to = r["to"].as_str().unwrap_or("").to_owned();
    if action == "group" || action == "archive" {
        let archive = action == "archive";
        if !archive && (items.len() < 2 || items.iter().any(|i| i.kind != "entry")) {
            return Err("Выберите записи для новой папки");
        }
        let name = if archive {
            "Архив"
        } else {
            r["name"].as_str().unwrap_or("").trim()
        };
        let parent = if archive { "root" } else { to.as_str() };
        if name.is_empty() || !v.folders.iter().any(|f| f.id == parent) {
            return Err("Проверьте название и папку");
        }
        let found = v
            .folders
            .iter()
            .find(|f| f.name == name && f.parent_id == parent);
        if let Some(folder) = found {
            if !archive {
                return Err("Папка с таким именем уже существует");
            }
            to = folder.id.clone();
        } else {
            let f = Folder {
                id: Uuid::new_v4().to_string(),
                name: name.into(),
                parent_id: parent.into(),
            };
            to = f.id.clone();
            undo.created = Some(f.clone());
            v.folders.push(f);
        }
    }
    for item in items {
        match action {
            "move" | "archive" | "group" => {
                if item.from == to {
                    continue;
                }
                relocate(v, &item, &to, time)?;
                undo.moved.push((item, to.clone()));
            }
            "trash" => {
                let present = match item.kind.as_str() {
                    "folder" => v
                        .folders
                        .iter()
                        .any(|f| f.id == item.id && f.parent_id == item.from),
                    "entry" => v
                        .entries
                        .iter()
                        .any(|e| e.id == item.id && e.values.folder_id == item.from),
                    _ => false,
                };
                if !present {
                    return Err("Объект изменился");
                }
                undo.deleted
                    .push(v.trash_item(&item.id, item.kind == "folder")?);
            }
            _ => return Err("Неизвестное действие"),
        }
    }
    if undo.moved.is_empty() && undo.deleted.is_empty() {
        return Err("Объекты уже в этой папке");
    }
    Ok(undo)
}

impl Undo {
    pub fn restore(&self, v: &mut Vault, time: &str) -> Result<(), &'static str> {
        for token in self.deleted.iter().rev() {
            v.restore_item(token)?;
        }
        for (item, to) in self.moved.iter().rev() {
            let now = Item {
                from: to.clone(),
                ..item.clone()
            };
            relocate(v, &now, &item.from, time)?;
        }
        if let Some(created) = &self.created {
            if !v.entries.iter().any(|e| e.values.folder_id == created.id)
                && !v.folders.iter().any(|f| f.parent_id == created.id)
            {
                v.folders.retain(|f| f != created);
            }
        }
        Ok(())
    }
}
