use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine as _,
};
use ed25519_dalek::{Signer, SigningKey};
use rand_core::OsRng;
use serde::Deserialize;
use std::time::{SystemTime, UNIX_EPOCH};
use url::Url;
use uuid::Uuid;
use zeroize::Zeroize;

const PAIRING_LABEL: &str = "engineering-director-unreal-pairing";
const PAIRING_SECRET_BYTES: usize = 32;
const MAX_PAIRING_TTL_MS: u64 = 5 * 60 * 1000;
const COMPLETE_PATH: &str = "/api/unreal/bridge/pairing/complete";
const REGISTER_PROJECT_PATH: &str = "/api/unreal/bridge/projects/register";
const DISCOVER_PROJECT_PATH: &str = "/api/unreal/bridge/projects/discover";
const COMMAND_POLL_PATH: &str = "/api/unreal/bridge/commands/poll";
const COMMAND_RESULT_PATH: &str = "/api/unreal/bridge/commands/result";

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PairingPayload {
    #[serde(rename = "sessionId")]
    pub session_id: String,
    #[serde(rename = "tenantId")]
    pub tenant_id: String,
    #[serde(rename = "pairingSecret")]
    pub pairing_secret: String,
    pub challenge: String,
    #[serde(rename = "deviceName")]
    pub device_name: Option<String>,
    #[serde(rename = "expiresAt")]
    pub expires_at: u64,
    #[serde(rename = "expiresInSeconds")]
    pub expires_in_seconds: Option<u32>,
}

impl Drop for PairingPayload {
    fn drop(&mut self) {
        self.pairing_secret.zeroize();
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PairingResponse {
    pub paired: bool,
    #[serde(rename = "deviceId")]
    pub device_id: String,
    #[serde(rename = "tenantId")]
    pub tenant_id: String,
}

impl PairingPayload {
    pub fn validate(&self, now_ms: u64) -> Result<(), String> {
        Uuid::parse_str(&self.session_id)
            .map_err(|_| "The pairing session ID is invalid.".to_owned())?;
        Uuid::parse_str(&self.tenant_id)
            .map_err(|_| "The pairing tenant ID is invalid.".to_owned())?;
        let mut secret = decode_canonical_32(&self.pairing_secret)
            .ok_or_else(|| "The pairing secret is invalid.".to_owned())?;
        secret.zeroize();
        decode_canonical_32(&self.challenge)
            .ok_or_else(|| "The pairing challenge is invalid.".to_owned())?;
        if self.expires_at <= now_ms
            || self.expires_at > now_ms.saturating_add(MAX_PAIRING_TTL_MS + 30_000)
        {
            return Err("The pairing payload is expired or has an invalid expiry.".to_owned());
        }
        Ok(())
    }
}

fn decode_canonical_32(value: &str) -> Option<[u8; PAIRING_SECRET_BYTES]> {
    let decoded = URL_SAFE_NO_PAD.decode(value).ok()?;
    if decoded.len() != PAIRING_SECRET_BYTES || URL_SAFE_NO_PAD.encode(&decoded) != value {
        return None;
    }
    let mut output = [0u8; PAIRING_SECRET_BYTES];
    output.copy_from_slice(&decoded);
    Some(output)
}

pub fn create_device_key() -> SigningKey {
    SigningKey::generate(&mut OsRng)
}

pub fn public_key_pem(signing_key: &SigningKey) -> String {
    // RFC 8410 SubjectPublicKeyInfo prefix for Ed25519.
    const SPKI_PREFIX: [u8; 12] = [
        0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
    ];
    let mut der = Vec::with_capacity(SPKI_PREFIX.len() + 32);
    der.extend_from_slice(&SPKI_PREFIX);
    der.extend_from_slice(signing_key.verifying_key().as_bytes());
    let encoded = STANDARD.encode(der);
    let wrapped = encoded
        .as_bytes()
        .chunks(64)
        .map(|line| std::str::from_utf8(line).expect("base64 is ASCII"))
        .collect::<Vec<_>>()
        .join("\n");
    format!("-----BEGIN PUBLIC KEY-----\n{wrapped}\n-----END PUBLIC KEY-----")
}

pub fn proof_signature(
    payload: &PairingPayload,
    signing_key: &SigningKey,
) -> Result<String, String> {
    let proof_payload = serde_json::to_vec(&(
        PAIRING_LABEL,
        1u8,
        payload.session_id.as_str(),
        payload.challenge.as_str(),
    ))
    .map_err(|_| "Could not encode the pairing proof.".to_owned())?;
    Ok(URL_SAFE_NO_PAD.encode(signing_key.sign(&proof_payload).to_bytes()))
}

pub fn validate_server_url(value: &str) -> Result<Url, String> {
    validate_server_url_for_path(value, COMPLETE_PATH)
}

pub fn validate_project_registration_url(value: &str) -> Result<Url, String> {
    validate_server_url_for_path(value, REGISTER_PROJECT_PATH)
}

pub fn validate_project_discovery_url(value: &str) -> Result<Url, String> {
    validate_server_url_for_path(value, DISCOVER_PROJECT_PATH)
}

pub fn validate_command_poll_url(value: &str) -> Result<Url, String> {
    validate_server_url_for_path(value, COMMAND_POLL_PATH)
}

pub fn validate_command_result_url(value: &str) -> Result<Url, String> {
    validate_server_url_for_path(value, COMMAND_RESULT_PATH)
}

fn validate_server_url_for_path(value: &str, endpoint_path: &str) -> Result<Url, String> {
    let mut url = Url::parse(value).map_err(|_| "The server URL is invalid.".to_owned())?;
    if !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(
            "The server URL must not contain credentials, a query, or a fragment.".to_owned(),
        );
    }
    let is_loopback_http = url.scheme() == "http" && url.host_str().is_some_and(is_loopback_host);
    if url.scheme() != "https" && !is_loopback_http {
        return Err(
            "The companion requires HTTPS; plain HTTP is allowed only for localhost development."
                .to_owned(),
        );
    }
    if url.path() != "/" && !url.path().is_empty() {
        return Err("The server URL must be an origin without a path.".to_owned());
    }
    url.set_path(endpoint_path);
    Ok(url)
}

fn is_loopback_host(host: &str) -> bool {
    host.eq_ignore_ascii_case("localhost")
        || host
            .parse::<std::net::IpAddr>()
            .is_ok_and(|address| address.is_loopback())
}

pub fn now_unix_ms() -> Result<u64, String> {
    let elapsed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "The system clock is before the Unix epoch.".to_owned())?;
    u64::try_from(elapsed.as_millis()).map_err(|_| "The system clock is out of range.".to_owned())
}

