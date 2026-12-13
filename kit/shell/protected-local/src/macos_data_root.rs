use std::error::Error;
#[cfg(not(feature = "macos-source-local-development"))]
use std::ffi::CString;
use std::fmt::{Display, Formatter};
use std::fs;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::{Component, Path, PathBuf};

#[cfg(not(feature = "macos-source-local-development"))]
const ACL_SEARCH_DIRECTORY: i32 = 1;
#[cfg(not(feature = "macos-source-local-development"))]
const ACL_PRODUCT_CONTROL_DIRECTORY: i32 = 2;
#[cfg(not(feature = "macos-source-local-development"))]
const ACL_DATA_DIRECTORY: i32 = 3;
#[cfg(not(feature = "macos-source-local-development"))]
const ACL_SELECTED_ROOT: i32 = 8;
#[cfg(not(feature = "macos-source-local-development"))]
const ACL_MODIFY_FILE: i32 = 4;
#[cfg(not(feature = "macos-source-local-development"))]
const ACL_SHARED_DIRECTORY: i32 = 6;
#[cfg(not(feature = "macos-source-local-development"))]
const ACL_SHARED_EXECUTABLE_DIRECTORY: i32 = 7;
#[cfg(all(test, not(feature = "macos-source-local-development")))]
const ACL_SHARED_FILE: i32 = 9;
#[cfg(all(test, not(feature = "macos-source-local-development")))]
const ACL_SHARED_EXECUTABLE_FILE: i32 = 10;
const PROFILE_BUFFER_BYTES: usize = 4096;

unsafe extern "C" {
    #[cfg(not(feature = "macos-source-local-development"))]
    fn nimi_macos_prepare_fixed_runtime_path_acl(path: *const libc::c_char, policy: i32) -> i32;
    #[cfg(not(feature = "macos-source-local-development"))]
    fn nimi_macos_prepare_fixed_runtime_subtree_acl(path: *const libc::c_char, policy: i32) -> i32;
    #[cfg(all(test, not(feature = "macos-source-local-development")))]
    fn nimi_macos_validate_fixed_runtime_path_acl(path: *const libc::c_char, policy: i32) -> i32;
    fn nimi_macos_copy_current_user_profile(output: *mut libc::c_char, output_size: usize) -> i32;
}

#[derive(Debug)]
pub struct FixedRuntimeDataRootError {
    stage: &'static str,
    detail: String,
}

impl FixedRuntimeDataRootError {
    fn new(stage: &'static str, detail: impl Into<String>) -> Self {
        Self {
            stage,
            detail: detail.into(),
        }
    }

    pub const fn stage(&self) -> &'static str {
        self.stage
    }
}

impl Display for FixedRuntimeDataRootError {
    fn fmt(&self, formatter: &mut Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}: {}", self.stage, self.detail)
    }
}

impl Error for FixedRuntimeDataRootError {}

pub(crate) fn normalized_absolute_non_root(
    path: &Path,
    stage: &'static str,
) -> Result<PathBuf, FixedRuntimeDataRootError> {
    if !path.is_absolute() {
        return Err(FixedRuntimeDataRootError::new(
            stage,
            "an absolute non-root path is required",
        ));
    }
    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            Component::RootDir | Component::Normal(_) => normalized.push(component),
            _ => {
                return Err(FixedRuntimeDataRootError::new(
                    stage,
                    "relative, parent, and platform-prefix components are forbidden",
                ));
            }
        }
    }
    if normalized == Path::new("/") || normalized.parent().is_none() {
        return Err(FixedRuntimeDataRootError::new(
            stage,
            "an absolute non-root path is required",
        ));
    }
    for (alias, canonical) in [
        (Path::new("/etc"), Path::new("/private/etc")),
        (Path::new("/tmp"), Path::new("/private/tmp")),
        (Path::new("/var"), Path::new("/private/var")),
    ] {
        if let Ok(suffix) = normalized.strip_prefix(alias) {
            normalized = canonical.join(suffix);
            break;
        }
    }
    Ok(normalized)
}

