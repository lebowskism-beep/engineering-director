use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use ed25519_dalek::{Signer, SigningKey};
use rand_core::{OsRng, RngCore};
use serde::Serialize;
use uuid::Uuid;

const PROTOCOL_VERSION: u8 = 2;
const REQUEST_TTL_MS: u64 = 60_000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectDiscoveryReport {
    pub display_name: String,
    pub file_version: Option<u64>,
    pub engine_association: Option<String>,
    pub module_names: Vec<String>,
    pub plugin_names: Vec<String>,
    pub local_project_linked: bool,
    pub descriptor_validated: bool,
    pub metadata_only: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(
    tag = "status",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
pub enum CommandResultOutcome {
    Completed { report: ProjectDiscoveryReport },
    Failed { failure_code: String },
}

#[derive(Debug, Clone, Serialize)]
#[serde(
    tag = "command",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum BridgeRequest {
    Capabilities {
        protocol_version: u8,
        request_id: String,
        device_id: String,
        issued_at: u64,
        expires_at: u64,
        nonce: String,
    },
    PollCommands {
        protocol_version: u8,
        request_id: String,
        device_id: String,
        tenant_id: String,
        issued_at: u64,
        expires_at: u64,
        nonce: String,
    },
    RegisterProject {
        protocol_version: u8,
        request_id: String,
        device_id: String,
        tenant_id: String,
        issued_at: u64,
        expires_at: u64,
        nonce: String,
        display_name: String,
    },
    DiscoverRegisteredProject {
        protocol_version: u8,
        request_id: String,
        device_id: String,
        project_id: String,
        grant_id: String,
        issued_at: u64,
        expires_at: u64,
        nonce: String,
    },
    ReportCommandResult {
        protocol_version: u8,
        request_id: String,
        device_id: String,
        command_id: String,
        project_id: String,
        grant_id: String,
        issued_at: u64,
        expires_at: u64,
        nonce: String,
        outcome: CommandResultOutcome,
    },
}

#[derive(Debug, Clone, Serialize)]
pub struct SignedBridgeRequest {
    pub request: BridgeRequest,
    pub signature: String,
}

fn fresh_nonce() -> String {
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

fn common_fields(device_id: &str, now_ms: u64) -> Result<(String, String, u64), String> {
    Uuid::parse_str(device_id).map_err(|_| "The paired device ID is invalid.".to_owned())?;
    let expires_at = now_ms
        .checked_add(REQUEST_TTL_MS)
        .ok_or_else(|| "The request expiry is out of range.".to_owned())?;
    Ok((Uuid::new_v4().to_string(), fresh_nonce(), expires_at))
}

pub fn capabilities_request(device_id: &str, now_ms: u64) -> Result<BridgeRequest, String> {
    let (request_id, nonce, expires_at) = common_fields(device_id, now_ms)?;
    Ok(BridgeRequest::Capabilities {
        protocol_version: PROTOCOL_VERSION,
        request_id,
        device_id: device_id.to_owned(),
        issued_at: now_ms,
        expires_at,
        nonce,
    })
}

pub fn poll_commands_request(
    device_id: &str,
    tenant_id: &str,
    now_ms: u64,
) -> Result<BridgeRequest, String> {
    Uuid::parse_str(tenant_id).map_err(|_| "The tenant ID is invalid.".to_owned())?;
    let (request_id, nonce, expires_at) = common_fields(device_id, now_ms)?;
    Ok(BridgeRequest::PollCommands {
        protocol_version: PROTOCOL_VERSION,
        request_id,
        device_id: device_id.to_owned(),
        tenant_id: tenant_id.to_owned(),
        issued_at: now_ms,
        expires_at,
        nonce,
    })
}

pub fn register_project_request(
    device_id: &str,
    tenant_id: &str,
    display_name: &str,
    now_ms: u64,
) -> Result<BridgeRequest, String> {
    Uuid::parse_str(tenant_id).map_err(|_| "The tenant ID is invalid.".to_owned())?;
    if display_name.trim() != display_name
        || display_name.is_empty()
        || display_name.len() > 160
        || display_name.chars().any(char::is_control)
    {
        return Err("The project display name is invalid.".to_owned());
    }
    let (request_id, nonce, expires_at) = common_fields(device_id, now_ms)?;
    Ok(BridgeRequest::RegisterProject {
        protocol_version: PROTOCOL_VERSION,
        request_id,
        device_id: device_id.to_owned(),
        tenant_id: tenant_id.to_owned(),
        issued_at: now_ms,
        expires_at,
        nonce,
        display_name: display_name.to_owned(),
    })
}

pub fn discover_project_request(
    device_id: &str,
    project_id: &str,
    grant_id: &str,
    now_ms: u64,
) -> Result<BridgeRequest, String> {
    Uuid::parse_str(project_id).map_err(|_| "The registered project ID is invalid.".to_owned())?;
    Uuid::parse_str(grant_id).map_err(|_| "The project grant ID is invalid.".to_owned())?;
    let (request_id, nonce, expires_at) = common_fields(device_id, now_ms)?;
    Ok(BridgeRequest::DiscoverRegisteredProject {
        protocol_version: PROTOCOL_VERSION,
        request_id,
        device_id: device_id.to_owned(),
        project_id: project_id.to_owned(),
        grant_id: grant_id.to_owned(),
        issued_at: now_ms,
        expires_at,
        nonce,
    })
}

pub fn report_command_result_request(
    device_id: &str,
    command_id: &str,
    project_id: &str,
    grant_id: &str,
    outcome: CommandResultOutcome,
    now_ms: u64,
) -> Result<BridgeRequest, String> {
    Uuid::parse_str(command_id).map_err(|_| "The command ID is invalid.".to_owned())?;
    Uuid::parse_str(project_id).map_err(|_| "The registered project ID is invalid.".to_owned())?;
    Uuid::parse_str(grant_id).map_err(|_| "The project grant ID is invalid.".to_owned())?;
    match &outcome {
        CommandResultOutcome::Completed { report } => {
            if report.display_name.trim() != report.display_name
                || report.display_name.is_empty()
                || report.display_name.len() > 160
                || report.display_name.chars().any(char::is_control)
                || report.file_version.is_some_and(|version| version == 0)
                || report.engine_association.as_ref().is_some_and(|value| {
                    value.trim() != value
                        || value.len() > 128
                        || value.chars().any(char::is_control)
                })
                || report.module_names.len() > 64
                || report.plugin_names.len() > 64
                || report
                    .module_names
                    .iter()
                    .chain(report.plugin_names.iter())
                    .any(|name| {
                        name.is_empty()
                            || name.len() > 80
                            || !name.bytes().all(|byte| {
                                byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.')
                            })
                    })
                || !report.local_project_linked
                || !report.descriptor_validated
                || !report.metadata_only
            {
                return Err("The completed project discovery report is invalid.".to_owned());
            }
        }
        CommandResultOutcome::Failed { failure_code } => {
            if failure_code.is_empty()
                || failure_code.len() > 64
                || !failure_code.as_bytes()[0].is_ascii_lowercase()
                || !failure_code
                    .bytes()
                    .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_')
            {
                return Err("The command failure code is invalid.".to_owned());
            }
        }
    }
    let (request_id, nonce, expires_at) = common_fields(device_id, now_ms)?;
    Ok(BridgeRequest::ReportCommandResult {
        protocol_version: PROTOCOL_VERSION,
        request_id,
        device_id: device_id.to_owned(),
        command_id: command_id.to_owned(),
        project_id: project_id.to_owned(),
        grant_id: grant_id.to_owned(),
        issued_at: now_ms,
        expires_at,
        nonce,
        outcome,
    })
}

fn canonical_payload(request: &BridgeRequest) -> Result<Vec<u8>, String> {
    match request {
        BridgeRequest::Capabilities {
            protocol_version,
            request_id,
            device_id,
            issued_at,
            expires_at,
            nonce,
        } => serde_json::to_vec(&(
            protocol_version,
            request_id,
            device_id,
            issued_at,
            expires_at,
            nonce,
            "capabilities",
        )),
        BridgeRequest::PollCommands {
            protocol_version,
            request_id,
            device_id,
            tenant_id,
            issued_at,
            expires_at,
            nonce,
        } => serde_json::to_vec(&(
            protocol_version,
            request_id,
            device_id,
            tenant_id,
            issued_at,
            expires_at,
            nonce,
            "poll-commands",
        )),
        BridgeRequest::RegisterProject {
            protocol_version,
            request_id,
            device_id,
            tenant_id,
            issued_at,
            expires_at,
            nonce,
            display_name,
        } => serde_json::to_vec(&(
            protocol_version,
            request_id,
            device_id,
            tenant_id,
            issued_at,
            expires_at,
            nonce,
            "register-project",
            display_name,
        )),
        BridgeRequest::DiscoverRegisteredProject {
            protocol_version,
            request_id,
            device_id,
            project_id,
            grant_id,
            issued_at,
            expires_at,
            nonce,
        } => serde_json::to_vec(&(
            protocol_version,
            request_id,
            device_id,
            project_id,
            grant_id,
            issued_at,
            expires_at,
            nonce,
            "discover-registered-project",
        )),
        BridgeRequest::ReportCommandResult {
            protocol_version,
            request_id,
            device_id,
            command_id,
            project_id,
            grant_id,
            issued_at,
            expires_at,
            nonce,
            outcome,
        } => serde_json::to_vec(&(
            protocol_version,
            request_id,
            device_id,
            command_id,
            project_id,
            grant_id,
            issued_at,
            expires_at,
            nonce,
            "report-command-result",
            outcome,
        )),
    }
    .map_err(|_| "Could not encode the signed bridge request.".to_owned())
}

/// Sign a protocol-v2 request using the paired device's Ed25519 identity.
/// The canonical tuple order matches src/unreal/bridge-auth.ts exactly.
pub fn sign_request(
    request: BridgeRequest,
    signing_key: &SigningKey,
) -> Result<SignedBridgeRequest, String> {
    let payload = canonical_payload(&request)?;
    let signature = URL_SAFE_NO_PAD.encode(signing_key.sign(&payload).to_bytes());
    Ok(SignedBridgeRequest { request, signature })
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signature, Verifier};

    const DEVICE_ID: &str = "20000000-0000-4000-8000-000000000002";
    const TENANT_ID: &str = "10000000-0000-4000-8000-000000000001";
    const PROJECT_ID: &str = "30000000-0000-4000-8000-000000000003";
    const GRANT_ID: &str = "40000000-0000-4000-8000-000000000004";
    const NOW: u64 = 1_800_000_000_000;

    #[test]
    fn signs_capabilities_request_with_protocol_v2_canonical_tuple() {
        let key = SigningKey::from_bytes(&[7u8; 32]);
        let request = capabilities_request(DEVICE_ID, NOW).expect("request");
        let signed = sign_request(request, &key).expect("signature");
        let bytes = URL_SAFE_NO_PAD
            .decode(&signed.signature)
            .expect("base64url");
        let signature = Signature::from_slice(&bytes).expect("signature bytes");
        key.verifying_key()
            .verify(
                &canonical_payload(&signed.request).expect("payload"),
                &signature,
            )
            .expect("valid signature");
        let json = serde_json::to_value(&signed).expect("json");
        assert_eq!(json["request"]["protocolVersion"], PROTOCOL_VERSION);
        assert_eq!(json["request"]["command"], "capabilities");
        assert_eq!(json["request"]["deviceId"], DEVICE_ID);
        assert!(json["request"].get("nonce").is_some());
    }

    #[test]
    fn poll_commands_request_is_tenant_bound_and_matches_typescript_signing_tuple() {
        let request = poll_commands_request(DEVICE_ID, TENANT_ID, NOW).expect("poll request");
        let json = serde_json::to_value(&request).expect("json");
        assert_eq!(json["command"], "poll-commands");
        assert_eq!(json["tenantId"], TENANT_ID);
        assert!(json.get("projectPath").is_none());

        let vector = BridgeRequest::PollCommands {
            protocol_version: 2,
            request_id: "20000000-0000-4000-8000-000000000002".to_owned(),
            device_id: "30000000-0000-4000-8000-000000000003".to_owned(),
            tenant_id: TENANT_ID.to_owned(),
            issued_at: NOW,
            expires_at: NOW + 60_000,
            nonce: "abcdefghijklmnopqrstuvwxyz0123456789_-".to_owned(),
        };
        let expected = br#"[2,"20000000-0000-4000-8000-000000000002","30000000-0000-4000-8000-000000000003","10000000-0000-4000-8000-000000000001",1800000000000,1800000060000,"abcdefghijklmnopqrstuvwxyz0123456789_-","poll-commands"]"#;
        assert_eq!(
            canonical_payload(&vector).expect("canonical payload"),
            expected
        );
        assert!(poll_commands_request(DEVICE_ID, "bad", NOW).is_err());
    }

    #[test]
    fn report_command_result_is_bound_to_command_project_grant_and_outcome() {
        let outcome = CommandResultOutcome::Completed {
            report: ProjectDiscoveryReport {
                display_name: "My Unreal Game".to_owned(),
                file_version: Some(3),
                engine_association: Some("5.4".to_owned()),
                module_names: vec!["Game".to_owned()],
                plugin_names: vec!["ModelingTools".to_owned()],
                local_project_linked: true,
                descriptor_validated: true,
                metadata_only: true,
            },
        };
        let request = report_command_result_request(
            DEVICE_ID,
            "50000000-0000-4000-8000-000000000005",
            PROJECT_ID,
            GRANT_ID,
            outcome,
            NOW,
        )
        .expect("result request");
        let json = serde_json::to_value(&request).expect("json");
        assert_eq!(json["command"], "report-command-result");
        assert_eq!(json["commandId"], "50000000-0000-4000-8000-000000000005");
        assert_eq!(json["projectId"], PROJECT_ID);
        assert_eq!(json["grantId"], GRANT_ID);
        assert_eq!(json["outcome"]["report"]["metadataOnly"], true);
        assert!(json.get("projectPath").is_none());

        let vector = BridgeRequest::ReportCommandResult {
            protocol_version: 2,
            request_id: "60000000-0000-4000-8000-000000000006".to_owned(),
            device_id: DEVICE_ID.to_owned(),
            command_id: "50000000-0000-4000-8000-000000000005".to_owned(),
            project_id: PROJECT_ID.to_owned(),
            grant_id: GRANT_ID.to_owned(),
            issued_at: NOW,
            expires_at: NOW + 60_000,
            nonce: "abcdefghijklmnopqrstuvwxyz0123456789_-".to_owned(),
            outcome: CommandResultOutcome::Completed {
                report: ProjectDiscoveryReport {
                    display_name: "My Unreal Game".to_owned(),
                    file_version: Some(3),
                    engine_association: Some("5.4".to_owned()),
                    module_names: vec!["Game".to_owned()],
                    plugin_names: vec!["ModelingTools".to_owned()],
                    local_project_linked: true,
                    descriptor_validated: true,
                    metadata_only: true,
                },
            },
        };
        let expected = br#"[2,"60000000-0000-4000-8000-000000000006","20000000-0000-4000-8000-000000000002","50000000-0000-4000-8000-000000000005","30000000-0000-4000-8000-000000000003","40000000-0000-4000-8000-000000000004",1800000000000,1800000060000,"abcdefghijklmnopqrstuvwxyz0123456789_-","report-command-result",{"status":"completed","report":{"displayName":"My Unreal Game","fileVersion":3,"engineAssociation":"5.4","moduleNames":["Game"],"pluginNames":["ModelingTools"],"localProjectLinked":true,"descriptorValidated":true,"metadataOnly":true}}]"#;
        assert_eq!(
            canonical_payload(&vector).expect("canonical payload"),
            expected
        );
        assert!(report_command_result_request(
            DEVICE_ID,
            "bad",
            PROJECT_ID,
            GRANT_ID,
            CommandResultOutcome::Failed {
                failure_code: "bad".to_owned()
            },
            NOW
        )
        .is_err());
        assert!(report_command_result_request(
            DEVICE_ID,
            "50000000-0000-4000-8000-000000000005",
            PROJECT_ID,
            GRANT_ID,
            CommandResultOutcome::Failed {
                failure_code: "Bad failure".to_owned()
            },
            NOW
        )
        .is_err());
    }

    #[test]
    fn canonical_capabilities_payload_matches_the_typescript_protocol_vector() {
        let request = BridgeRequest::Capabilities {
            protocol_version: 2,
            request_id: "20000000-0000-4000-8000-000000000002".to_owned(),
            device_id: "30000000-0000-4000-8000-000000000003".to_owned(),
            issued_at: 1_800_000_000_000,
            expires_at: 1_800_000_060_000,
            nonce: "abcdefghijklmnopqrstuvwxyz0123456789_-".to_owned(),
        };
        let expected = br#"[2,"20000000-0000-4000-8000-000000000002","30000000-0000-4000-8000-000000000003",1800000000000,1800000060000,"abcdefghijklmnopqrstuvwxyz0123456789_-","capabilities"]"#;
        assert_eq!(
            canonical_payload(&request).expect("canonical payload"),
            expected
        );
    }

    #[test]
    fn creates_registration_and_discovery_requests_without_local_paths() {
        let registration = register_project_request(DEVICE_ID, TENANT_ID, "My Unreal Game", NOW)
            .expect("registration request");
        let registration_json = serde_json::to_value(&registration).expect("json");
        assert_eq!(registration_json["command"], "register-project");
        assert_eq!(registration_json["tenantId"], TENANT_ID);
        assert_eq!(registration_json["displayName"], "My Unreal Game");
        assert!(registration_json.get("projectPath").is_none());

        let discovery = discover_project_request(DEVICE_ID, PROJECT_ID, GRANT_ID, NOW)
            .expect("discovery request");
        let discovery_json = serde_json::to_value(&discovery).expect("json");
        assert_eq!(discovery_json["command"], "discover-registered-project");
        assert_eq!(discovery_json["projectId"], PROJECT_ID);
        assert_eq!(discovery_json["grantId"], GRANT_ID);
        assert!(discovery_json.get("projectPath").is_none());
    }

    #[test]
    fn rejects_invalid_ids_names_and_expiry_overflow() {
        assert!(capabilities_request("bad", NOW).is_err());
        assert!(register_project_request(DEVICE_ID, "bad", "Game", NOW).is_err());
        assert!(register_project_request(DEVICE_ID, TENANT_ID, " padded ", NOW).is_err());
        assert!(register_project_request(DEVICE_ID, TENANT_ID, "bad\nname", NOW).is_err());
        assert!(discover_project_request(DEVICE_ID, "bad", GRANT_ID, NOW).is_err());
        assert!(capabilities_request(DEVICE_ID, u64::MAX - 10).is_err());
    }

    #[test]
    fn each_request_has_a_fresh_nonce_and_bounded_expiry() {
        let first = capabilities_request(DEVICE_ID, NOW).expect("first");
        let second = capabilities_request(DEVICE_ID, NOW).expect("second");
        let first_json = serde_json::to_value(first).expect("first json");
        let second_json = serde_json::to_value(second).expect("second json");
        assert_ne!(first_json["nonce"], second_json["nonce"]);
        assert_eq!(first_json["expiresAt"], NOW + REQUEST_TTL_MS);
        assert_eq!(first_json["nonce"].as_str().expect("nonce").len(), 43);
    }
}