pub fn signing_key_bytes(signing_key: &SigningKey) -> [u8; 32] {
    signing_key.to_bytes()
}

pub fn signing_key_from_bytes(mut bytes: Vec<u8>) -> Result<SigningKey, String> {
    if bytes.len() != 32 {
        bytes.zeroize();
        return Err("The stored device key is malformed.".to_owned());
    }
    let mut seed = [0u8; 32];
    seed.copy_from_slice(&bytes);
    bytes.zeroize();
    Ok(SigningKey::from_bytes(&seed))
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::Verifier;

    fn payload() -> PairingPayload {
        PairingPayload {
            session_id: "20000000-0000-4000-8000-000000000002".to_owned(),
            tenant_id: "10000000-0000-4000-8000-000000000001".to_owned(),
            pairing_secret: URL_SAFE_NO_PAD.encode([7u8; 32]),
            challenge: URL_SAFE_NO_PAD.encode([9u8; 32]),
            device_name: Some("Desktop companion".to_owned()),
            expires_at: 1_800_000_300_000,
            expires_in_seconds: Some(300),
        }
    }

    #[test]
    fn validates_canonical_pairing_material_and_expiry() {
        assert!(payload().validate(1_800_000_000_000).is_ok());
        let mut expired = payload();
        expired.expires_at = 1;
        assert!(expired.validate(1_800_000_000_000).is_err());
        let mut malformed = payload();
        malformed.challenge = "not-a-challenge".to_owned();
        assert!(malformed.validate(1_800_000_000_000).is_err());
    }

    #[test]
    fn creates_ed25519_pem_and_domain_separated_proof() {
        let material = payload();
        let key = create_device_key();
        let pem = public_key_pem(&key);
        assert!(pem.starts_with("-----BEGIN PUBLIC KEY-----\n"));
        assert!(pem.ends_with("\n-----END PUBLIC KEY-----"));
        let signature = proof_signature(&material, &key).expect("proof");
        let decoded = URL_SAFE_NO_PAD
            .decode(signature)
            .expect("base64url signature");
        let signature = ed25519_dalek::Signature::from_slice(&decoded).expect("signature bytes");
        let proof_payload = serde_json::to_vec(&(
            PAIRING_LABEL,
            1u8,
            material.session_id.as_str(),
            material.challenge.as_str(),
        ))
        .expect("payload");
        key.verifying_key()
            .verify(&proof_payload, &signature)
            .expect("valid signature");
    }

    #[test]
    fn accepts_https_and_loopback_http_but_rejects_plain_remote_http() {
        assert_eq!(
            validate_server_url("https://engineering.example.test")
                .expect("https")
                .path(),
            COMPLETE_PATH,
        );
        assert!(validate_server_url("http://localhost:3000").is_ok());
        assert!(validate_server_url("http://127.0.0.1:3000").is_ok());
        assert!(validate_server_url("http://engineering.example.test").is_err());
        assert!(validate_server_url("https://user:pass@example.test").is_err());
        assert!(validate_server_url("https://example.test/path").is_err());
    }

    #[test]
    fn validates_the_project_registration_endpoint_without_accepting_paths() {
        assert_eq!(
            validate_project_registration_url("https://engineering.example.test")
                .expect("registration URL")
                .path(),
            REGISTER_PROJECT_PATH,
        );
        assert!(validate_project_registration_url("https://example.test/other").is_err());
        assert!(validate_project_registration_url("http://example.test").is_err());
    }

    #[test]
    fn validates_the_project_discovery_endpoint_without_accepting_paths() {
        assert_eq!(
            validate_project_discovery_url("https://engineering.example.test")
                .expect("discovery URL")
                .path(),
            DISCOVER_PROJECT_PATH,
        );
        assert!(validate_project_discovery_url("https://example.test/other").is_err());
        assert!(validate_project_discovery_url("http://example.test").is_err());
    }

    #[test]
    fn validates_command_poll_and_result_endpoints_without_accepting_paths() {
        assert_eq!(
            validate_command_poll_url("https://engineering.example.test")
                .expect("poll URL")
                .path(),
            COMMAND_POLL_PATH,
        );
        assert_eq!(
            validate_command_result_url("https://engineering.example.test")
                .expect("result URL")
                .path(),
            COMMAND_RESULT_PATH,
        );
        assert!(validate_command_poll_url("https://example.test/other").is_err());
        assert!(validate_command_result_url("http://example.test").is_err());
    }

    #[test]
    fn stored_key_round_trips_and_rejects_bad_lengths() {
        let key = create_device_key();
        let restored = signing_key_from_bytes(signing_key_bytes(&key).to_vec()).expect("restore");
        assert_eq!(key.verifying_key(), restored.verifying_key());
        assert!(signing_key_from_bytes(vec![1, 2, 3]).is_err());
    }
}
