//! The device token lives in Windows Credential Manager — never in a file, a log, or the
//! web view. A trait so tests use memory instead of the real store.

use std::sync::Mutex;

pub trait TokenStore: Send + Sync {
    fn get(&self) -> Option<String>;
    fn set(&self, token: &str) -> Result<(), String>;
    fn delete(&self);
}

pub struct KeyringStore { service: String, user: String }

impl KeyringStore {
    pub fn new(service: &str, user: &str) -> Self { Self { service: service.into(), user: user.into() } }
    fn entry(&self) -> Option<keyring::Entry> { keyring::Entry::new(&self.service, &self.user).ok() }
}

impl TokenStore for KeyringStore {
    fn get(&self) -> Option<String> { self.entry()?.get_password().ok() }
    fn set(&self, token: &str) -> Result<(), String> {
        // The error never includes the token.
        self.entry().ok_or("credential store unavailable")?.set_password(token).map_err(|_| "could not save to Windows Credential Manager".to_string())
    }
    fn delete(&self) { if let Some(e) = self.entry() { let _ = e.delete_credential(); } }
}

#[derive(Default)]
pub struct MemoryStore(Mutex<Option<String>>);
impl TokenStore for MemoryStore {
    fn get(&self) -> Option<String> { self.0.lock().unwrap().clone() }
    fn set(&self, token: &str) -> Result<(), String> { *self.0.lock().unwrap() = Some(token.into()); Ok(()) }
    fn delete(&self) { *self.0.lock().unwrap() = None; }
}
