//! Read the password from standard input. Only aggregate results leave this process.
use keepass::{Database, DatabaseKey, db::fields};
use std::{
    env, fs,
    io::{self, Read},
};
use zeroize::Zeroizing;

fn run() -> Result<(), &'static str> {
    let mut args = env::args_os().skip(1);
    let source = args.next().ok_or("Укажите копию базы")?;
    let mut password = Zeroizing::new(String::new());
    io::stdin()
        .read_to_string(&mut password)
        .map_err(|_| "Ошибка ввода")?;
    let keyfile = args
        .next()
        .map(fs::read)
        .transpose()
        .map_err(|_| "Ошибка чтения ключевого файла")?
        .map(Zeroizing::new);
    let key = || {
        let key = DatabaseKey::new().with_password(&password);
        match &keyfile {
            Some(bytes) => key
                .with_keyfile(&mut bytes.as_slice())
                .map_err(|_| "Ошибка ключевого файла"),
            None => Ok(key),
        }
    };
    let source = fs::read(source).map_err(|_| "Ошибка чтения копии")?;
    verify(&source, &key()?)
}

fn verify(source: &[u8], key: &DatabaseKey) -> Result<(), &'static str> {
    let mut expected =
        Database::parse(source, key.clone()).map_err(|_| "Не удалось открыть копию")?;
    let id = expected
        .iter_all_entries()
        .next()
        .ok_or("Копия без записей")?
        .id();
    let mut entry = expected.entry_mut(id).ok_or("Ошибка чтения записи")?;
    let protected = entry
        .fields
        .get(fields::NOTES)
        .is_some_and(|v| v.is_protected());
    entry.edit_tracking(|tracked| {
        let mut entry = tracked.as_mut();
        if protected {
            entry.set_protected(fields::NOTES, "KeyKeep round-trip verification");
        } else {
            entry.set_unprotected(fields::NOTES, "KeyKeep round-trip verification");
        }
    });
    let mut output =
        tempfile::NamedTempFile::new().map_err(|_| "Ошибка создания временного KDBX")?;
    expected
        .save(output.as_file_mut(), key.clone())
        .map_err(|_| "Ошибка записи KDBX")?;
    output
        .as_file()
        .sync_all()
        .map_err(|_| "Ошибка сохранения KDBX")?;
    let mut saved = output
        .reopen()
        .map_err(|_| "Ошибка чтения сохранённого KDBX")?;
    let actual =
        Database::open(&mut saved, key.clone()).map_err(|_| "Ошибка повторного открытия")?;
    if actual != expected {
        return Err("После записи изменились данные документа");
    }
    println!(
        "Совпали данные {} записей, {} вложений и {} исторических версий.",
        actual.iter_all_entries().count(),
        actual.iter_all_attachments().count(),
        actual
            .iter_all_entries()
            .filter_map(|e| e.history.as_ref().map(|h| h.get_entries().len()))
            .sum::<usize>()
    );
    Ok(())
}

fn main() {
    if let Err(message) = run() {
        eprintln!("{message}");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use keepass::db::Value;

    #[test]
    fn edits_one_note_preserving_history_custom_fields_and_binaries() {
        let key = DatabaseKey::new().with_password("synthetic");
        let mut db = Database::new();
        let mut root = db.root_mut();
        let mut group = root.add_group();
        let mut entry = group.add_entry();
        entry.set_protected("custom", "synthetic value");
        entry.set_protected(fields::NOTES, "original note");
        entry.add_attachment("sample", Value::protected(vec![0, 255, 12]));
        entry.edit_tracking(|tracked| {
            tracked
                .as_mut()
                .set_protected(fields::PASSWORD, "synthetic");
        });
        let mut bytes = Vec::new();
        db.save(&mut bytes, key.clone()).unwrap();
        verify(&bytes, &key).unwrap();
    }
}
