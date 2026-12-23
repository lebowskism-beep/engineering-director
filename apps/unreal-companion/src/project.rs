use serde_json::Value;
use std::fs::{self, File};
use std::io::Read;
use std::path::Path;

const MAX_UPROJECT_BYTES: u64 = 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalUnrealProjectMetadata {
    pub display_name: String,
    pub file_version: Option<u64>,
    pub engine_association: Option<String>,
    pub module_names: Vec<String>,
    pub plugin_names: Vec<String>,
}

/// Inspect only the selected .uproject descriptor. The filesystem path is never returned.
pub fn inspect_uproject(path: &Path) -> Result<LocalUnrealProjectMetadata, String> {
    reject_symlink_project_entries(path)?;
    if !path
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case("uproject"))
    {
        return Err("Select an Unreal .uproject descriptor.".to_owned());
    }

    let canonical_path = fs::canonicalize(path)
        .map_err(|_| "The selected Unreal project descriptor is unavailable.".to_owned())?;
    let metadata = fs::symlink_metadata(&canonical_path)
        .map_err(|_| "The selected Unreal project descriptor is unavailable.".to_owned())?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err("The selected Unreal project descriptor must be a regular file.".to_owned());
    }
    if metadata.len() > MAX_UPROJECT_BYTES {
        return Err("The Unreal project descriptor exceeds the 1 MiB inspection limit.".to_owned());
    }

    let file = File::open(&canonical_path)
        .map_err(|_| "The selected Unreal project descriptor could not be opened.".to_owned())?;
    let opened_metadata = file
        .metadata()
        .map_err(|_| "The selected Unreal project descriptor could not be inspected.".to_owned())?;
    if !opened_metadata.is_file() || opened_metadata.len() > MAX_UPROJECT_BYTES {
        return Err(
            "The selected Unreal project descriptor is not a bounded regular file.".to_owned(),
        );
    }

    let mut bytes = Vec::with_capacity(opened_metadata.len() as usize);
    file.take(MAX_UPROJECT_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "The selected Unreal project descriptor could not be read.".to_owned())?;
    if bytes.len() as u64 > MAX_UPROJECT_BYTES {
        return Err("The Unreal project descriptor exceeds the 1 MiB inspection limit.".to_owned());
    }

    let descriptor: Value = serde_json::from_slice(&bytes)
        .map_err(|_| "The selected .uproject descriptor is not valid JSON.".to_owned())?;
    let object = descriptor.as_object().ok_or_else(|| {
        "The selected .uproject descriptor must contain a JSON object.".to_owned()
    })?;
    if object
        .get("FileVersion")
        .is_some_and(|version| !version.as_u64().is_some_and(|value| value > 0))
    {
        return Err("The .uproject descriptor has an invalid FileVersion.".to_owned());
    }
    if object
        .get("Modules")
        .is_some_and(|modules| !modules.is_array())
    {
        return Err("The .uproject Modules field must be an array.".to_owned());
    }
    if object
        .get("Plugins")
        .is_some_and(|plugins| !plugins.is_array())
    {
        return Err("The .uproject Plugins field must be an array.".to_owned());
    }

    let file_version = object.get("FileVersion").and_then(Value::as_u64);
    let engine_association = match object.get("EngineAssociation") {
        None | Some(Value::Null) => None,
        Some(Value::String(value)) if value.trim().is_empty() => None,
        Some(Value::String(value))
            if value.trim() == value
                && value.len() <= 128
                && !value.chars().any(char::is_control) =>
        {
            Some(value.clone())
        }
        Some(_) => return Err("The .uproject EngineAssociation field is invalid.".to_owned()),
    };
    let module_names = parse_descriptor_names(object.get("Modules"), "module")?;
    let plugin_names = parse_descriptor_names(object.get("Plugins"), "plugin")?;

    let display_name = canonical_path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .ok_or_else(|| "The Unreal project filename is not valid Unicode.".to_owned())?
        .to_owned();
    if display_name.trim() != display_name
        || display_name.is_empty()
        || display_name.len() > 160
        || display_name.chars().any(char::is_control)
    {
        return Err("The Unreal project filename is not a valid display name.".to_owned());
    }

    Ok(LocalUnrealProjectMetadata {
        display_name,
        file_version,
        engine_association,
        module_names,
        plugin_names,
    })
}

