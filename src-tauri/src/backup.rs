//! Encrypted backup of the whole Carryover database in one file.
//!
//! Format (v1):
//!   "CARRYOVER-BACKUP-1\n" | salt (16) | nonce (24) | XChaCha20-Poly1305 ciphertext
//! The key is Argon2id(password, salt). The plaintext is a consistent SQLite
//! snapshot (VACUUM INTO). Authentication means a wrong password or any change
//! to the file is detected instead of producing garbage.

use std::path::Path;

use argon2::Argon2;
use chacha20poly1305::XChaCha20Poly1305;
use chacha20poly1305::aead::{Aead, KeyInit};

use crate::error::{AppError, AppResult};

const MAGIC: &[u8] = b"CARRYOVER-BACKUP-1\n";
const SALT: usize = 16;
const NONCE: usize = 24;
pub const MIN_PASSWORD: usize = 8;

fn key(password: &str, salt: &[u8]) -> AppResult<[u8; 32]> {
    let mut key = [0u8; 32];
    Argon2::default()
        .hash_password_into(password.as_bytes(), salt, &mut key)
        .map_err(|e| AppError::Invalid(format!("could not derive key: {e}")))?;
    Ok(key)
}

fn random<const N: usize>() -> AppResult<[u8; N]> {
    let mut buf = [0u8; N];
    getrandom::fill(&mut buf)
        .map_err(|e| AppError::Invalid(format!("no secure randomness: {e}")))?;
    Ok(buf)
}

pub fn encrypt(plaintext: &[u8], password: &str) -> AppResult<Vec<u8>> {
    if password.chars().count() < MIN_PASSWORD {
        return Err(AppError::Invalid(format!(
            "use a password of at least {MIN_PASSWORD} characters"
        )));
    }
    let salt: [u8; SALT] = random()?;
    let nonce: [u8; NONCE] = random()?;
    let cipher = XChaCha20Poly1305::new_from_slice(&key(password, &salt)?)
        .map_err(|_| AppError::Invalid("bad key length".into()))?;
    let ct = cipher
        .encrypt(&nonce.into(), plaintext)
        .map_err(|_| AppError::Invalid("encryption failed".into()))?;
    let mut out = Vec::with_capacity(MAGIC.len() + SALT + NONCE + ct.len());
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&salt);
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&ct);
    Ok(out)
}

pub fn decrypt(file: &[u8], password: &str) -> AppResult<Vec<u8>> {
    let rest = file
        .strip_prefix(MAGIC)
        .ok_or_else(|| AppError::Invalid("this is not a Carryover backup file".into()))?;
    if rest.len() < SALT + NONCE + 16 {
        return Err(AppError::Invalid("the backup file is truncated".into()));
    }
    let (salt, rest) = rest.split_at(SALT);
    let (nonce, ct) = rest.split_at(NONCE);
    let nonce: [u8; NONCE] = nonce.try_into().expect("split at NONCE");
    let cipher = XChaCha20Poly1305::new_from_slice(&key(password, salt)?)
        .map_err(|_| AppError::Invalid("bad key length".into()))?;
    cipher
        .decrypt(&nonce.into(), ct)
        .map_err(|_| AppError::Invalid("wrong password, or the backup file was changed".into()))
}

/// Encrypted snapshot of the database at `db_path` (the live DB keeps working).
pub fn export(conn: &rusqlite::Connection, password: &str, out_path: &Path) -> AppResult<u64> {
    if let Some(dir) = out_path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = tempfile_path(out_path, "snapshot");
    let _ = std::fs::remove_file(&tmp);
    conn.execute("VACUUM INTO ?1", [tmp.display().to_string()])?;
    let plain = std::fs::read(&tmp);
    let _ = std::fs::remove_file(&tmp);
    let sealed = encrypt(&plain?, password)?;
    std::fs::write(out_path, &sealed)?;
    Ok(sealed.len() as u64)
}

