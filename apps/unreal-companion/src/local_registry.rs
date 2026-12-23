use anyhow::{bail, Context, Result};
use directories::ProjectDirs;
use fs2::FileExt;
use serde::{Deserialize, Serialize};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use uuid::Uuid;

const REGISTRY_SCHEMA_VERSION: u32 = 1;
const MAX_REGISTRY_BYTES: u64 = 4 * 1024 * 1024;
const MAX_PROJECTS: usize = 1_000;
const LOCK_WAIT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct RegisteredLocalProject {
    pub schema_version: u32,
    pub server_project_id: String,
    pub device_id: String,
    pub tenant_id: String,
    pub display_name: String,
    pub canonical_root: PathBuf,
    pub root_identity: Option<String>,
    pub descriptor_relative_path: PathBuf,
    pub registered_at_unix_ms: u64,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct RegistryDocument {
    schema_version: u32,
    projects: Vec<RegisteredLocalProject>,
}

pub fn default_registry_path() -> Result<PathBuf> {
    let dirs = ProjectDirs::from("com", "EngineeringDirector", "UnrealCompanion")
        .context("Could not resolve the per-user companion data directory.")?;
    Ok(dirs.data_local_dir().join("local-projects-v1.json"))
}

pub fn register_project(
    registry_path: &Path,
    server_project_id: &str,
    device_id: &str,
    tenant_id: &str,
    project_file: &Path,
) -> Result<RegisteredLocalProject> {
    Uuid::parse_str(server_project_id).context("The server project ID is invalid.")?;
    Uuid::parse_str(device_id).context("The paired device ID is invalid.")?;
    Uuid::parse_str(tenant_id).context("The tenant ID is invalid.")?;

    let metadata = crate::project::inspect_uproject(project_file).map_err(anyhow::Error::msg)?;
    let descriptor = fs::canonicalize(project_file)
        .context("Could not canonicalize the selected project descriptor.")?;
    let root = descriptor
        .parent()
        .context("The selected project descriptor has no parent directory.")?
        .to_path_buf();
    let root_metadata =
        fs::metadata(&root).context("Could not inspect the selected project root.")?;
    let root_identity = platform_file_identity(&root, &root_metadata)?;
    let descriptor_relative_path = descriptor
        .file_name()
        .context("The selected project descriptor has no filename.")?
        .to_os_string();
    let record = RegisteredLocalProject {
        schema_version: REGISTRY_SCHEMA_VERSION,
        server_project_id: server_project_id.to_owned(),
        device_id: device_id.to_owned(),
        tenant_id: tenant_id.to_owned(),
        display_name: metadata.display_name,
        canonical_root: root,
        root_identity,
        descriptor_relative_path: PathBuf::from(descriptor_relative_path),
        registered_at_unix_ms: now_unix_ms()?,
    };

    update_registry(registry_path, |document| {
        if document.projects.iter().any(|existing| {
            existing.device_id == record.device_id
                && existing.canonical_root == record.canonical_root
        }) {
            bail!("This local project root is already registered on this device.");
        }
        if document.projects.len() >= MAX_PROJECTS {
            bail!("The local project registry has reached its project limit.");
        }
        document.projects.push(record.clone());
        Ok(())
    })?;
    Ok(record)
}

pub fn list_projects(registry_path: &Path) -> Result<Vec<RegisteredLocalProject>> {
    let _lock = lock_registry(registry_path)?;
    let document = read_registry(registry_path)?;
    Ok(document.projects)
}

pub fn inspect_registered_project(
    registry_path: &Path,
    server_project_id: &str,
    device_id: &str,
) -> Result<RegisteredLocalProject> {
    Uuid::parse_str(server_project_id).context("The server project ID is invalid.")?;
    Uuid::parse_str(device_id).context("The paired device ID is invalid.")?;
    let record = {
        let _lock = lock_registry(registry_path)?;
        let document = read_registry(registry_path)?;
        document
            .projects
            .into_iter()
            .find(|project| {
                project.server_project_id == server_project_id && project.device_id == device_id
            })
            .context("The requested local project is not registered on this device.")?
    };
    verify_project_root(&record)?;
    Ok(record)
}

pub fn unlink_project(
    registry_path: &Path,
    server_project_id: &str,
    device_id: &str,
) -> Result<bool> {
    Uuid::parse_str(server_project_id).context("The server project ID is invalid.")?;
    Uuid::parse_str(device_id).context("The paired device ID is invalid.")?;
    let mut removed = false;
    update_registry(registry_path, |document| {
        let before = document.projects.len();
        document.projects.retain(|project| {
            !(project.server_project_id == server_project_id && project.device_id == device_id)
        });
        removed = document.projects.len() != before;
        Ok(())
    })?;
    Ok(removed)
}

fn verify_project_root(record: &RegisteredLocalProject) -> Result<()> {
    if record.schema_version != REGISTRY_SCHEMA_VERSION
        || !record.canonical_root.is_absolute()
        || record.descriptor_relative_path.is_absolute()
        || record
            .descriptor_relative_path
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        bail!("The saved local project registration is malformed.");
    }
    let root_entry = fs::symlink_metadata(&record.canonical_root)
        .context("The registered project root is unavailable.")?;
    if !root_entry.is_dir() || root_entry.file_type().is_symlink() {
        bail!("The registered project root is no longer a real directory.");
    }
    let canonical_root = fs::canonicalize(&record.canonical_root)
        .context("The registered project root is unavailable.")?;
    if canonical_root != record.canonical_root {
        bail!("The registered project root changed. Re-register it locally.");
    }
    let root_metadata = fs::metadata(&canonical_root)?;
    if let Some(current_identity) = platform_file_identity(&canonical_root, &root_metadata)? {
        let Some(saved_identity) = record.root_identity.as_ref() else {
            bail!("This local project registration predates native root identity checks. Unlink and re-register it locally.");
        };
        if saved_identity != &current_identity {
            bail!(
                "The registered project root identity changed. Unlink and re-register it locally."
            );
        }
    }
    let descriptor = record.canonical_root.join(&record.descriptor_relative_path);
    let metadata = crate::project::inspect_uproject(&descriptor).map_err(anyhow::Error::msg)?;
    if metadata.display_name != record.display_name {
        bail!("The registered project descriptor changed. Re-register it locally.");
    }
    Ok(())
}