fn parse_descriptor_names(value: Option<&Value>, label: &str) -> Result<Vec<String>, String> {
    let Some(value) = value else {
        return Ok(Vec::new());
    };
    let entries = value
        .as_array()
        .ok_or_else(|| format!("The .uproject {label} list is invalid."))?;
    if entries.len() > 64 {
        return Err(format!(
            "The .uproject {label} list exceeds its entry limit."
        ));
    }
    let mut names = Vec::with_capacity(entries.len());
    for entry in entries {
        let object = entry
            .as_object()
            .ok_or_else(|| format!("A .uproject {label} entry is invalid."))?;
        let name = object
            .get("Name")
            .and_then(Value::as_str)
            .ok_or_else(|| format!("A .uproject {label} entry has no valid name."))?;
        if name.trim() != name
            || name.is_empty()
            || name.len() > 80
            || !name
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.'))
        {
            return Err(format!("A .uproject {label} name is invalid."));
        }
        names.push(name.to_owned());
    }
    names.sort_unstable();
    names.dedup();
    Ok(names)
}

fn reject_symlink_project_entries(path: &Path) -> Result<(), String> {
    let absolute = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .map_err(|_| "The current directory is unavailable.".to_owned())?
            .join(path)
    };
    let descriptor_metadata = fs::symlink_metadata(&absolute)
        .map_err(|_| "The selected Unreal project descriptor is unavailable.".to_owned())?;
    if !descriptor_metadata.is_file() || descriptor_metadata.file_type().is_symlink() {
        return Err("The selected Unreal project descriptor must be a regular file.".to_owned());
    }

    let root = absolute
        .parent()
        .ok_or_else(|| "The selected Unreal project has no root directory.".to_owned())?;
    let root_metadata = fs::symlink_metadata(root)
        .map_err(|_| "The selected Unreal project root is unavailable.".to_owned())?;
    if !root_metadata.is_dir() || root_metadata.file_type().is_symlink() {
        return Err("The selected Unreal project root must be a real directory.".to_owned());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;
    use uuid::Uuid;

    fn temp_project_path(extension: &str) -> PathBuf {
        fs::canonicalize(std::env::temp_dir())
            .expect("canonical temp directory")
            .join(format!("ed-unreal-project-{}", Uuid::new_v4()))
            .join(format!("SampleGame.{extension}"))
    }

    #[test]
    fn inspects_a_valid_project_descriptor_without_returning_its_path() {
        let path = temp_project_path("uproject");
        fs::create_dir_all(path.parent().expect("parent")).expect("directory");
        fs::write(&path, br#"{"FileVersion":3,"Modules":[],"Plugins":[]}"#).expect("descriptor");

        let result = inspect_uproject(&path).expect("project metadata");
        assert_eq!(
            result,
            LocalUnrealProjectMetadata {
                display_name: "SampleGame".to_owned(),
                file_version: Some(3),
                engine_association: None,
                module_names: Vec::new(),
                plugin_names: Vec::new(),
            }
        );

        fs::remove_dir_all(path.parent().expect("parent")).expect("cleanup");
    }

    #[test]
    fn extracts_bounded_engine_module_and_plugin_metadata() {
        let path = temp_project_path("uproject");
        fs::create_dir_all(path.parent().expect("parent")).expect("directory");
        fs::write(
            &path,
            br#"{"FileVersion":3,"EngineAssociation":"5.4","Modules":[{"Name":"Zeta"},{"Name":"Alpha"}],"Plugins":[{"Name":"ModelingTools"},{"Name":"Niagara"}]}"#,
        ).expect("descriptor");

        let result = inspect_uproject(&path).expect("metadata");
        assert_eq!(result.file_version, Some(3));
        assert_eq!(result.engine_association.as_deref(), Some("5.4"));
        assert_eq!(result.module_names, vec!["Alpha", "Zeta"]);
        assert_eq!(result.plugin_names, vec!["ModelingTools", "Niagara"]);

        fs::remove_dir_all(path.parent().expect("parent")).expect("cleanup");
    }

    #[test]
    fn rejects_malformed_module_and_plugin_names() {
        for descriptor in [
            br#"{"Modules":[{"Name":"../escape"}]}"#.as_slice(),
            br#"{"Plugins":[{"Name":"Bad Plugin"}]}"#.as_slice(),
            br#"{"EngineAssociation":" invalid "}"#.as_slice(),
        ] {
            let path = temp_project_path("uproject");
            fs::create_dir_all(path.parent().expect("parent")).expect("directory");
            fs::write(&path, descriptor).expect("descriptor");
            assert!(inspect_uproject(&path).is_err());
            fs::remove_dir_all(path.parent().expect("parent")).expect("cleanup");
        }
    }

    #[test]
    fn rejects_invalid_descriptors_extensions_and_oversized_files() {
        let invalid = temp_project_path("uproject");
        fs::create_dir_all(invalid.parent().expect("parent")).expect("directory");
        fs::write(&invalid, b"not json").expect("descriptor");
        assert!(inspect_uproject(&invalid).is_err());

        let wrong_extension = invalid.with_extension("txt");
        fs::write(&wrong_extension, b"{}").expect("file");
        assert!(inspect_uproject(&wrong_extension).is_err());

        let oversized = invalid.with_file_name("Large.uproject");
        fs::write(&oversized, vec![b' '; (MAX_UPROJECT_BYTES + 1) as usize])
            .expect("large descriptor");
        assert!(inspect_uproject(&oversized).is_err());

        fs::remove_dir_all(invalid.parent().expect("parent")).expect("cleanup");
    }

    #[cfg(unix)]
    #[test]
    fn rejects_a_symlinked_project_root_but_allows_symlinked_ancestor_paths() {
        use std::os::unix::fs::symlink;

        let real = temp_project_path("uproject");
        fs::create_dir_all(real.parent().expect("parent")).expect("directory");
        fs::write(&real, br#"{"FileVersion":3}"#).expect("descriptor");
        let alias_root = real
            .parent()
            .expect("parent")
            .with_file_name(format!("ed-unreal-project-alias-{}", Uuid::new_v4()));
        symlink(real.parent().expect("parent"), &alias_root).expect("root symlink");
        assert!(inspect_uproject(&alias_root.join("SampleGame.uproject")).is_err());
        fs::remove_file(&alias_root).expect("remove root symlink");

        let ancestor_alias = real
            .parent()
            .expect("parent")
            .parent()
            .expect("ancestor")
            .join(format!("ed-unreal-ancestor-alias-{}", Uuid::new_v4()));
        symlink(
            real.parent().expect("parent").parent().expect("ancestor"),
            &ancestor_alias,
        )
        .expect("ancestor symlink");
        let ancestor_path = ancestor_alias
            .join(
                real.parent()
                    .expect("parent")
                    .file_name()
                    .expect("root name"),
            )
            .join("SampleGame.uproject");
        assert!(inspect_uproject(&ancestor_path).is_ok());

        fs::remove_file(&ancestor_alias).expect("remove ancestor symlink");
        fs::remove_dir_all(real.parent().expect("parent")).expect("cleanup");
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlinked_project_descriptors() {
        use std::os::unix::fs::symlink;

        let real = temp_project_path("uproject");
        fs::create_dir_all(real.parent().expect("parent")).expect("directory");
        fs::write(&real, br#"{"FileVersion":3}"#).expect("descriptor");
        let alias = real.with_file_name("Alias.uproject");
        symlink(&real, &alias).expect("symlink");

        assert!(inspect_uproject(&alias).is_err());
        fs::remove_dir_all(real.parent().expect("parent")).expect("cleanup");
    }
}
