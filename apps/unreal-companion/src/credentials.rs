use crate::pairing::signing_key_from_bytes;
use anyhow::{bail, Context, Result};
use ed25519_dalek::SigningKey;
use keyring::Entry;
use uuid::Uuid;
use zeroize::Zeroize;

const SERVICE_NAME: &str = "EngineeringDirector.UnrealCompanion";

fn pending_entry(session_id: &str) -> Result<Entry> {
    Uuid::parse_str(session_id)?;
    Ok(Entry::new(SERVICE_NAME, &format!("pending:{session_id}"))?)
}

fn pending_tenant_entry(session_id: &str) -> Result<Entry> {
    Uuid::parse_str(session_id)?;
    Ok(Entry::new(
        SERVICE_NAME,
        &format!("pending-tenant:{session_id}"),
    )?)
}

fn device_entry(device_id: &str) -> Result<Entry> {
    Uuid::parse_str(device_id)?;
    Ok(Entry::new(SERVICE_NAME, &format!("device:{device_id}"))?)
}

fn device_tenant_entry(device_id: &str) -> Result<Entry> {
    Uuid::parse_str(device_id)?;
    Ok(Entry::new(
        SERVICE_NAME,
        &format!("device-tenant:{device_id}"),
    )?)
}

fn same_device_key(existing: &[u8], pending: &[u8]) -> bool {
    existing.len() == 32 && pending.len() == 32 && existing == pending
}

fn same_tenant_id(existing: &str, pending: &str) -> bool {
    Uuid::parse_str(existing).is_ok() && existing == pending
}

/// Store a newly generated device key and its tenant binding before making the network claim.
pub fn store_pending_key(session_id: &str, tenant_id: &str, key: &[u8; 32]) -> Result<()> {
    Uuid::parse_str(tenant_id)?;
    let entry = pending_entry(session_id)?;
    let tenant_entry = pending_tenant_entry(session_id)?;
    match entry.get_secret() {
        Ok(mut existing) => {
            existing.zeroize();
            bail!("A pending key already exists for this session. Use the recover command; do not overwrite it.");
        }
        Err(keyring::Error::NoEntry) => {}
        Err(error) => return Err(error.into()),
    }
    match tenant_entry.get_password() {
        Ok(_) => bail!("A pending tenant binding already exists for this session. Use the recover command; do not overwrite it."),
        Err(keyring::Error::NoEntry) => {}
        Err(error) => return Err(error.into()),
    }

    tenant_entry.set_password(tenant_id)?;
    if let Err(error) = entry.set_secret(key) {
        let _ = tenant_entry.delete_credential();
        return Err(error.into());
    }
    Ok(())
}

/// Promote the pending key and tenant binding to the server-assigned device identity.
pub fn promote_pending_key(session_id: &str, device_id: &str) -> Result<()> {
    let target = device_entry(device_id)?;
    let target_tenant = device_tenant_entry(device_id)?;
    let pending = pending_entry(session_id)?;
    let pending_tenant = pending_tenant_entry(session_id)?;
    let tenant_id = pending_tenant.get_password()?;
    Uuid::parse_str(&tenant_id).context("The pending tenant binding is malformed.")?;

    let mut secret = pending.get_secret()?;
    if secret.len() != 32 {
        secret.zeroize();
        bail!("The pending device key in the OS credential store is malformed.");
    }

    let target_key_exists = match target.get_secret() {
        Ok(mut existing) => {
            let same_key = same_device_key(existing.as_slice(), secret.as_slice());
            existing.zeroize();
            if !same_key {
                secret.zeroize();
                bail!("A different device key already exists for this device ID; refusing to overwrite it.");
            }
            true
        }
        Err(keyring::Error::NoEntry) => false,
        Err(error) => {
            secret.zeroize();
            return Err(error.into());
        }
    };

    match target_tenant.get_password() {
        Ok(existing) => {
            if !same_tenant_id(&existing, &tenant_id) {
                secret.zeroize();
                bail!("A different tenant is already bound to this device ID; refusing to overwrite it.");
            }
        }
        Err(keyring::Error::NoEntry) => {
            if let Err(error) = target_tenant.set_password(&tenant_id) {
                secret.zeroize();
                return Err(error.into());
            }
        }
        Err(error) => {
            secret.zeroize();
            return Err(error.into());
        }
    }

    if !target_key_exists {
        if let Err(error) = target.set_secret(&secret) {
            secret.zeroize();
            return Err(error.into());
        }
    }
    secret.zeroize();
    pending.delete_credential()?;
    let _ = pending_tenant.delete_credential();
    Ok(())
}

/// Load a paired device's private signing key from the operating system credential store.
pub fn load_device_signing_key(device_id: &str) -> Result<SigningKey> {
    let secret = device_entry(device_id)?.get_secret()?;
    signing_key_from_bytes(secret)
        .map_err(anyhow::Error::msg)
        .context("The paired device key in the OS credential store is invalid.")
}

/// Load the tenant associated with a paired device without exposing its private key.
pub fn load_device_tenant_id(device_id: &str) -> Result<String> {
    let tenant = device_tenant_entry(device_id)?.get_password()?;
    Uuid::parse_str(&tenant)?;
    Ok(tenant)
}

/// Require a locally requested tenant to match the tenant bound to the paired device.
pub fn validate_tenant_binding(requested_tenant_id: &str, paired_tenant_id: &str) -> Result<()> {
    let requested = Uuid::parse_str(requested_tenant_id)
        .context("The requested tenant ID is invalid.")?;
    let paired = Uuid::parse_str(paired_tenant_id)
        .context("The paired device tenant binding is invalid.")?;
    if requested != paired {
        bail!("The requested tenant does not match this paired device's tenant binding.");
    }
    Ok(())
}

/// Remove a pending key and tenant binding only when the server definitively rejected enrollment.
pub fn discard_pending_key(session_id: &str) -> Result<()> {
    let pending = pending_entry(session_id)?;
    let pending_tenant = pending_tenant_entry(session_id)?;
    match pending.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => {}
        Err(error) => return Err(error.into()),
    }
    match pending_tenant.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(error.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::{same_device_key, same_tenant_id, validate_tenant_binding};

    #[test]
    fn recovery_key_comparison_requires_exact_key_bytes() {
        let expected = [7u8; 32];
        assert!(same_device_key(&expected, &expected));
        assert!(!same_device_key(&expected, &[8u8; 32]));
        assert!(!same_device_key(&expected, &[7u8; 31]));
    }

    #[test]
    fn tenant_binding_comparison_requires_the_exact_uuid() {
        let expected = "10000000-0000-4000-8000-000000000001";
        assert!(same_tenant_id(expected, expected));
        assert!(!same_tenant_id(
            expected,
            "10000000-0000-4000-8000-000000000002"
        ));
        assert!(!same_tenant_id("not-a-uuid", expected));
    }

    #[test]
    fn requested_local_link_tenant_must_match_the_paired_device() {
        let paired = "10000000-0000-4000-8000-000000000001";
        assert!(validate_tenant_binding(paired, paired).is_ok());
        assert!(validate_tenant_binding(
            "10000000-0000-4000-8000-000000000002",
            paired
        )
        .is_err());
        assert!(validate_tenant_binding("invalid", paired).is_err());
    }
}
