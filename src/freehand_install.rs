//! Install the Freehand skill and the standalone entry point to the shared graph engine.
use super::*;
use crate::cli::GraphAction;
use clap::ValueEnum;
use std::process::ExitStatus;

const FREEHAND_MANIFEST: &str = "freehand-install.json";
const BRIDGE: &str = include_str!("../freehand/bridge.ts");
const ROLES_MODULE: &str = include_str!("../omp/roles.ts");
const FREEHAND_SKILL: &str = include_str!("../freehand/SKILL.md");

fn freehand_home() -> Result<PathBuf, CliError> {
    let path = env::var_os("FREEHAND_HOME")
        .filter(|path| !path.is_empty())
        .map(PathBuf::from)
        .unwrap_or(home()?.join(".freehand"));
    Ok(std::path::absolute(path)?)
}

fn paths(state: &Path, user: &Path) -> [PathBuf; 6] {
    let runtime = state.join("freehand-bridge");
    [
        runtime.join("workflow.ts"),
        runtime.join("roles.ts"),
        runtime.join("tesselate.ts"),
        runtime.join("bridge.ts"),
        runtime.join("config.json"),
        user.join("skills/tesselate-workflow/SKILL.md"),
    ]
}

fn manifest(state: &Path) -> Result<Option<Manifest>, CliError> {
    existing_file(&state.join(FREEHAND_MANIFEST))?
        .map(|data| serde_json::from_slice(&data).map_err(Into::into))
        .transpose()
}

/// A prior install may predate `roles.ts`; its files are still owned by path.
fn legacy_paths(state: &Path, user: &Path) -> Vec<PathBuf> {
    paths(state, user)
        .into_iter()
        .filter(|path| path.file_name().is_some_and(|name| name != "roles.ts"))
        .collect()
}

fn check_targets(state: &Path, prior: &Manifest, user: &Path) -> Result<(), CliError> {
    let paths = paths(state, user);
    let legacy = legacy_paths(state, user);
    let matches = (prior.files.len() == paths.len() && manifest_matches(prior, user, &paths))
        || (prior.files.len() == legacy.len() && manifest_matches(prior, user, &legacy));
    if !matches {
        return Err(CoreError::Invalid(
            "Freehand installation belongs to a different home or has unexpected paths".into(),
        )
        .into());
    }
    Ok(())
}

fn prior_owned(prior: &Manifest, path: &Path) -> bool {
    prior.files.iter().find(|file| file.path == path).is_some_and(|file| {
        existing_file(path).ok().flatten().is_some_and(|bytes| owned(file, &bytes))
    })
}

fn owned(file: &OwnedFile, bytes: &[u8]) -> bool {
    let sha = digest(bytes);
    sha == file.sha256 || file.previous_sha256.as_ref() == Some(&sha)
}

fn shell_arg(path: &Path) -> Result<String, CliError> {
    let path = path
        .to_str()
        .ok_or_else(|| CoreError::Invalid("Freehand requires UTF-8 paths".into()))?;
    Ok(format!("'{}'", path.replace('\'', "'\\''")))
}