fn validate_directory_chain(
    path: &Path,
    allow_missing_tail: bool,
    stage: &'static str,
) -> Result<(), FixedRuntimeDataRootError> {
    let mut components = path.ancestors().collect::<Vec<_>>();
    components.reverse();
    let mut missing_tail = false;
    for component in components {
        if missing_tail {
            continue;
        }
        let metadata = match fs::symlink_metadata(component) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound && allow_missing_tail => {
                missing_tail = true;
                continue;
            }
            Err(error) => return Err(FixedRuntimeDataRootError::new(stage, error.to_string())),
        };
        if !metadata.is_dir() || metadata.file_type().is_symlink() {
            return Err(FixedRuntimeDataRootError::new(
                stage,
                "the path chain contains a symlink or non-directory component",
            ));
        }
    }
    Ok(())
}

#[cfg(not(feature = "macos-source-local-development"))]
fn path_c_string(path: &Path, stage: &'static str) -> Result<CString, FixedRuntimeDataRootError> {
    CString::new(path.as_os_str().as_bytes()).map_err(|_| {
        FixedRuntimeDataRootError::new(stage, "the path contains an embedded NUL byte")
    })
}

#[cfg(not(feature = "macos-source-local-development"))]
fn prepare_native_acl(
    path: &Path,
    policy: i32,
    stage: &'static str,
) -> Result<(), FixedRuntimeDataRootError> {
    let encoded = path_c_string(path, stage)?;
    // SAFETY: encoded is a live nul-terminated path and policy is one of the
    // closed native ACL policies defined above.
    let status = unsafe { nimi_macos_prepare_fixed_runtime_path_acl(encoded.as_ptr(), policy) };
    if status != 0 {
        return Err(FixedRuntimeDataRootError::new(
            stage,
            format!("native ACL preparation failed with status {status}"),
        ));
    }
    Ok(())
}

#[cfg(not(feature = "macos-source-local-development"))]
fn prepare_native_subtree_acl(
    path: &Path,
    policy: i32,
    stage: &'static str,
) -> Result<(), FixedRuntimeDataRootError> {
    let encoded = path_c_string(path, stage)?;
    // SAFETY: encoded is a live nul-terminated path and policy is one of the
    // closed shared directory ACL policies; the FD-pinned native walk skips symlinks.
    let status = unsafe { nimi_macos_prepare_fixed_runtime_subtree_acl(encoded.as_ptr(), policy) };
    if status != 0 {
        return Err(FixedRuntimeDataRootError::new(
            stage,
            format!("native subtree ACL preparation failed with status {status}"),
        ));
    }
    Ok(())
}

#[cfg(not(feature = "macos-source-local-development"))]
fn prepare_runtime_traversal(path: &Path) -> Result<(), FixedRuntimeDataRootError> {
    // SAFETY: geteuid is a read-only process identity query.
    let current_uid = unsafe { libc::geteuid() };
    if current_uid == 0 {
        return Err(FixedRuntimeDataRootError::new(
            "prepare-runtime-traversal",
            "the Desktop host must not run as root",
        ));
    }
    let mut ancestors = path.ancestors().skip(1).collect::<Vec<_>>();
    ancestors.reverse();
    for ancestor in ancestors {
        if ancestor == Path::new("/") {
            continue;
        }
        let metadata = fs::symlink_metadata(ancestor).map_err(|error| {
            FixedRuntimeDataRootError::new("prepare-runtime-traversal", error.to_string())
        })?;
        if !metadata.is_dir() || metadata.file_type().is_symlink() {
            return Err(FixedRuntimeDataRootError::new(
                "prepare-runtime-traversal",
                "a path ancestor is not a direct directory",
            ));
        }
        if metadata.uid() == current_uid {
            prepare_native_acl(ancestor, ACL_SEARCH_DIRECTORY, "prepare-runtime-traversal")?;
        } else if metadata.mode() & 0o001 == 0 {
            return Err(FixedRuntimeDataRootError::new(
                "prepare-runtime-traversal",
                "a non-owned path ancestor does not admit fixed-service traversal",
            ));
        }
    }
    Ok(())
}