fn lock_registry(registry_path: &Path) -> Result<File> {
    let parent = registry_path
        .parent()
        .context("The registry path must have a parent directory.")?;
    fs::create_dir_all(parent).context("Could not create the per-user registry directory.")?;
    let parent_metadata = fs::symlink_metadata(parent)
        .context("Could not inspect the per-user registry directory.")?;
    if !parent_metadata.is_dir() || parent_metadata.file_type().is_symlink() {
        bail!("The per-user registry directory must be a real directory.");
    }
    set_private_directory_permissions(parent)?;
    let lock_path = registry_path.with_extension("lock");
    if let Ok(metadata) = fs::symlink_metadata(&lock_path) {
        if !metadata.is_file() || metadata.file_type().is_symlink() {
            bail!("The local registry lock path must be a regular file.");
        }
    }
    let lock = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .truncate(false)
        .open(&lock_path)
        .context("Could not open the local registry lock file.")?;
    set_private_file_permissions(&lock_path)?;
    let started = std::time::Instant::now();
    loop {
        match lock.try_lock_exclusive() {
            Ok(()) => return Ok(lock),
            Err(error) if started.elapsed() < LOCK_WAIT => {
                let _ = error;
                thread::sleep(Duration::from_millis(25));
            }
            Err(error) => return Err(error).context("The local project registry is busy."),
        }
    }
}

fn read_registry(registry_path: &Path) -> Result<RegistryDocument> {
    match fs::symlink_metadata(registry_path) {
        Ok(metadata) if !metadata.is_file() || metadata.file_type().is_symlink() => {
            bail!("The local project registry must be a regular file.");
        }
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(RegistryDocument {
                schema_version: REGISTRY_SCHEMA_VERSION,
                projects: Vec::new(),
            });
        }
        Err(error) => return Err(error).context("Could not inspect the local project registry."),
    }
    let file = File::open(registry_path).context("Could not open the local project registry.")?;
    let size = file.metadata()?.len();
    if size > MAX_REGISTRY_BYTES {
        bail!("The local project registry exceeds its size limit; it was not modified.");
    }
    let mut bytes = Vec::with_capacity(size as usize);
    file.take(MAX_REGISTRY_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_REGISTRY_BYTES {
        bail!("The local project registry exceeds its size limit; it was not modified.");
    }
    let document: RegistryDocument = serde_json::from_slice(&bytes).context(
        "The local project registry is corrupt or uses an unsupported format; it was not replaced.",
    )?;
    validate_document(&document)?;
    Ok(document)
}

fn validate_document(document: &RegistryDocument) -> Result<()> {
    if document.schema_version != REGISTRY_SCHEMA_VERSION || document.projects.len() > MAX_PROJECTS
    {
        bail!("The local project registry schema or project count is unsupported.");
    }
    for project in &document.projects {
        Uuid::parse_str(&project.server_project_id)?;
        Uuid::parse_str(&project.device_id)?;
        Uuid::parse_str(&project.tenant_id)?;
        if project.schema_version != REGISTRY_SCHEMA_VERSION
            || project.display_name.trim() != project.display_name
            || project.display_name.is_empty()
            || project.display_name.len() > 160
            || project.display_name.chars().any(char::is_control)
            || !project.canonical_root.is_absolute()
            || project.descriptor_relative_path.is_absolute()
            || project.descriptor_relative_path.components().count() != 1
            || !project
                .descriptor_relative_path
                .to_string_lossy()
                .to_lowercase()
                .ends_with(".uproject")
        {
            bail!("The local project registry contains an invalid record.");
        }
    }
    Ok(())
}

