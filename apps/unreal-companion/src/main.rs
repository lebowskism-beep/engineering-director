use anyhow::{bail, Context, Result};
use ed25519_dalek::SigningKey;
use clap::{Parser, Subcommand};
use engineering_director_unreal_companion::{
    bridge_protocol::{
        discover_project_request, poll_commands_request, register_project_request,
        report_command_result_request, sign_request, CommandResultOutcome, ProjectDiscoveryReport,
    },
    credentials::{
        discard_pending_key, load_device_signing_key, load_device_tenant_id, promote_pending_key,
        store_pending_key, validate_tenant_binding,
    },
    local_registry::{
        default_registry_path, inspect_registered_project, list_projects,
        register_project as link_local_project, unlink_project,
    },
    pairing::{
        create_device_key, now_unix_ms, proof_signature, public_key_pem, signing_key_bytes,
        validate_command_poll_url, validate_command_result_url, validate_project_discovery_url,
        validate_project_registration_url, validate_server_url, PairingPayload, PairingResponse,
    },
    project::inspect_uproject,
};
use reqwest::{redirect::Policy, Client, StatusCode};
use rpassword::prompt_password;
use serde::Deserialize;
use serde_json::json;
use std::path::{Path, PathBuf};
use std::time::Duration;
use url::Url;
use uuid::Uuid;
use zeroize::Zeroize;

#[derive(Debug, Parser)]
#[command(
    name = "ed-unreal-companion",
    version,
    about = "Secure local companion for Unreal Engine projects"
)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Debug, Subcommand)]
enum Command {
    /// Pair this local machine using a one-time payload from Engineering Director.
    Pair {
        /// Engineering Director origin, for example https://app.example.com
        #[arg(long)]
        server_url: String,
    },
    /// Recover a key saved before a pairing response was lost or OS-keychain promotion failed.
    Recover {
        #[arg(long)]
        session_id: String,
        #[arg(long)]
        device_id: String,
    },
    /// Link an already server-registered project to this local machine (recovery path).
    LinkProject {
        #[arg(long)]
        project_id: String,
        #[arg(long)]
        device_id: String,
        #[arg(long)]
        tenant_id: String,
        #[arg(long)]
        project_file: PathBuf,
    },
    /// List locally registered Unreal projects.
    ListProjects,
    /// Inspect and revalidate a locally registered project.
    InspectProject {
        #[arg(long)]
        project_id: String,
        #[arg(long)]
        device_id: String,
    },
    /// Remove a local project link. This does not delete server metadata or revoke grants.
    UnlinkProject {
        #[arg(long)]
        project_id: String,
        #[arg(long)]
        device_id: String,
    },
    /// Discover metadata for one project using an owner-granted read-only capability.
    DiscoverProject {
        /// Engineering Director origin, for example https://app.example.com
        #[arg(long)]
        server_url: String,
        /// Paired device ID shown in the Engineering Director device inventory.
        #[arg(long)]
        device_id: String,
        /// Server project ID shown in the project inventory.
        #[arg(long)]
        project_id: String,
        /// Active read-only discovery grant ID shown in the project inventory.
        #[arg(long)]
        grant_id: String,
    },
    /// Poll once for a queued read-only discovery task, execute it locally, and report the result.
    RunPendingOnce {
        /// Engineering Director origin, for example https://app.example.com
        #[arg(long)]
        server_url: String,
        /// Paired device ID shown in the Engineering Director device inventory.
        #[arg(long)]
        device_id: String,
    },
    /// Continuously poll for owner-approved read-only project discovery commands.
    Poll {
        /// Engineering Director origin, for example https://app.example.com
        #[arg(long)]
        server_url: String,
        /// Paired device ID shown in the Engineering Director device inventory.
        #[arg(long)]
        device_id: String,
        /// Poll interval in seconds (1 to 60).
        #[arg(long, default_value_t = 5)]
        interval_seconds: u64,
    },
    /// Register an explicitly selected local .uproject descriptor with the paired device.
    RegisterProject {
        /// Engineering Director origin, for example https://app.example.com
        #[arg(long)]
        server_url: String,
        /// Paired device ID shown in the Engineering Director device inventory.
        #[arg(long)]
        device_id: String,
        /// Local .uproject descriptor. This path is inspected locally and never transmitted.
        #[arg(long)]
        project_file: PathBuf,
    },
}