/// Decrypt a backup into a SQLite file at `dest` and check it is a Carryover database.
pub fn restore_to(file: &[u8], password: &str, dest: &Path) -> AppResult<()> {
    let plain = decrypt(file, password)?;
    if !plain.starts_with(b"SQLite format 3\0") {
        return Err(AppError::Invalid(
            "the backup does not contain a database".into(),
        ));
    }
    std::fs::write(dest, &plain)?;
    let check = rusqlite::Connection::open(dest)?;
    let has_tables: i64 = check.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('conversations', 'messages')",
        [],
        |r| r.get(0),
    )?;
    drop(check);
    if has_tables != 2 {
        let _ = std::fs::remove_file(dest);
        return Err(AppError::Invalid(
            "the backup is not a Carryover database".into(),
        ));
    }
    Ok(())
}

fn tempfile_path(near: &Path, tag: &str) -> std::path::PathBuf {
    let dir = near
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(std::env::temp_dir);
    dir.join(format!(".carryover-{tag}-{}.tmp", std::process::id()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_and_detects_wrong_password_or_tampering() {
        let sealed = encrypt(b"secret memories", "correct horse").unwrap();
        assert!(sealed.starts_with(MAGIC));
        assert!(
            !sealed.windows(6).any(|w| w == b"secret"),
            "plaintext must not appear"
        );
        assert_eq!(
            decrypt(&sealed, "correct horse").unwrap(),
            b"secret memories"
        );
        assert!(
            decrypt(&sealed, "wrong horse!")
                .unwrap_err()
                .to_string()
                .contains("wrong password")
        );

        let mut tampered = sealed.clone();
        *tampered.last_mut().unwrap() ^= 1;
        assert!(decrypt(&tampered, "correct horse").is_err());
        assert!(
            decrypt(b"not a backup", "correct horse")
                .unwrap_err()
                .to_string()
                .contains("not a Carryover backup")
        );
    }

    #[test]
    fn each_backup_uses_fresh_salt_and_nonce() {
        let a = encrypt(b"x", "password1").unwrap();
        let b = encrypt(b"x", "password1").unwrap();
        assert_ne!(a, b);
    }

    #[test]
    fn rejects_short_passwords() {
        assert!(encrypt(b"x", "short").is_err());
    }

    #[test]
    fn exports_a_database_and_restores_it() {
        let dir = tempfile::tempdir().unwrap();
        let conn = rusqlite::Connection::open(dir.path().join("live.db")).unwrap();
        conn.execute_batch(
            "CREATE TABLE conversations (id INTEGER PRIMARY KEY, title TEXT);
             CREATE TABLE messages (id INTEGER PRIMARY KEY, content TEXT);
             INSERT INTO conversations (title) VALUES ('Fix login');",
        )
        .unwrap();
        let out = dir.path().join("backups/carryover.carryover");
        assert!(export(&conn, "long password", &out).unwrap() > 0);

        let restored = dir.path().join("restored.db");
        restore_to(&std::fs::read(&out).unwrap(), "long password", &restored).unwrap();
        let r = rusqlite::Connection::open(&restored).unwrap();
        let title: String = r
            .query_row("SELECT title FROM conversations", [], |x| x.get(0))
            .unwrap();
        assert_eq!(title, "Fix login");
        assert!(restore_to(&std::fs::read(&out).unwrap(), "nope nope nope", &restored).is_err());
    }

    #[test]
    fn refuses_a_backup_of_some_other_database() {
        let dir = tempfile::tempdir().unwrap();
        let conn = rusqlite::Connection::open(dir.path().join("other.db")).unwrap();
        conn.execute_batch("CREATE TABLE x (y);").unwrap();
        let out = dir.path().join("other.carryover");
        export(&conn, "long password", &out).unwrap();
        let err = restore_to(
            &std::fs::read(&out).unwrap(),
            "long password",
            &dir.path().join("r.db"),
        )
        .unwrap_err();
        assert!(err.to_string().contains("not a Carryover database"));
    }
}