#[cfg(not(feature = "macos-source-local-development"))]
fn prepare_directory(
    path: &Path,
    policy: i32,
    validation_stage: &'static str,
    creation_stage: &'static str,
    acl_stage: &'static str,
) -> Result<PathBuf, FixedRuntimeDataRootError> {
    let root = normalized_absolute_non_root(path, validation_stage)?;
    validate_directory_chain(&root, true, validation_stage)?;
    fs::create_dir_all(&root)
        .map_err(|error| FixedRuntimeDataRootError::new(creation_stage, error.to_string()))?;
    validate_directory_chain(&root, false, validation_stage)?;
    prepare_runtime_traversal(&root)?;
    prepare_native_acl(&root, policy, acl_stage)?;
    Ok(root)
}

/// Prepares a user-selected macOS data-plane root for the active Runtime
/// custody profile while preserving the directory's existing owner and sharing
/// policy. Production adds the fixed service account's modify ACE to existing
/// user-owned material too: parent inheritance covers only newly created items.
/// Source local development never requests a service-account ACL.
// @nimi-authority: rule.nimi.platform.product-lifecycle.p-cold-010a
pub fn prepare_fixed_runtime_data_root(path: &Path) -> Result<(), FixedRuntimeDataRootError> {
    #[cfg(feature = "macos-source-local-development")]
    {
        return prepare_source_local_development_data_root(path);
    }
    #[cfg(not(feature = "macos-source-local-development"))]
    {
        let root = normalized_absolute_non_root(path, "validate-selected-root")?;
        let profile = current_process_profile_root()?;
        let control = fixed_product_control_root(&profile);
        if control.starts_with(&root)
            || root.starts_with(&control)
            || root.starts_with(profile.join(".nimi"))
        {
            return Err(FixedRuntimeDataRootError::new(
                "validate-selected-root",
                "the selected data root must not overlap the user profile or fixed Product Control boundary",
            ));
        }
        prepare_directory(
            &root,
            ACL_SELECTED_ROOT,
            "validate-selected-root",
            "create-selected-root",
            "prepare-service-root-acl",
        )?;
        for relative in [
            "models",
            "environments",
            "dependencies",
            "apps",
            "apps/packages",
            "logs",
            "audit",
        ] {
            let directory = root.join(relative);
            validate_directory_chain(&directory, true, "validate-shared-directory")?;
            fs::create_dir_all(&directory).map_err(|error| {
                FixedRuntimeDataRootError::new("create-shared-directory", error.to_string())
            })?;
            let policy = match relative {
                "apps" => ACL_SELECTED_ROOT,
                "models" | "apps/packages" => ACL_SHARED_DIRECTORY,
                "environments" | "dependencies" => ACL_SHARED_EXECUTABLE_DIRECTORY,
                _ => ACL_DATA_DIRECTORY,
            };
            let metadata = fs::symlink_metadata(&directory).map_err(|error| {
                FixedRuntimeDataRootError::new("prepare-shared-directory", error.to_string())
            })?;
            // Another Runtime may own this root. Selection still independently
            // checks access under the actual fixed service identity.
            // APFS ACL inheritance only applies to newly created items, so
            // models/, apps/packages/, environments/, and dependencies/
            // recursively apply their shared directory and regular-file ACEs
            // to existing user-owned subtrees through an FD-pinned walk that
            // skips symlinks.
            if matches!(
                policy,
                ACL_SHARED_DIRECTORY | ACL_SHARED_EXECUTABLE_DIRECTORY
            ) {
                prepare_native_subtree_acl(&directory, policy, "prepare-shared-directory")?;
            } else if metadata.uid() == unsafe { libc::geteuid() } {
                prepare_native_acl(&directory, policy, "prepare-shared-directory")?;
            }
        }
        // If a prior source Runtime run created `<dataRoot>/dev` with mode 0700,
        // relax only the intermediate container so `_nimiruntime` can Lstat
        // `<dataRoot>/dev/local` and `<dataRoot>/dev/official` without EACCES
        // while leaf slot directories remain private (0700, empty ACL).
        prepare_existing_dev_container_for_fixed_runtime(&root)?;
        Ok(())
    }
}

