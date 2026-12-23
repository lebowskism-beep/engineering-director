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

fn same_device_key(existing: &[u8], pending: &[u8]) -> bool {
    existing.len() == 32 && pending.len() == 32 && existing == pending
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
    let target = device_entry(device_id)?;
    let pending = pending_entry(session_id)?;
    let mut secret = pending.get_secret()?;
    if secret.len() != 32 {
        secret.zeroize();
        bail!("The pending device key in the OS credential store is malformed.");
    }
    match target.get_secret() {
        Ok(mut existing) => {
            let same_key = same_device_key(existing.as_slice(), secret.as_slice());
            existing.zeroize();
            if !same_key {
                secret.zeroize();
                bail!("A different device key already exists for this device ID; refusing to overwrite it.");
            }
            // Idempotent recovery after the device key was written but deleting
            // the pending entry failed during a previous attempt.
            secret.zeroize();
            pending.delete_credential()?;
            return Ok(());
        }
        Err(keyring::Error::NoEntry) => {}
        Err(error) => {
            secret.zeroize();
            return Err(error.into());
        }
    }
    if let Err(error) = target.set_secret(&secret) {
        secret.zeroize();
        return Err(error.into());
    }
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

#[cfg(test)]
mod tests {
    use super::same_device_key;

    #[test]
    fn recovery_key_comparison_requires_exact_key_bytes() {
        let expected = [7u8; 32];
        assert!(same_device_key(&expected, &expected));
        assert!(!same_device_key(&expected, &[8u8; 32]));
        assert!(!same_device_key(&expected, &[7u8; 31]));
    }
}