fn update_registry(
    registry_path: &Path,
    update: impl FnOnce(&mut RegistryDocument) -> Result<()>,
) -> Result<()> {
    let _lock = lock_registry(registry_path)?;
    let mut document = read_registry(registry_path)?;
    update(&mut document)?;
    validate_document(&document)?;
    let bytes = serde_json::to_vec_pretty(&document)?;
    if bytes.len() as u64 > MAX_REGISTRY_BYTES {
        bail!("The updated local project registry exceeds its size limit.");
    }
    atomic_write(registry_path, &bytes)?;
    Ok(())
}

fn atomic_write(path: &Path, bytes: &[u8]) -> Result<()> {
    let parent = path.parent().context("The registry path has no parent.")?;
    let temporary = parent.join(format!(".registry-{}.tmp", Uuid::new_v4()));
    let result = (|| -> Result<()> {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)
            .context("Could not create a temporary registry file.")?;
        set_private_file_permissions(&temporary)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        fs::rename(&temporary, path)
            .context("Could not atomically replace the local project registry.")?;
        if let Ok(directory) = File::open(parent) {
            let _ = directory.sync_all();
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

#[cfg(unix)]
fn set_private_directory_permissions(path: &Path) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o700))
        .with_context(|| format!("Could not restrict permissions on {}", path.display()))
}

#[cfg(not(unix))]
fn set_private_directory_permissions(_path: &Path) -> Result<()> {
    // Windows uses the current user's LocalAppData ACL inherited from the profile directory.
    Ok(())
}

#[cfg(unix)]
fn set_private_file_permissions(path: &Path) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))
        .with_context(|| format!("Could not restrict permissions on {}", path.display()))
}

#[cfg(not(unix))]
fn set_private_file_permissions(_path: &Path) -> Result<()> {
    // Windows uses the current user's LocalAppData ACL inherited from the profile directory.
    Ok(())
}

#[cfg(unix)]
#[cfg(unix)]
fn platform_file_identity(_path: &Path, metadata: &fs::Metadata) -> Result<Option<String>> {
    use std::os::unix::fs::MetadataExt;
    Ok(Some(format!("{}:{}", metadata.dev(), metadata.ino())))
}

#[cfg(windows)]
fn platform_file_identity(path: &Path, _metadata: &fs::Metadata) -> Result<Option<String>> {
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_DIRECTORY,
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
    };

    let file = OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .context("Could not open the registered project root without following reparse points.")?;
    let mut information: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    let succeeded =
        unsafe { GetFileInformationByHandle(file.as_raw_handle() as _, &mut information) };
    if succeeded == 0 {
        return Err(std::io::Error::last_os_error())
            .context("Could not read the registered project root file identity.");
    }
    if information.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || information.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY == 0
    {
        bail!("The registered project root must remain a real directory, not a reparse point.");
    }
    let file_index = ((information.nFileIndexHigh as u64) << 32) | information.nFileIndexLow as u64;
    Ok(Some(format!(
        "{:08x}:{:016x}",
        information.dwVolumeSerialNumber, file_index
    )))
}

#[cfg(not(any(unix, windows)))]
fn platform_file_identity(_path: &Path, _metadata: &fs::Metadata) -> Result<Option<String>> {
    Ok(None)
}