#[cfg(not(feature = "macos-source-local-development"))]
fn prepare_existing_dev_container_for_fixed_runtime(
    root: &Path,
) -> Result<(), FixedRuntimeDataRootError> {
    let dev_dir = root.join("dev");
    let metadata = match fs::symlink_metadata(&dev_dir) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => {
            return Err(FixedRuntimeDataRootError::new(
                "prepare-dev-container",
                error.to_string(),
            ));
        }
    };
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err(FixedRuntimeDataRootError::new(
            "prepare-dev-container",
            "dev container is not a direct directory",
        ));
    }
    if metadata.uid() == unsafe { libc::geteuid() } {
        let mode = metadata.mode() & 0o777;
        let desired = mode | 0o755;
        if mode & 0o005 != 0o005 {
            fs::set_permissions(&dev_dir, fs::Permissions::from_mode(desired)).map_err(
                |error| FixedRuntimeDataRootError::new("prepare-dev-container", error.to_string()),
            )?;
        }
        if desired & 0o022 == 0 {
            prepare_native_acl(&dev_dir, ACL_SEARCH_DIRECTORY, "prepare-dev-container")?;
        }
    }
    Ok(())
}

#[cfg(feature = "macos-source-local-development")]
fn prepare_source_local_development_data_root(
    path: &Path,
) -> Result<(), FixedRuntimeDataRootError> {
    use std::os::unix::fs::DirBuilderExt;

    let root = normalized_absolute_non_root(path, "validate-selected-root")?;
    let profile = current_process_profile_root()?;
    let source_state = profile
        .join("Library")
        .join("Application Support")
        .join("Nimi")
        .join("RuntimeLocalDevelopment");
    if root == profile
        || root.starts_with(profile.join(".nimi"))
        || root == source_state
        || root.starts_with(source_state.join(".nimi"))
    {
        return Err(FixedRuntimeDataRootError::new(
            "validate-selected-root",
            "the selected data root must not overlap Product Control or the source Runtime state root",
        ));
    }
    validate_directory_chain(&root, true, "validate-selected-root")?;
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true).mode(0o700);
    builder.create(&root).map_err(|error| {
        FixedRuntimeDataRootError::new("create-selected-root", error.to_string())
    })?;
    validate_directory_chain(&root, false, "validate-selected-root")?;

    // SAFETY: identity queries are read-only and bind this preparation to the
    // exact non-root Desktop user that also runs the source Runtime.
    let uid = unsafe { libc::geteuid() };
    if uid == 0 || unsafe { libc::getuid() } != uid {
        return Err(FixedRuntimeDataRootError::new(
            "validate-selected-root",
            "source local development requires one non-root current user",
        ));
    }
    let dev_dir = root.join("dev");
    if let Ok(metadata) = fs::symlink_metadata(&dev_dir) {
        if metadata.is_dir() && !metadata.file_type().is_symlink() && metadata.uid() == uid {
            let mode = metadata.mode() & 0o777;
            if mode & 0o005 != 0o005 {
                fs::set_permissions(&dev_dir, fs::Permissions::from_mode(mode | 0o755)).map_err(
                    |error| {
                        FixedRuntimeDataRootError::new("prepare-dev-container", error.to_string())
                    },
                )?;
            }
        }
    }
    Ok(())
}

fn current_process_profile_root() -> Result<PathBuf, FixedRuntimeDataRootError> {
    let mut buffer = vec![0u8; PROFILE_BUFFER_BYTES];
    // SAFETY: buffer is writable for the supplied byte count and the native
    // function always nul-terminates a successful result.
    let status = unsafe {
        nimi_macos_copy_current_user_profile(
            buffer.as_mut_ptr().cast::<libc::c_char>(),
            buffer.len(),
        )
    };
    if status != 0 {
        return Err(FixedRuntimeDataRootError::new(
            "resolve-interactive-user-profile",
            format!("native profile lookup failed with status {status}"),
        ));
    }
    let end = buffer.iter().position(|byte| *byte == 0).ok_or_else(|| {
        FixedRuntimeDataRootError::new(
            "resolve-interactive-user-profile",
            "the native profile path was not terminated",
        )
    })?;
    if end == 0 {
        return Err(FixedRuntimeDataRootError::new(
            "resolve-interactive-user-profile",
            "the native profile path was empty",
        ));
    }
    let profile = PathBuf::from(std::ffi::OsStr::from_bytes(&buffer[..end]));
    normalized_absolute_non_root(&profile, "resolve-interactive-user-profile")
}

