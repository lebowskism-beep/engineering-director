use anyhow::{bail, Result};
use keyring::Entry;
use uuid::Uuid;
use zeroize::Zeroize;

const SERVICE_NAME: &str = "EngineeringDirector.UnrealCompanion";

fn pending_entry(session_id: &str) -> Result<Entry> {
    Uuid::parse_str(session_id)?;
    Ok(Entry::new(SERVICE_NAME, &format!("pending:{session_id}"))?)
}

fn device_entry(device_id: &str) -> Result<Entry> {
    Uuid::parse_str(device_id)?;
    Ok(Entry::new(SERVICE_NAME, &format!("device:{device_id}"))?)
}

/// Store a newly generated device key before making the network claim.
pub fn store_pending_key(session_id: &str, key: &[u8; 32]) -> Result<()> {
    let entry = pending_entry(session_id)?;
    match entry.get_secret() {
        Ok(mut existing) => {
            existing.zeroize();
            bail!("A pending key already exists for this session. Use the recover command; do not overwrite it.");
        }
        Err(keyring::Error::NoEntry) => {}
        Err(error) => return Err(error.into()),
    }
    entry.set_secret(key)?;
    Ok(())
}

/// Promote the pending key to its server-assigned device identity.
pub fn promote_pending_key(session_id: &str, device_id: &str) -> Result<()> {
    let pending = pending_entry(session_id)?;
    let mut secret = pending.get_secret()?;
    if secret.len() != 32 {
        secret.zeroize();
        bail!("The pending device key in the OS credential store is malformed.");
    }
    let target = device_entry(device_id)?;
    target.set_secret(&secret)?;
    secret.zeroize();
    pending.delete_credential()?;
    Ok(())
}

/// Remove a pending key only when the server definitively rejected enrollment.
pub fn discard_pending_key(session_id: &str) -> Result<()> {
    let pending = pending_entry(session_id)?;
    match pending.delete_credential() {
        Ok(()) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(error.into()),
    }
}