fn now_unix_ms() -> Result<u64> {
    let elapsed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .context("The system clock is before the Unix epoch.")?;
    u64::try_from(elapsed.as_millis()).context("The system clock is out of range.")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn fixture() -> (PathBuf, PathBuf) {
        let root = fs::canonicalize(std::env::temp_dir())
            .expect("canonical temp directory")
            .join(format!("ed-unreal-registry-{}", Uuid::new_v4()));
        fs::create_dir_all(&root).expect("root");
        let project = root.join("SampleGame.uproject");
        fs::write(&project, br#"{"FileVersion":3,"Modules":[]}"#).expect("descriptor");
        (root, project)
    }

    fn ids() -> (&'static str, &'static str, &'static str) {
        (
            "30000000-0000-4000-8000-000000000003",
            "20000000-0000-4000-8000-000000000002",
            "10000000-0000-4000-8000-000000000001",
        )
    }

    #[test]
    fn persists_lists_revalidates_and_unlinks_local_registration() {
        let (root, project) = fixture();
        let registry_dir = root.with_extension("registry-data");
        let registry = registry_dir.join("local-projects.json");
        let (server_id, device_id, tenant_id) = ids();
        let saved = register_project(&registry, server_id, device_id, tenant_id, &project)
            .expect("register");
        assert_eq!(saved.display_name, "SampleGame");
        #[cfg(windows)]
        assert!(
            saved.root_identity.is_some(),
            "Windows root file identity must be captured."
        );
        let listed = list_projects(&registry).expect("list");
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].server_project_id, server_id);
        assert_eq!(
            inspect_registered_project(&registry, server_id, device_id)
                .expect("inspect")
                .canonical_root,
            fs::canonicalize(&root).expect("canonical root")
        );
        #[cfg(any(unix, windows))]
        {
            let moved = root.with_extension("moved");
            fs::rename(&root, &moved).expect("move original root");
            fs::create_dir_all(&root).expect("replacement root");
            fs::write(
                root.join("SampleGame.uproject"),
                br#"{"FileVersion":3,"Modules":[]}"#,
            )
            .expect("replacement descriptor");
            assert!(inspect_registered_project(&registry, server_id, device_id).is_err());
            fs::remove_dir_all(&root).expect("remove replacement");
            fs::rename(&moved, &root).expect("restore original root");
        }
        assert!(unlink_project(&registry, server_id, device_id).expect("unlink"));
        assert!(list_projects(&registry).expect("empty list").is_empty());
        fs::remove_dir_all(&root).expect("cleanup");
        fs::remove_dir_all(&registry_dir).expect("registry cleanup");
    }

    #[cfg(windows)]
    #[test]
    fn requires_re_registration_for_legacy_roots_without_file_identity() {
        let (root, project) = fixture();
        let registry_dir = root.with_extension("registry-data");
        let registry = registry_dir.join("local-projects.json");
        let (server_id, device_id, tenant_id) = ids();
        register_project(&registry, server_id, device_id, tenant_id, &project).expect("register");
        let mut document: serde_json::Value =
            serde_json::from_slice(&fs::read(&registry).expect("read registry"))
                .expect("parse registry");
        document["projects"][0]["rootIdentity"] = serde_json::Value::Null;
        fs::write(
            &registry,
            serde_json::to_vec_pretty(&document).expect("serialize legacy registry"),
        )
        .expect("write legacy registry");
        let error = inspect_registered_project(&registry, server_id, device_id)
            .expect_err("legacy registration must be rejected");
        assert!(error
            .to_string()
            .contains("predates native root identity checks"));
        fs::remove_dir_all(&root).expect("remove project root");
        fs::remove_dir_all(&registry_dir).expect("remove registry directory");
    }

    #[test]
    fn rejects_duplicate_roots_and_invalid_descriptors() {
        let (root, project) = fixture();
        let registry = root.join("data/local-projects.json");
        let (server_id, device_id, tenant_id) = ids();
        register_project(&registry, server_id, device_id, tenant_id, &project)
            .expect("first registration");
        let duplicate = register_project(
            &registry,
            "50000000-0000-4000-8000-000000000005",
            device_id,
            tenant_id,
            &project,
        );
        assert!(duplicate.is_err());
        assert!(register_project(&registry, "bad", device_id, tenant_id, &project).is_err());
        fs::remove_dir_all(root).expect("cleanup");
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlinked_registry_file_and_parent_directory() {
        use std::os::unix::fs::symlink;

        let (root, _project) = fixture();
        let real_registry = root.join("real-registry.json");
        fs::write(&real_registry, br#"{"schema_version":1,"projects":[]}"#).expect("registry file");
        let alias_registry = root.join("alias-registry.json");
        symlink(&real_registry, &alias_registry).expect("registry symlink");
        assert!(list_projects(&alias_registry).is_err());

        let real_directory = root.join("real-data");
        let alias_directory = root.join("alias-data");
        fs::create_dir_all(&real_directory).expect("real directory");
        symlink(&real_directory, &alias_directory).expect("directory symlink");
        assert!(list_projects(&alias_directory.join("local-projects.json")).is_err());

        fs::remove_dir_all(root).expect("cleanup");
    }

    #[test]
    fn refuses_to_replace_a_corrupt_registry() {
        let (root, project) = fixture();
        let registry = root.join("data/local-projects.json");
        fs::create_dir_all(registry.parent().expect("parent")).expect("data directory");
        fs::write(&registry, b"{broken").expect("corrupt registry");
        let (server_id, device_id, tenant_id) = ids();
        assert!(register_project(&registry, server_id, device_id, tenant_id, &project).is_err());
        assert_eq!(fs::read(&registry).expect("read"), b"{broken");
        fs::remove_dir_all(root).expect("cleanup");
    }
}