pub(in crate::cli) fn install(
    app: &Application,
    state: &Path,
    credential: Option<&Path>,
) -> Result<Value, CliError> {
    let user = freehand_home()?;
    let paths = paths(state, &user);
    let manifest_path = state.join(FREEHAND_MANIFEST);
    let prior = manifest(state)?;
    if let Some(prior) = &prior {
        check_targets(state, prior, &user)?;
    }
    for path in &paths {
        create_directory(path.parent().expect("Freehand asset has a parent"))?;
        if existing_file(path)?.is_some() {
            if !prior.as_ref().is_some_and(|prior| prior_owned(prior, path)) {
                return Err(CoreError::Invalid(format!(
                    "refusing to overwrite unowned or modified Freehand file {}",
                    path.display()
                ))
                .into());
            }
        }
    }
    let workspace_root = fs::canonicalize(configured_workspace_root(state)?)?;
    let binary = fs::canonicalize(env::current_exe()?)?;
    let omp = if credential.is_none() && prior.is_none() {
        read_manifest(state)?
    } else {
        None
    };
    let selected = select_credential(app, state, credential, prior.as_ref().or(omp.as_ref()))?;
    let config = serde_json::to_vec_pretty(&BridgeConfig {
        binary: binary.clone(),
        state_dir: state.to_owned(),
        workspace_root,
        supervisor_credential_file: selected.clone(),
        driver_credential_file: Some(select_driver_credential(app, state, &selected, &paths[4])?),
    })?;
    let skill = FREEHAND_SKILL.replace(
        "@FEATURE_COMMAND@",
        &format!(
            "{} --state-dir {} feature",
            shell_arg(&binary)?,
            shell_arg(state)?
        ),
    );
    let contents = [
        WORKFLOW_MODULE.as_bytes(),
        ROLES_MODULE.as_bytes(),
        EXTENSION.as_bytes(),
        BRIDGE.as_bytes(),
        config.as_slice(),
        skill.as_bytes(),
    ];
    let mut next = Manifest {
        agent_dir: user,
        credential_file: selected,
        files: paths
            .iter()
            .zip(contents)
            .map(|(path, content)| {
                let sha256 = digest(content);
                let previous_sha256 = existing_file(path)?
                    .map(|data| digest(&data))
                    .filter(|sha| sha != &sha256);
                Ok(OwnedFile {
                    path: path.clone(),
                    sha256,
                    previous_sha256,
                })
            })
            .collect::<Result<_, CliError>>()?,
    };
    if prior.is_some() {
        atomic_private_file(&manifest_path, &serde_json::to_vec_pretty(&next)?)?;
    } else {
        private_file(&manifest_path, &serde_json::to_vec_pretty(&next)?)?;
    }
    for (file, content) in next.files.iter().zip(contents) {
        match existing_file(&file.path)? {
            Some(bytes) if bytes == content => {}
            Some(bytes) if owned(file, &bytes) => atomic_private_file(&file.path, content)?,
            Some(_) => {
                return Err(
                    CoreError::Invalid("Freehand file changed during installation".into()).into(),
                )
            }
            None => private_file(&file.path, content)?,
        }
    }
    for file in &mut next.files {
        file.previous_sha256 = None;
    }
    atomic_private_file(&manifest_path, &serde_json::to_vec_pretty(&next)?)?;
    Ok(json!({"installed":true,"skill":paths[5],"state_dir":state,"binary":binary}))
}

pub(in crate::cli) fn uninstall(state: &Path) -> Result<Value, CliError> {
    let Some(prior) = manifest(state)? else {
        return Ok(json!({"uninstalled":false}));
    };
    let user = freehand_home()?;
    check_targets(state, &prior, &user)?;
    let mut preserved = Vec::new();
    for file in prior.files {
        match existing_file(&file.path) {
            Ok(Some(bytes)) if owned(&file, &bytes) => fs::remove_file(&file.path)?,
            Ok(None) => {}
            _ => preserved.push(file.path),
        }
    }
    fs::remove_file(state.join(FREEHAND_MANIFEST))?;
    Ok(json!({"uninstalled":true,"preserved_modified":preserved,"state_dir":state}))
}

pub(in crate::cli) fn run(
    state: &Path,
    credential: Option<&Path>,
    action: GraphAction,
    request: Option<&Path>,
) -> Result<ExitStatus, CliError> {
    let prior = manifest(state)?.ok_or_else(|| {
        CoreError::Invalid("Freehand is not installed; run tesselate install freehand".into())
    })?;
    let user = freehand_home()?;
    let paths = paths(state, &user);
    check_targets(state, &prior, &user)?;
    for file in &prior.files {
        if !existing_file(&file.path)?.is_some_and(|bytes| owned(file, &bytes)) {
            return Err(CoreError::Invalid(
                "Freehand runtime is missing or modified; inspect and reinstall".into(),
            )
            .into());
        }
    }
    let cfg: BridgeConfig = serde_json::from_slice(&fs::read(&paths[4])?)?;
    if cfg.state_dir != state || cfg.supervisor_credential_file != prior.credential_file {
        return Err(CoreError::Invalid(
            "Freehand installation configuration does not match its state directory".into(),
        )
        .into());
    }
    let mut cmd = Command::new("node");
    cmd.arg("--disable-warning=ExperimentalWarning")
        .arg(&paths[3])
        .arg(action.to_possible_value().unwrap().get_name())
        .arg(&paths[4])
        .arg(state)
        .arg(env::current_exe()?)
        .arg(request.unwrap_or(Path::new("")));
    if let Some(credential) = credential {
        cmd.arg(credential_path(credential)?);
    }
    // The parent holds the lock until the bridge exits. Status and template reads may run concurrently.
    let _guard = if matches!(
        action,
        GraphAction::Start | GraphAction::Continue | GraphAction::Resume
    ) {
        use std::os::{fd::AsRawFd, unix::fs::OpenOptionsExt};
        let lock = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW)
            .open(state.join("freehand-driver.lock"))?;
        if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
            return Err(CoreError::Invalid(
                "Another Freehand driver command is running; check feature status".into(),
            )
            .into());
        }
        Some(lock)
    } else {
        None
    };
    cmd.status().map_err(|error| {
        if error.kind() == io::ErrorKind::NotFound {
            CoreError::Invalid(
                "Freehand workflow commands require Node.js 22.18 or newer on PATH".into(),
            )
            .into()
        } else {
            error.into()
        }
    })
}