#[cfg(not(feature = "macos-source-local-development"))]
fn prepare_existing_product_control_record(
    record_path: &Path,
) -> Result<(), FixedRuntimeDataRootError> {
    let metadata = match fs::symlink_metadata(record_path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => {
            return Err(FixedRuntimeDataRootError::new(
                "inspect-product-control-record",
                error.to_string(),
            ));
        }
    };
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err(FixedRuntimeDataRootError::new(
            "inspect-product-control-record",
            "nimi.json is not an admitted-owner regular file",
        ));
    }
    prepare_native_acl(
        record_path,
        ACL_MODIFY_FILE,
        "prepare-product-control-record-acl",
    )
}

#[cfg(not(feature = "macos-source-local-development"))]
fn fixed_product_control_root(profile: &Path) -> PathBuf {
    profile.join(".nimi")
}

#[cfg(not(feature = "macos-source-local-development"))]
fn prepare_fixed_runtime_product_control_root_at(
    profile_root: &Path,
) -> Result<(), FixedRuntimeDataRootError> {
    let profile = normalized_absolute_non_root(profile_root, "validate-product-control-profile")?;
    validate_directory_chain(&profile, false, "validate-product-control-profile")?;
    prepare_native_acl(
        &profile,
        ACL_SEARCH_DIRECTORY,
        "prepare-product-control-profile-acl",
    )?;
    let control = fixed_product_control_root(&profile);
    let product_control_root = prepare_directory(
        &control,
        ACL_PRODUCT_CONTROL_DIRECTORY,
        "validate-product-control-root",
        "create-product-control-root",
        "prepare-product-control-root-acl",
    )?;
    prepare_existing_product_control_record(&product_control_root.join("nimi.json"))
}

