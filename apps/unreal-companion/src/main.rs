use anyhow::{bail, Context, Result};
use clap::{Parser, Subcommand};
use engineering_director_unreal_companion::{
    credentials::{discard_pending_key, promote_pending_key, store_pending_key},
    pairing::{
        create_device_key, now_unix_ms, proof_signature, public_key_pem, signing_key_bytes,
        validate_server_url, PairingPayload, PairingResponse,
    },
};
use reqwest::{redirect::Policy, Client, StatusCode};
use rpassword::prompt_password;
use serde_json::json;
use std::time::Duration;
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
    }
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
