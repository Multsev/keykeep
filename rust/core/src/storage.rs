//! Device-bound integration settings and atomic file replacement.
#[derive(serde::Serialize, serde::Deserialize)]
pub(crate) struct DeviceSettings {
    pub(crate) disk: crate::yandex::Account,
    #[serde(default)]
    pub(crate) mcp_token: String,
}
use rand::{RngCore, rngs::OsRng};
use ring::{aead, pbkdf2};
use std::{io::Write, num::NonZeroU32, path::Path};
use zeroize::Zeroizing;

const MAGIC: &[u8; 4] = b"KK01";

fn derive(pin: &str, device: &[u8; 32], salt: &[u8]) -> Zeroizing<[u8; 32]> {
    let mut input = Zeroizing::new(device.to_vec());
    input.extend_from_slice(pin.as_bytes());
    let mut derived = Zeroizing::new([0; 32]);
    pbkdf2::derive(
        pbkdf2::PBKDF2_HMAC_SHA256,
        NonZeroU32::new(600_000).unwrap(),
        salt,
        &input,
        derived.as_mut(),
    );
    derived
}
fn key(raw: &[u8]) -> Result<aead::LessSafeKey, &'static str> {
    Ok(aead::LessSafeKey::new(
        aead::UnboundKey::new(&aead::AES_256_GCM, raw).map_err(|_| "Ошибка ключа")?,
    ))
}

pub(crate) fn seal_settings(
    settings: &DeviceSettings,
    device: &[u8; 32],
) -> Result<Vec<u8>, &'static str> {
    let mut salt = [0; 16];
    OsRng
        .try_fill_bytes(&mut salt)
        .map_err(|_| "Ошибка генератора")?;
    let mut nonce = [0; 12];
    OsRng
        .try_fill_bytes(&mut nonce)
        .map_err(|_| "Ошибка генератора")?;
    let mut bytes =
        Zeroizing::new(serde_json::to_vec(settings).map_err(|_| "Ошибка записи настроек")?);
    let mut header = MAGIC.to_vec();
    header.extend(salt);
    header.extend(nonce);
    key(derive("KeyKeep settings", device, &salt).as_ref())?
        .seal_in_place_append_tag(
            aead::Nonce::assume_unique_for_key(nonce),
            aead::Aad::from(&header),
            &mut *bytes,
        )
        .map_err(|_| "Ошибка шифрования")?;
    header.extend_from_slice(&bytes);
    Ok(header)
}

pub(crate) fn open_settings(
    bytes: &[u8],
    device: &[u8; 32],
) -> Result<DeviceSettings, &'static str> {
    const ERROR: &str = "Не удалось открыть хранилище";
    if bytes.len() < 48 || !bytes.starts_with(MAGIC) {
        return Err(ERROR);
    }
    let mut body = Zeroizing::new(bytes[32..].to_vec());
    let data = key(derive("KeyKeep settings", device, &bytes[4..20]).as_ref())?
        .open_in_place(
            aead::Nonce::try_assume_unique_for_key(&bytes[20..32]).map_err(|_| ERROR)?,
            aead::Aad::from(&bytes[..32]),
            &mut body,
        )
        .map_err(|_| ERROR)?;
    serde_json::from_slice(data).map_err(|_| ERROR)
}

/// Callers serialize writes and only publish their in-memory revision after success.
pub fn persist(path: &Path, ciphertext: &[u8]) -> std::io::Result<()> {
    persist_file(path, ciphertext, true, None)
}

pub fn persist_new(path: &Path, ciphertext: &[u8]) -> std::io::Result<()> {
    persist_file(path, ciphertext, false, None)
}

pub(crate) fn persist_vault(
    path: &Path,
    state: &Path,
    data: &[u8],
    replace: bool,
) -> std::io::Result<()> {
    persist_file(
        path,
        data,
        replace,
        state
            .parent()
            .and_then(Path::file_name)
            .and_then(|s| s.to_str()),
    )
}

fn persist_file(
    path: &Path,
    ciphertext: &[u8],
    replace: bool,
    _profile: Option<&str>,
) -> std::io::Result<()> {
    let dir = path.parent().ok_or(std::io::ErrorKind::InvalidInput)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    tmp.write_all(ciphertext)?;
    #[cfg(target_os = "macos")]
    if let Some(id) = _profile.filter(|s| *s == "KeyKeep" || uuid::Uuid::parse_str(s).is_ok()) {
        use std::os::fd::AsRawFd;
        let id = if id == "KeyKeep" { "local-v1" } else { id };
        // Optional public Keychain account locator. Some volumes omit extended attributes.
        unsafe {
            libc::fsetxattr(
                tmp.as_raw_fd(),
                c"com.max.keykeep.profile".as_ptr(),
                id.as_ptr().cast(),
                id.len(),
                0,
                0,
            )
        };
    }
    tmp.as_file().sync_all()?;
    if replace {
        tmp.persist(path)?;
    } else {
        tmp.persist_noclobber(path)?;
    }
    std::fs::File::open(dir)?.sync_all()
}

#[cfg(test)]
mod tests;