#[tokio::main]
async fn main() -> Result<()> {
    match Cli::parse().command {
        Command::Pair { server_url } => pair(&server_url).await,
        Command::Recover {
            session_id,
            device_id,
        } => {
            Uuid::parse_str(&device_id).context("The device ID is invalid.")?;
            promote_pending_key(&session_id, &device_id)
                .context("Could not promote the pending key in the OS credential store.")?;
            println!("Recovered the paired device key for {device_id}.");
            Ok(())
        }
        Command::LinkProject {
            project_id,
            device_id,
            tenant_id,
            project_file,
        } => {
            let paired_tenant_id = load_device_tenant_id(&device_id)?;
            validate_tenant_binding(&tenant_id, &paired_tenant_id)?;
            let path = default_registry_path()?;
            let record =
                link_local_project(&path, &project_id, &device_id, &tenant_id, &project_file)?;
            println!(
                "Linked '{}' locally as {}.",
                record.display_name, record.server_project_id
            );
            Ok(())
        }
        Command::ListProjects => {
            let path = default_registry_path()?;
            let projects = list_projects(&path)?;
            if projects.is_empty() {
                println!("No local Unreal projects are registered.");
            } else {
                for project in projects {
                    println!(
                        "{}  {}  [{}]  {}",
                        project.server_project_id,
                        project.display_name,
                        project.device_id,
                        project.canonical_root.display()
                    );
                }
            }
            Ok(())
        }
        Command::InspectProject {
            project_id,
            device_id,
        } => {
            let path = default_registry_path()?;
            let project = inspect_registered_project(&path, &project_id, &device_id)?;
            println!("Project: {}", project.display_name);
            println!("Server project ID: {}", project.server_project_id);
            println!("Device ID: {}", project.device_id);
            println!("Tenant ID: {}", project.tenant_id);
            println!("Local root: {}", project.canonical_root.display());
            println!("Descriptor: {}", project.descriptor_relative_path.display());
            println!("Descriptor revalidation: passed");
            Ok(())
        }
        Command::UnlinkProject {
            project_id,
            device_id,
        } => {
            let path = default_registry_path()?;
            if unlink_project(&path, &project_id, &device_id)? {
                println!(
                    "Removed the local project link. Server metadata and grants were not changed."
                );
            } else {
                println!("No matching local project link was found.");
            }
            Ok(())
        }
        Command::DiscoverProject {
            server_url,
            device_id,
            project_id,
            grant_id,
        } => discover_project(&server_url, &device_id, &project_id, &grant_id)
            .await
            .map(|_| ()),
        Command::RunPendingOnce {
            server_url,
            device_id,
        } => run_pending_command_once(&server_url, &device_id).await,
        Command::Poll {
            server_url,
            device_id,
            interval_seconds,
        } => poll_commands(&server_url, &device_id, interval_seconds).await,
        Command::RegisterProject {
            server_url,
            device_id,
            project_file,
        } => register_project(&server_url, &device_id, &project_file).await,
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct ProjectDiscoveryResponse {
    discovered: bool,
    #[serde(rename = "projectId")]
    project_id: String,
    #[serde(rename = "deviceId")]
    device_id: String,
    #[serde(rename = "displayName")]
    display_name: String,
    #[serde(rename = "registeredAt")]
    registered_at: u64,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct CommandPollResponse {
    polled: bool,
    commands: Vec<QueuedCommand>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct QueuedCommand {
    command_id: String,
    project_id: String,
    grant_id: String,
    operation: String,
    expires_at: u64,
    attempt: u8,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CommandResultResponse {
    accepted: bool,
    command_id: String,
    state: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct ProjectRegistrationResponse {
    registered: bool,
    #[serde(rename = "projectId")]
    project_id: String,
    #[serde(rename = "displayName")]
    display_name: String,
}

async fn discover_project(
    server_url: &str,
    device_id: &str,
    project_id: &str,
    grant_id: &str,
) -> Result<ProjectDiscoveryReport> {
    let device_id = Uuid::parse_str(device_id)
        .context("The paired device ID is invalid.")?
        .to_string();
    let project_id = Uuid::parse_str(project_id)
        .context("The project ID is invalid.")?
        .to_string();
    let grant_id = Uuid::parse_str(grant_id)
        .context("The discovery grant ID is invalid.")?
        .to_string();

    let endpoint = validate_project_discovery_url(server_url).map_err(anyhow::Error::msg)?;
    let tenant_id = load_device_tenant_id(&device_id)
        .context("The paired device's tenant binding is unavailable in the OS credential store.")?;
    let signing_key = load_device_signing_key(&device_id)
        .context("The paired device signing key is unavailable in the OS credential store.")?;
    let request = discover_project_request(
        &device_id,
        &project_id,
        &grant_id,
        now_unix_ms().map_err(anyhow::Error::msg)?,
    )
    .map_err(anyhow::Error::msg)?;
    let signed = sign_request(request, &signing_key).map_err(anyhow::Error::msg)?;
    let body =
        serde_json::to_vec(&signed).context("Could not encode the signed discovery request.")?;

    let client = Client::builder()
        .timeout(Duration::from_secs(15))
        .redirect(Policy::none())
        .no_proxy()
        .build()
        .context("Could not initialize the HTTPS client.")?;
    let response = match client
        .post(endpoint)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .header("x-engineering-director-tenant", &tenant_id)
        .body(body)
        .send()
        .await
    {
        Ok(response) => response,
        Err(error) => bail!(
            "The project discovery request failed ({error}). No project files were transferred."
        ),
    };

    if !response.status().is_success() {
        bail!(
            "Project discovery was rejected with HTTP {}.",
            response.status()
        );
    }

    let response_bytes =
        read_bounded_response(response, 4 * 1024, "The project discovery response").await?;
    let discovered: ProjectDiscoveryResponse = serde_json::from_slice(&response_bytes)
        .context("The project discovery response was invalid.")?;
    if !discovered.discovered
        || discovered.project_id != project_id
        || discovered.device_id != device_id
        || discovered.display_name.is_empty()
        || discovered.display_name.len() > 160
        || discovered.display_name.chars().any(char::is_control)
        || discovered.registered_at == 0
    {
        bail!("The server returned invalid project discovery metadata.");
    }

    println!(
        "Discovered '{}' ({}) on paired device {}.",
        discovered.display_name, discovered.project_id, discovered.device_id
    );
    println!(
        "Registered at Unix milliseconds: {}.",
        discovered.registered_at
    );

    let registry_path = default_registry_path()?;
    let record = list_projects(&registry_path)?
        .into_iter()
        .find(|record| record.server_project_id == project_id && record.device_id == device_id)
        .context("No local project is linked on this machine. Use link-project to associate a selected .uproject file.")?;
    validate_tenant_binding(&record.tenant_id, &tenant_id)?;
    let verified = inspect_registered_project(&registry_path, &project_id, &device_id)?;
    if verified.display_name != discovered.display_name {
        bail!("The local project descriptor name does not match the registered server metadata.");
    }
    let descriptor = verified
        .canonical_root
        .join(&verified.descriptor_relative_path);
    let metadata = inspect_uproject(&descriptor).map_err(anyhow::Error::msg)?;
    if metadata.display_name != discovered.display_name {
        bail!("The local project descriptor changed after registration.");
    }
    println!("Verified local project descriptor and root identity.");
    println!(
        "Descriptor metadata: FileVersion {:?}, EngineAssociation {:?}, {} modules, {} configured plugins.",
        metadata.file_version,
        metadata.engine_association,
        metadata.module_names.len(),
        metadata.plugin_names.len()
    );
    println!("No project files were transferred.");
    Ok(ProjectDiscoveryReport {
        display_name: metadata.display_name,
        file_version: metadata.file_version,
        engine_association: metadata.engine_association,
        module_names: metadata.module_names,
        plugin_names: metadata.plugin_names,
        local_project_linked: true,
        descriptor_validated: true,
        metadata_only: true,
    })
}

async fn read_bounded_response(
    mut response: reqwest::Response,
    max_bytes: usize,
    context: &str,
) -> Result<Vec<u8>> {
    if response
        .content_length()
        .is_some_and(|length| length > max_bytes as u64)
    {
        bail!("{context} exceeds the response size limit.");
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.context(context.to_owned())? {
        if body.len().saturating_add(chunk.len()) > max_bytes {
            bail!("{context} exceeds the response size limit.");
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

async fn run_pending_command_once(server_url: &str, device_id: &str) -> Result<()> {
    let device_id = Uuid::parse_str(device_id)
        .context("The paired device ID is invalid.")?
        .to_string();
    let tenant_id = load_device_tenant_id(&device_id)
        .context("The paired device's tenant binding is unavailable in the OS credential store.")?;
    let signing_key = load_device_signing_key(&device_id)
        .context("The paired device signing key is unavailable in the OS credential store.")?;
    let poll_endpoint = validate_command_poll_url(server_url).map_err(anyhow::Error::msg)?;
    let result_endpoint = validate_command_result_url(server_url).map_err(anyhow::Error::msg)?;
    let client = Client::builder()
        .timeout(Duration::from_secs(15))
        .redirect(Policy::none())
        .no_proxy()
        .build()
        .context("Could not initialize the HTTPS client.")?;
    let registry_path = default_registry_path()?;

    run_pending_command_once_with(
        &client,
        &poll_endpoint,
        &result_endpoint,
        &tenant_id,
        &device_id,
        &signing_key,
        &registry_path,
    )
    .await
}

/// Execute one signed poll/dispatch/result cycle with injected local dependencies.
/// This keeps the CLI's OS credential boundary separate from the transport contract
/// and allows the exact HTTP exchange to be tested against a loopback service.
async fn run_pending_command_once_with(
    client: &Client,
    poll_endpoint: &Url,
    result_endpoint: &Url,
    tenant_id: &str,
    device_id: &str,
    signing_key: &SigningKey,
    registry_path: &Path,
) -> Result<()> {
    let poll_request = poll_commands_request(
        device_id,
        tenant_id,
        now_unix_ms().map_err(anyhow::Error::msg)?,
    )
    .map_err(anyhow::Error::msg)?;
    let signed_poll = sign_request(poll_request, signing_key).map_err(anyhow::Error::msg)?;
    let poll_body =
        serde_json::to_vec(&signed_poll).context("Could not encode the signed poll request.")?;
    let poll_response = client
        .post(poll_endpoint.clone())
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .header("x-engineering-director-tenant", tenant_id)
        .body(poll_body)
        .send()
        .await
        .context("The signed command poll request failed.")?;
    if !poll_response.status().is_success() {
        bail!(
            "The command poll was rejected with HTTP {}.",
            poll_response.status()
        );
    }
    let poll_bytes =
        read_bounded_response(poll_response, 20 * 1024, "The command poll response").await?;
    let poll: CommandPollResponse =
        serde_json::from_slice(&poll_bytes).context("The command poll response was invalid.")?;
    if !poll.polled || poll.commands.len() > 1 {
        bail!("The server returned an invalid command poll response.");
    }
    let Some(command) = poll.commands.into_iter().next() else {
        println!("No pending Unreal discovery command is available.");
        return Ok(());
    };

    let now = now_unix_ms().map_err(anyhow::Error::msg)?;
    let command_id = Uuid::parse_str(&command.command_id)
        .context("The queued command ID is invalid.")?
        .to_string();
    let project_id = Uuid::parse_str(&command.project_id)
        .context("The queued project ID is invalid.")?
        .to_string();
    let grant_id = Uuid::parse_str(&command.grant_id)
        .context("The queued grant ID is invalid.")?
        .to_string();
    if command.operation != "project:discover"
        || command.expires_at <= now
        || command.expires_at > now.saturating_add(10 * 60 * 1000)
        || !(1..=5).contains(&command.attempt)
    {
        bail!("The queued command is expired or outside the supported operation policy.");
    }

    let outcome =
        match inspect_registered_project(registry_path, &project_id, device_id) {
            Ok(project) if project.tenant_id == tenant_id => {
                let descriptor = project
                    .canonical_root
                    .join(&project.descriptor_relative_path);
                match inspect_uproject(&descriptor) {
                    Ok(metadata) if metadata.display_name == project.display_name => {
                        CommandResultOutcome::Completed {
                            report: ProjectDiscoveryReport {
                                display_name: metadata.display_name,
                                file_version: metadata.file_version,
                                engine_association: metadata.engine_association,
                                module_names: metadata.module_names,
                                plugin_names: metadata.plugin_names,
                                local_project_linked: true,
                                descriptor_validated: true,
                                metadata_only: true,
                            },
                        }
                    }
                    _ => CommandResultOutcome::Failed {
                        failure_code: "local_descriptor_invalid".to_owned(),
                    },
                }
            }
            Ok(_) => CommandResultOutcome::Failed {
                failure_code: "tenant_binding_mismatch".to_owned(),
            },
            Err(_) => CommandResultOutcome::Failed {
                failure_code: "local_project_unavailable".to_owned(),
            },
        };
    let expected_state = match &outcome {
        CommandResultOutcome::Completed { .. } => "completed",
        CommandResultOutcome::Failed { .. } => "failed",
    };
    let result_request = report_command_result_request(
        device_id,
        &command_id,
        &project_id,
        &grant_id,
        outcome,
        now_unix_ms().map_err(anyhow::Error::msg)?,
    )
    .map_err(anyhow::Error::msg)?;
    let signed_result = sign_request(result_request, signing_key).map_err(anyhow::Error::msg)?;
    let result_body = serde_json::to_vec(&signed_result)
        .context("Could not encode the signed command result.")?;
    let result_response = client
        .post(result_endpoint.clone())
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .header("x-engineering-director-tenant", tenant_id)
        .body(result_body)
        .send()
        .await
        .context("The signed command result request failed.")?;
    if !result_response.status().is_success() {
        bail!(
            "The command result was rejected with HTTP {}.",
            result_response.status()
        );
    }
    let result_bytes =
        read_bounded_response(result_response, 4 * 1024, "The command result response").await?;
    let result: CommandResultResponse = serde_json::from_slice(&result_bytes)
        .context("The command result response was invalid.")?;
    if !result.accepted || result.command_id != command_id || result.state != expected_state {
        bail!("The server did not confirm the expected command result.");
    }
    println!(
        "Command {} was recorded as {}.",
        result.command_id, result.state
    );
    Ok(())
}

async fn poll_commands(server_url: &str, device_id: &str, interval_seconds: u64) -> Result<()> {
    if !(1..=60).contains(&interval_seconds) {
        bail!("The polling interval must be between 1 and 60 seconds.");
    }
    Uuid::parse_str(device_id).context("The paired device ID is invalid.")?;
    println!(
        "Polling for approved Unreal discovery commands every {interval_seconds}s. Press Ctrl+C to stop."
    );

    let shutdown = tokio::signal::ctrl_c();
    tokio::pin!(shutdown);
    let mut delay_seconds = interval_seconds;

    loop {
        tokio::select! {
            _ = &mut shutdown => {
                println!("Stopped Unreal companion polling.");
                break;
            }
            result = run_pending_command_once(server_url, device_id) => {
                match result {
                    Ok(()) => delay_seconds = interval_seconds,
                    Err(error) => {
                        eprintln!("Unreal companion poll failed: {error:#}");
                        delay_seconds = delay_seconds.saturating_mul(2).min(60).max(interval_seconds);
                    }
                }
            }
        }

        tokio::select! {
            _ = &mut shutdown => {
                println!("Stopped Unreal companion polling.");
                break;
            }
            _ = tokio::time::sleep(Duration::from_secs(delay_seconds)) => {}
        }
    }
    Ok(())
}

async fn register_project(server_url: &str, device_id: &str, project_file: &Path) -> Result<()> {
    Uuid::parse_str(device_id).context("The paired device ID is invalid.")?;
    let metadata = inspect_uproject(project_file).map_err(anyhow::Error::msg)?;
    let registry_path = default_registry_path()?;
    let canonical_descriptor = std::fs::canonicalize(project_file)
        .context("Could not canonicalize the selected project descriptor.")?;
    let canonical_root = canonical_descriptor
        .parent()
        .context("The selected project descriptor has no parent directory.")?;
    for existing in list_projects(&registry_path)? {
        if existing.device_id == device_id && existing.canonical_root == canonical_root {
            let verified =
                inspect_registered_project(&registry_path, &existing.server_project_id, device_id)?;
            println!(
                "This local project is already registered as {} ({}).",
                verified.display_name, verified.server_project_id
            );
            return Ok(());
        }
    }
    let endpoint = validate_project_registration_url(server_url).map_err(anyhow::Error::msg)?;
    let tenant_id = load_device_tenant_id(device_id)
        .context("The paired device's tenant binding is unavailable in the OS credential store.")?;
    let signing_key = load_device_signing_key(device_id)
        .context("The paired device signing key is unavailable in the OS credential store.")?;
    let request = register_project_request(
        device_id,
        &tenant_id,
        &metadata.display_name,
        now_unix_ms().map_err(anyhow::Error::msg)?,
    )
    .map_err(anyhow::Error::msg)?;
    let signed = sign_request(request, &signing_key).map_err(anyhow::Error::msg)?;
    let body =
        serde_json::to_vec(&signed).context("Could not encode the signed project registration.")?;

    let client = Client::builder()
        .timeout(Duration::from_secs(15))
        .redirect(Policy::none())
        .no_proxy()
        .build()
        .context("Could not initialize the HTTPS client.")?;
    let response = match client
        .post(endpoint)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .header("x-engineering-director-tenant", &tenant_id)
        .body(body)
        .send()
        .await
    {
        Ok(response) => response,
        Err(error) => {
            bail!(
                "The project registration outcome is unknown ({error}). The local project path was not sent. Check the Engineering Director project inventory before retrying."
            );
        }
    };

    if !response.status().is_success() {
        bail!(
            "Project registration was rejected with HTTP {}.",
            response.status()
        );
    }

    let registered: ProjectRegistrationResponse = response.json().await.context(
        "The registration response was invalid. Check the project inventory before retrying.",
    )?;
    if !registered.registered
        || Uuid::parse_str(&registered.project_id).is_err()
        || registered.display_name != metadata.display_name
    {
        bail!("The server returned an invalid project registration result.");
    }

    let local_record = match link_local_project(
        &registry_path,
        &registered.project_id,
        device_id,
        &tenant_id,
        project_file,
    ) {
        Ok(record) => record,
        Err(error) => bail!(
            "The server registered project {} but the local registry could not be updated: {error}. Recover by running link-project --project-id {} --device-id {} --tenant-id {} --project-file <path>.",
            registered.project_id,
            registered.project_id,
            device_id,
            tenant_id
        ),
    };
    println!(
        "Registered local Unreal project '{}' as {} in tenant {}.",
        local_record.display_name, registered.project_id, tenant_id
    );
    println!("Only the project ID and display name were sent. The local filesystem path and descriptor contents were not transmitted.");
    println!("The local project path is stored only in the per-user companion registry. Signed read-only metadata discovery is available with an owner-granted permission; project file access and Unreal Editor control are not yet available.");
    Ok(())
}

async fn pair(server_url: &str) -> Result<()> {
    let endpoint = validate_server_url(server_url).map_err(anyhow::Error::msg)?;
    let mut raw_payload = prompt_password(
        "Paste the one-time pairing JSON from Engineering Director (input hidden): ",
    )
    .context("Could not read the pairing payload.")?;
    let parsed_payload = serde_json::from_str::<PairingPayload>(&raw_payload);
    raw_payload.zeroize();
    let mut payload = parsed_payload
        .context("The pairing payload is not valid JSON or contains unexpected fields.")?;
    payload
        .validate(now_unix_ms().map_err(anyhow::Error::msg)?)
        .map_err(anyhow::Error::msg)?;

    let signing_key = create_device_key();
    let session_id = payload.session_id.clone();
    let public_key = public_key_pem(&signing_key);
    let proof = proof_signature(&payload, &signing_key).map_err(anyhow::Error::msg)?;
    let mut private_key = signing_key_bytes(&signing_key);
    drop(signing_key);

    // Save the private key before the network request. If the response is lost,
    // the recover command can promote this pending key after the device ID is known.
    if let Err(error) = store_pending_key(&session_id, &payload.tenant_id, &private_key) {
        private_key.zeroize();
        return Err(error).context(
            "Could not store the device key in the OS credential store. Pairing was not sent.",
        );
    }
    private_key.zeroize();

    let mut request_body = json!({
        "sessionId": payload.session_id,
        "pairingSecret": payload.pairing_secret.as_str(),
        "publicKeyPem": public_key,
        "proofSignature": proof,
    });
    let body_bytes =
        serde_json::to_vec(&request_body).context("Could not encode the pairing request.")?;
    if let Some(secret) = request_body.get_mut("pairingSecret") {
        *secret = serde_json::Value::Null;
    }
    payload.pairing_secret.zeroize();

    let client = Client::builder()
        .timeout(Duration::from_secs(15))
        .redirect(Policy::none())
        .no_proxy()
        .build()
        .context("Could not initialize the HTTPS client.")?;

    let response = match client
        .post(endpoint)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(body_bytes)
        .send()
        .await
    {
        Ok(response) => response,
        Err(error) => {
            bail!(
                "The pairing request outcome is unknown ({error}). The private key remains protected in the OS credential store under pending session {session_id}. Check the device list before retrying; if the server registered it, use recover --session-id {session_id} --device-id <device-id>."
            );
        }
    };

    if !response.status().is_success() {
        let status = response.status();
        if status.is_client_error() && status != StatusCode::TOO_MANY_REQUESTS {
            let _ = discard_pending_key(&session_id);
        }
        bail!(
            "The pairing service rejected the request with HTTP {status}.{}",
            if status.is_server_error() || status == StatusCode::TOO_MANY_REQUESTS {
                format!(" The pending private key is retained for session {session_id}.")
            } else {
                String::new()
            }
        );
    }

    let paired: PairingResponse = response
        .json()
        .await
        .context("The server response was invalid. The pending private key was retained.")?;
    if !paired.paired
        || Uuid::parse_str(&paired.device_id).is_err()
        || Uuid::parse_str(&paired.tenant_id).is_err()
        || paired.tenant_id != payload.tenant_id
    {
        bail!(
            "The server returned an invalid pairing result. The pending private key remains under session {session_id}."
        );
    }

    if let Err(error) = promote_pending_key(&session_id, &paired.device_id) {
        bail!(
            "The server paired device {}, but the OS credential store could not promote its key: {error}. The key remains under pending session {}. Retry with recover --session-id {} --device-id {}.",
            paired.device_id,
            session_id,
            session_id,
            paired.device_id
        );
    }

    println!(
        "Paired local companion device {} in tenant {}.",
        paired.device_id, paired.tenant_id
    );
    println!("The private key is stored in the operating system credential store.");
    println!("The live companion connection and Unreal Editor integration are not yet available.");
    Ok(())
}


#[cfg(test)]
mod command_cycle_tests {
    use super::*;
    use anyhow::{bail, Context, Result};
    use serde_json::Value;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};

    const TENANT_ID: &str = "10000000-0000-4000-8000-000000000001";
    const DEVICE_ID: &str = "20000000-0000-4000-8000-000000000002";
    const PROJECT_ID: &str = "30000000-0000-4000-8000-000000000003";
    const GRANT_ID: &str = "40000000-0000-4000-8000-000000000004";
    const COMMAND_ID: &str = "50000000-0000-4000-8000-000000000005";

    async fn read_http_request(stream: &mut TcpStream) -> Result<Vec<u8>> {
        let mut bytes = Vec::new();
        let mut chunk = [0u8; 4096];
        loop {
            let count = stream.read(&mut chunk).await?;
            if count == 0 {
                bail!("The loopback client closed before sending a complete request.");
            }
            bytes.extend_from_slice(&chunk[..count]);
            if bytes.len() > 32 * 1024 {
                bail!("The loopback request exceeded the test limit.");
            }
            if let Some(header_end) = bytes.windows(4).position(|window| window == b"\r\n\r\n") {
                let headers = String::from_utf8_lossy(&bytes[..header_end]);
                let content_length = headers
                    .lines()
                    .find_map(|line| {
                        let (name, value) = line.split_once(':')?;
                        name.eq_ignore_ascii_case("content-length")
                            .then(|| value.trim().parse::<usize>().ok())
                            .flatten()
                    })
                    .context("The loopback request has no valid Content-Length header.")?;
                if bytes.len() >= header_end + 4 + content_length {
                    return Ok(bytes);
                }
            }
        }
    }

    fn request_json(request: &[u8]) -> Result<Value> {
        let header_end = request
            .windows(4)
            .position(|window| window == b"\r\n\r\n")
            .context("The loopback request headers are incomplete.")?;
        serde_json::from_slice(&request[header_end + 4..]).context("The loopback request body is invalid.")
    }

    async fn respond_json(stream: &mut TcpStream, value: &Value) -> Result<()> {
        let body = serde_json::to_vec(value)?;
        let headers = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        );
        stream.write_all(headers.as_bytes()).await?;
        stream.write_all(&body).await?;
        stream.shutdown().await?;
        Ok(())
    }

    #[tokio::test]
    async fn executes_signed_metadata_only_discovery_over_loopback_http() -> Result<()> {
        let root = std::env::temp_dir().join(format!("ed-companion-http-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&root)?;
        let descriptor = root.join("SampleGame.uproject");
        std::fs::write(
            &descriptor,
            br#"{"FileVersion":3,"Modules":[{"Name":"Game"}],"Plugins":[{"Name":"ExamplePlugin"}]}"#,
        )?;
        let registry_path = root.join("registry").join("local-projects.json");
        link_local_project(
            &registry_path,
            PROJECT_ID,
            DEVICE_ID,
            TENANT_ID,
            &descriptor,
        )?;

        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let address = listener.local_addr()?;
        let poll_endpoint = Url::parse(&format!(
            "http://{address}/api/unreal/bridge/commands/poll"
        ))?;
        let result_endpoint = Url::parse(&format!(
            "http://{address}/api/unreal/bridge/commands/result"
        ))?;
        let expires_at = now_unix_ms().map_err(anyhow::Error::msg)? + 60_000;
        let local_path_for_assert = root.to_string_lossy().into_owned();

        let server = tokio::spawn(async move {
            let (mut poll_stream, _) = listener.accept().await?;
            let poll_bytes = read_http_request(&mut poll_stream).await?;
            let poll_text = String::from_utf8_lossy(&poll_bytes).to_ascii_lowercase();
            let tenant_header = format!("x-engineering-director-tenant: {TENANT_ID}");
            assert!(poll_text.contains(tenant_header.as_str()));
            let poll_json = request_json(&poll_bytes)?;
            assert_eq!(poll_json["request"]["command"], "poll-commands");
            assert_eq!(poll_json["request"]["tenantId"], TENANT_ID);
            assert!(poll_json["signature"].as_str().is_some());
            respond_json(
                &mut poll_stream,
                &serde_json::json!({
                    "polled": true,
                    "commands": [{
                        "commandId": COMMAND_ID,
                        "projectId": PROJECT_ID,
                        "grantId": GRANT_ID,
                        "operation": "project:discover",
                        "expiresAt": expires_at,
                        "attempt": 1
                    }]
                }),
            )
            .await?;

            let (mut result_stream, _) = listener.accept().await?;
            let result_bytes = read_http_request(&mut result_stream).await?;
            let result_text = String::from_utf8_lossy(&result_bytes);
            assert!(!result_text.contains(local_path_for_assert.as_str()));
            let result_json = request_json(&result_bytes)?;
            assert_eq!(result_json["request"]["command"], "report-command-result");
            assert_eq!(result_json["request"]["commandId"], COMMAND_ID);
            assert_eq!(result_json["request"]["projectId"], PROJECT_ID);
            assert_eq!(result_json["request"]["grantId"], GRANT_ID);
            assert_eq!(result_json["request"]["outcome"]["status"], "completed");
            assert_eq!(
                result_json["request"]["outcome"]["report"]["displayName"],
                "SampleGame"
            );
            assert_eq!(
                result_json["request"]["outcome"]["report"]["moduleNames"][0],
                "Game"
            );
            assert_eq!(
                result_json["request"]["outcome"]["report"]["pluginNames"][0],
                "ExamplePlugin"
            );
            assert!(result_json["signature"].as_str().is_some());
            respond_json(
                &mut result_stream,
                &serde_json::json!({
                    "accepted": true,
                    "commandId": COMMAND_ID,
                    "state": "completed"
                }),
            )
            .await?;
            Ok::<(), anyhow::Error>(())
        });

        let client = Client::builder()
            .timeout(Duration::from_secs(5))
            .redirect(Policy::none())
            .no_proxy()
            .build()?;
        let signing_key = SigningKey::from_bytes(&[9u8; 32]);
        run_pending_command_once_with(
            &client,
            &poll_endpoint,
            &result_endpoint,
            TENANT_ID,
            DEVICE_ID,
            &signing_key,
            &registry_path,
        )
        .await?;
        server.await??;
        std::fs::remove_dir_all(root)?;
        Ok(())
    }
}