/// Prepares the selected fixed build’s per-user Product Control directory before
/// the isolated Runtime is contacted. The host does not parse or interpret the
/// canonical record; data-root preparation remains bound to the real selection
/// request.
#[cfg(not(feature = "macos-source-local-development"))]
pub(crate) fn prepare_fixed_runtime_product_control_root() -> Result<(), FixedRuntimeDataRootError>
{
    prepare_fixed_runtime_product_control_root_at(&current_process_profile_root()?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{symlink, MetadataExt, PermissionsExt};
    use std::time::{SystemTime, UNIX_EPOCH};

    fn fixture(name: &str) -> PathBuf {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system time")
            .as_nanos();
        let temp = PathBuf::from("/private/tmp").join(format!(
            "nimi-macos-data-root-{name}-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&temp).expect("create fixture");
        temp
    }

    #[cfg(not(feature = "macos-source-local-development"))]
    fn validate_native_acl(path: &Path, policy: i32) {
        let encoded = path_c_string(path, "test-path").expect("encode fixture path");
        // SAFETY: encoded is a live nul-terminated fixture path and policy is
        // one of the closed native values.
        let status =
            unsafe { nimi_macos_validate_fixed_runtime_path_acl(encoded.as_ptr(), policy) };
        assert_eq!(status, 0, "native ACL validation status");
    }

    #[cfg(not(feature = "macos-source-local-development"))]
    #[test]
    #[ignore = "requires the installed fixed Runtime service identity"]
    fn product_control_checks_acl_without_reading_record() {
        let root = fixture("control-record");
        let control = root.join(".nimi");
        fs::create_dir(&control).unwrap();
        let record = control.join("nimi.json");
        fs::write(&record, b"private").unwrap();
        prepare_existing_product_control_record(&record).expect("grant the Runtime its record ACL");

        // Reproduce the Host's lack of read access without changing the fixture's owner.
        fs::set_permissions(&record, fs::Permissions::from_mode(0o000)).unwrap();
        let assert_unreadable = || {
            assert_eq!(fs::metadata(&record).unwrap().mode() & 0o777, 0);
            assert_eq!(
                fs::File::open(&record).unwrap_err().kind(),
                std::io::ErrorKind::PermissionDenied
            );
        };
        assert_unreadable();
        prepare_existing_product_control_record(&record).expect("accept the existing Runtime ACL");
        validate_native_acl(&record, ACL_MODIFY_FILE);
        assert_unreadable();

        let linked = root.join("linked");
        symlink(&control, &linked).unwrap();
        prepare_existing_product_control_record(&linked.join("nimi.json"))
            .expect_err("a symlink ancestor must not reach the valid ACL");

        fs::remove_file(&record).unwrap();
        fs::write(&record, b"unprepared").unwrap();
        fs::set_permissions(&record, fs::Permissions::from_mode(0o000)).unwrap();
        prepare_existing_product_control_record(&record)
            .expect_err("an unreadable file without the Runtime ACL must fail");
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(not(feature = "macos-source-local-development"))]
    #[test]
    #[ignore = "requires the installed fixed Runtime service identity"]
    fn selection_prepares_shared_boundaries_and_preserves_preexisting_material() {
        let fixture_root = fixture("existing-tree");
        let selected = fixture_root.join("selected");
        let nested = selected.join("models").join("existing");
        fs::create_dir_all(&nested).expect("create preseeded tree");
        let material = nested.join("model.bin");
        fs::write(&material, b"existing-model-material").expect("write existing material");
        fs::set_permissions(&material, fs::Permissions::from_mode(0o664))
            .expect("retain shared file mode");
        let outside = fixture_root.join("outside.bin");
        fs::write(&outside, b"outside").expect("write outside link target");
        symlink(&outside, selected.join("linked-file")).expect("link outside selected tree");
        let owner = fs::symlink_metadata(&material)
            .expect("material metadata")
            .uid();

        let legacy_dev = selected.join("dev");
        let legacy_slot = legacy_dev.join("local");
        fs::create_dir_all(&legacy_slot).expect("create legacy dev slot");
        fs::set_permissions(&legacy_dev, fs::Permissions::from_mode(0o700))
            .expect("apply legacy 0700 mode to dev container");
        fs::set_permissions(&legacy_slot, fs::Permissions::from_mode(0o700))
            .expect("apply private 0700 mode to dev/local");

        let preexisting_pkg_dir = selected.join("apps/packages/preexisting");
        fs::create_dir_all(&preexisting_pkg_dir).expect("create preexisting app package subtree");
        let preexisting_pkg_file = preexisting_pkg_dir.join("bundle.js");
        fs::write(&preexisting_pkg_file, b"export default {};\n")
            .expect("write preexisting app package file");
        fs::set_permissions(&preexisting_pkg_file, fs::Permissions::from_mode(0o600))
            .expect("apply owner-only mode to preexisting app package file");
        symlink(&outside, selected.join("models/linked-outside.bin"))
            .expect("link outside file inside models");

        let preexisting_env = selected.join("environments/preexisting/llama/b12823");
        let preexisting_dep = selected.join("dependencies/preexisting/python/3.12");
        fs::create_dir_all(&preexisting_env).expect("create preexisting environment subtree");
        fs::create_dir_all(&preexisting_dep).expect("create preexisting dependency subtree");
        let preexisting_env_bin = preexisting_env.join("llama-server");
        fs::write(&preexisting_env_bin, b"#!/bin/sh\n")
            .expect("write preexisting environment binary");
        fs::set_permissions(&preexisting_env_bin, fs::Permissions::from_mode(0o700))
            .expect("apply owner-only executable mode to preexisting environment binary");
        let preexisting_dep_bin = preexisting_dep.join("python3");
        fs::write(&preexisting_dep_bin, b"#!/bin/sh\n")
            .expect("write preexisting dependency binary");
        fs::set_permissions(&preexisting_dep_bin, fs::Permissions::from_mode(0o700))
            .expect("apply owner-only executable mode to preexisting dependency binary");
        let outside_dir = fixture_root.join("outside-env-dir");
        fs::create_dir_all(&outside_dir).expect("create outside symlink target dir");
        symlink(&outside_dir, selected.join("environments/linked-dir"))
            .expect("link outside directory inside environments");

        prepare_fixed_runtime_data_root(&selected).expect("prepare preseeded tree");
        prepare_fixed_runtime_data_root(&selected).expect("repeat without duplicate service ACEs");
        assert_eq!(
            fs::symlink_metadata(&legacy_dev)
                .expect("dev container metadata")
                .mode()
                & 0o777,
            0o755
        );
        validate_native_acl(&legacy_dev, ACL_SEARCH_DIRECTORY);
        assert_eq!(
            fs::symlink_metadata(&legacy_slot)
                .expect("dev/local metadata")
                .mode()
                & 0o777,
            0o700
        );
        validate_native_acl(&selected, ACL_SELECTED_ROOT);
        for relative in ["logs", "audit"] {
            validate_native_acl(&selected.join(relative), ACL_DATA_DIRECTORY);
        }
        for directory in [
            &selected.join("models"),
            &nested,
            &selected.join("apps/packages"),
            &preexisting_pkg_dir,
        ] {
            validate_native_acl(directory, ACL_SHARED_DIRECTORY);
        }
        for file in [&material, &preexisting_pkg_file] {
            validate_native_acl(file, ACL_SHARED_FILE);
            let encoded_file = path_c_string(file, "test-path").unwrap();
            // SAFETY: the operand is a fixture file with a live C path.
            assert_ne!(unsafe { libc::access(encoded_file.as_ptr(), libc::X_OK) }, 0);
        }
        let encoded_outside_file = path_c_string(&outside, "test-path").unwrap();
        // SAFETY: encoded_outside_file is a live nul-terminated fixture path.
        assert_ne!(
            unsafe {
                nimi_macos_validate_fixed_runtime_path_acl(
                    encoded_outside_file.as_ptr(),
                    ACL_SHARED_FILE,
                )
            },
            0,
            "symlinked regular file outside models/ must never receive ACL mutations"
        );
        for directory in [
            &selected.join("environments"),
            &selected.join("dependencies"),
            &selected.join("environments/preexisting"),
            &preexisting_env,
            &selected.join("dependencies/preexisting"),
            &preexisting_dep,
        ] {
            validate_native_acl(directory, ACL_SHARED_EXECUTABLE_DIRECTORY);
        }
        for file in [&preexisting_env_bin, &preexisting_dep_bin] {
            validate_native_acl(file, ACL_SHARED_EXECUTABLE_FILE);
        }
        let encoded_outside_dir = path_c_string(&outside_dir, "test-path").unwrap();
        // SAFETY: encoded_outside_dir is a live nul-terminated fixture path.
        assert_ne!(
            unsafe {
                nimi_macos_validate_fixed_runtime_path_acl(
                    encoded_outside_dir.as_ptr(),
                    ACL_SHARED_EXECUTABLE_DIRECTORY,
                )
            },
            0,
            "symlinked directory outside environments/ must never receive ACL mutations"
        );
        let env_nested = selected.join("environments/llama/b12823");
        fs::create_dir_all(&env_nested).expect("create engine directory after root preparation");
        validate_native_acl(&env_nested, ACL_SHARED_EXECUTABLE_DIRECTORY);
        let engine_bin = env_nested.join("llama-server");
        fs::write(&engine_bin, b"#!/bin/sh\n").expect("write inherited engine binary");
        fs::set_permissions(&engine_bin, fs::Permissions::from_mode(0o755))
            .expect("apply executable mode");
        let encoded_bin = path_c_string(&engine_bin, "test-path").unwrap();
        // SAFETY: the operand is a fixture file with a live C path.
        assert_eq!(unsafe { libc::access(encoded_bin.as_ptr(), libc::X_OK) }, 0);
        let first = selected.join("models/new-publisher");
        let second = first.join("model-view");
        fs::create_dir_all(&second).expect("create model directories after root preparation");
        validate_native_acl(&first, ACL_SHARED_DIRECTORY);
        validate_native_acl(&second, ACL_SHARED_DIRECTORY);
        let inherited = second.join("asset.manifest.json");
        fs::write(&inherited, b"data").expect("write inherited file");
        fs::set_permissions(&inherited, fs::Permissions::from_mode(0o600))
            .expect("apply the installed service file mode");
        let encoded = path_c_string(&inherited, "test-path").unwrap();
        // SAFETY: the operand is a fixture file with a live C path.
        assert_ne!(unsafe { libc::access(encoded.as_ptr(), libc::X_OK) }, 0);
        let metadata = fs::symlink_metadata(&material).expect("prepared material metadata");
        assert_eq!(metadata.uid(), owner);
        assert_eq!(metadata.mode() & 0o777, 0o664);
        assert_eq!(
            fs::read(&material).expect("read material"),
            b"existing-model-material"
        );
        assert_eq!(fs::read(&outside).expect("read outside"), b"outside");
        fs::remove_dir_all(&fixture_root).expect("remove fixture");
    }

    #[test]
    fn relative_root_and_symlink_ancestor_fail_before_acl_mutation() {
        let relative = prepare_fixed_runtime_data_root(Path::new("relative"))
            .expect_err("relative root must fail");
        assert_eq!(relative.stage(), "validate-selected-root");

        let root = fixture("symlink");
        let target = root.join("target");
        let link = root.join("link");
        fs::create_dir(&target).expect("create target");
        symlink(&target, &link).expect("create symlink");
        let result = prepare_fixed_runtime_data_root(&link.join("selected"))
            .expect_err("symlink ancestor must fail");
        assert_eq!(result.stage(), "validate-selected-root");
        assert!(!target.join("selected").exists());
        fs::remove_dir_all(&root).expect("remove fixture");
    }

    #[test]
    fn fixed_system_aliases_are_normalized_and_control_boundaries_are_rejected() {
        assert_eq!(
            normalized_absolute_non_root(
                Path::new("/var/folders/nimi"),
                "normalize-fixed-system-alias"
            )
            .expect("normalize fixed /var alias"),
            PathBuf::from("/private/var/folders/nimi")
        );

        let profile = current_process_profile_root().expect("resolve current profile");
        for selected in [
            profile.clone(),
            profile.join(".nimi"),
            profile.join(".nimi/data"),
        ] {
            let error = prepare_fixed_runtime_data_root(&selected)
                .expect_err("profile and Product Control boundaries must be rejected");
            assert_eq!(error.stage(), "validate-selected-root");
        }
    }

    #[cfg(feature = "macos-source-local-development")]
    #[test]
    fn source_selected_root_preserves_user_selected_sharing_mode() {
        let root = fixture("source-selected");
        let selected = root.join("selected");
        fs::create_dir(&selected).expect("create selected root");
        fs::set_permissions(&selected, fs::Permissions::from_mode(0o700))
            .expect("make selected root owner-only");

        prepare_fixed_runtime_data_root(&selected).expect("prepare source selected root");
        let metadata = fs::symlink_metadata(&selected).expect("selected metadata");
        // SAFETY: geteuid is a read-only identity query.
        assert_eq!(metadata.uid(), unsafe { libc::geteuid() });
        assert_eq!(metadata.mode() & 0o777, 0o700);

        fs::set_permissions(&selected, fs::Permissions::from_mode(0o755))
            .expect("admit owner-writable readable selected root");
        prepare_fixed_runtime_data_root(&selected)
            .expect("owner-writable source selected root must remain admitted");
        assert_eq!(
            fs::symlink_metadata(&selected)
                .expect("selected metadata after readable mode admission")
                .mode()
                & 0o777,
            0o755
        );

        fs::set_permissions(&selected, fs::Permissions::from_mode(0o775))
            .expect("make selected root group-writable");
        prepare_fixed_runtime_data_root(&selected)
            .expect("group-writable source selected root must remain admitted");
        assert_eq!(
            fs::symlink_metadata(&selected)
                .expect("selected metadata after shared-mode admission")
                .mode()
                & 0o777,
            0o775
        );
        let legacy_dev = selected.join("dev");
        let legacy_slot = legacy_dev.join("local");
        fs::create_dir_all(&legacy_slot).expect("create legacy dev slot");
        fs::set_permissions(&legacy_dev, fs::Permissions::from_mode(0o700))
            .expect("simulate legacy 0700 dev container");
        fs::set_permissions(&legacy_slot, fs::Permissions::from_mode(0o700))
            .expect("keep dev/local private");
        prepare_fixed_runtime_data_root(&selected)
            .expect("source root preparation must relax legacy 0700 dev container");
        assert_eq!(
            fs::symlink_metadata(&legacy_dev)
                .expect("dev container metadata")
                .mode()
                & 0o777,
            0o755
        );
        assert_eq!(
            fs::symlink_metadata(&legacy_slot)
                .expect("dev/local metadata")
                .mode()
                & 0o777,
            0o700
        );
        fs::remove_dir_all(&root).expect("remove fixture");
    }
}
