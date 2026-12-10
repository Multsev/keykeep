//! Synthetic KDBX 4 document for the Android system document picker test.
use keepass::{
    Database, DatabaseKey,
    db::{Value, fields},
};
use std::{error::Error, fs::File};

fn main() -> Result<(), Box<dyn Error>> {
    let dest = std::env::args_os().nth(1).ok_or("missing output path")?;
    let mut db = Database::new();
    let mut root = db.root_mut();
    let mut folder = root.add_group();
    folder.name = "Original".into();
    {
        let mut nested = folder.add_group();
        nested.name = "Nested".into();
        for n in 1..=25 {
            let mut row = nested.add_entry();
            row.set_unprotected(fields::TITLE, format!("Row {n:02}"));
            row.set_unprotected(fields::USERNAME, "scroll-test");
            row.set_protected(fields::PASSWORD, "sample");
        }
    }
    let mut entry = folder.add_entry();
    entry.set_unprotected(fields::TITLE, "ImportFixture");
    entry.set_unprotected(fields::USERNAME, "example");
    entry.set_protected(fields::PASSWORD, "synthetic");
    entry.set_protected("Extra", "fixture value");
    entry.add_attachment("sample.bin", Value::protected(vec![0, 255, 12]));
    entry.edit_tracking(|tracked| tracked.as_mut().set_unprotected(fields::NOTES, "test note"));
    db.save(
        &mut File::create_new(dest)?,
        DatabaseKey::new().with_password("fixture-password"),
    )?;
    Ok(())
}
