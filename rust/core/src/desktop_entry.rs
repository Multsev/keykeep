//! Presentation of an entry for the Mac web view. Binary payloads stay in the core.
use crate::legacy::{Entry, Revision, Values};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

fn fields(values: &Values) -> Value {
    let files=values.attachments.iter().map(|(name,file)| {
        (name.clone(),json!({"digest":format!("{:x}",Sha256::digest(file.data.as_bytes())),"protected":file.protected}))
    }).collect::<serde_json::Map<_,_>>();
    let mut result = json!({"title":values.title,"username":values.username,"password":values.password,
        "website":values.website,"note":values.note,"folderId":values.folder_id,"customFields":values.custom_fields});
    if !files.is_empty() {
        result["attachments"] = Value::Object(files);
    }
    result
}

pub(crate) fn revision(rev: &Revision) -> Result<Value, &'static str> {
    let mut result = json!({"changedAt":rev.changed_at});
    if let Some(snapshot) = &rev.values {
        match serde_json::from_str(snapshot) {
            Ok(parsed) => result["values"] = Value::String(fields(&parsed).to_string()),
            Err(_) => result["unreadable"] = json!(true),
        }
    }
    if let Some(password) = &rev.password {
        result["password"] = json!(password);
    }
    Ok(result)
}

pub(crate) fn view(entry: &Entry) -> Result<Value, &'static str> {
    let mut result = fields(&entry.values);
    result["id"] = json!(entry.id);
    result["updatedAt"] = json!(entry.updated_at);
    result["history"] = Value::Array(
        entry
            .history
            .iter()
            .map(revision)
            .collect::<Result<_, _>>()?,
    );
    Ok(result)
}
