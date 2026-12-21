//! Install the Freehand skill and the standalone entry point to the shared graph engine.
use super::*;
use crate::cli::GraphAction;
use clap::ValueEnum;
use std::process::ExitStatus;

const FREEHAND_MANIFEST: &str = "freehand-install.json";
const BRIDGE: &str = include_str!("../freehand/bridge.ts");
const ROLES_MODULE: &str = include_str!("../omp/roles.ts");
const DEADLINE_MODULE: &str = include_str!("../omp/deadline.mjs");
const DEADLINE_SHIM: &str = include_str!("../omp/deadline-shim.mjs");
const FREEHAND_SKILL: &str = include_str!("../freehand/SKILL.md");

fn freehand_home() -> Result<PathBuf, CliError> {
    let path = env::var_os("FREEHAND_HOME")
        .filter(|path| !path.is_empty())
        .map(PathBuf::from)
        .unwrap_or(home()?.join(".freehand"));
    Ok(std::path::absolute(path)?)
}

fn paths(state: &Path, user: &Path) -> [PathBuf; 8] {
    let runtime = state.join("freehand-bridge");
    [
        runtime.join("workflow.ts"),
        runtime.join("roles.ts"),
        runtime.join("tesselate.ts"),
        runtime.join("bridge.ts"),
        runtime.join("config.json"),
        user.join("skills/tesselate-workflow/SKILL.md"),
        runtime.join("deadline.mjs"),
        runtime.join("deadline-shim.mjs"),
    ]
}

fn manifest(state: &Path) -> Result<Option<Manifest>, CliError> {
    existing_file(&state.join(FREEHAND_MANIFEST))?
        .map(|data| serde_json::from_slice(&data).map_err(Into::into))
        .transpose()
}

/// A prior install may predate `roles.ts` or the deadline assets; its files are
/// still owned by path, so an upgrade can adopt them without treating the
/// install as foreign.
fn legacy_paths(state: &Path, user: &Path) -> Vec<PathBuf> {
    paths(state, user)
        .into_iter()
        .filter(|path| path.file_name().is_some_and(|name| name != "roles.ts"))
        .collect()
}
fn pre_reminder_paths(state: &Path, user: &Path) -> Vec<PathBuf> {
    paths(state, user)
        .into_iter()
        .filter(|path| path.file_name().is_some_and(|name| !matches!(name.to_str(), Some("deadline.mjs" | "deadline-shim.mjs"))))
        .collect()
}

fn check_targets(state: &Path, prior: &Manifest, user: &Path) -> Result<(), CliError> {
    let paths = paths(state, user);
    let legacy = legacy_paths(state, user);
    let pre_reminder = pre_reminder_paths(state, user);
    let matches = (prior.files.len() == paths.len() && manifest_matches(prior, user, &paths))
        || (prior.files.len() == legacy.len() && manifest_matches(prior, user, &legacy))
        || (prior.files.len() == pre_reminder.len() && manifest_matches(prior, user, &pre_reminder));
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
    check_checkout_assets(&env::current_exe()?, Path::new(env!("CARGO_MANIFEST_DIR")), &[
        ("omp/tesselate.ts", EXTENSION),
        ("omp/workflow.ts", WORKFLOW_MODULE),
        ("omp/roles.ts", ROLES_MODULE),
        ("freehand/bridge.ts", BRIDGE),
        ("omp/deadline.mjs", DEADLINE_MODULE),
        ("omp/deadline-shim.mjs", DEADLINE_SHIM),
        ("freehand/SKILL.md", FREEHAND_SKILL),
    ])?;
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
        DEADLINE_MODULE.as_bytes(),
        DEADLINE_SHIM.as_bytes(),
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
    let driving = matches!(action, GraphAction::Start | GraphAction::Continue | GraphAction::Resume | GraphAction::Extend);
    // Capture stdin before detaching; private requests are intents, not run-state authority.
    let captured_request;
    let request = if driving && request == Some(Path::new("-")) {
        use std::io::Read;
        let mut bytes = Vec::new();
        io::stdin().take(1024 * 1024 + 1).read_to_end(&mut bytes)?;
        if bytes.len() > 1024 * 1024 { return Err(CoreError::Invalid("feature request exceeds 1 MiB".into()).into()); }
        let directory = state.join("feature-launches");
        create_directory(&directory)?;
        captured_request = directory.join(format!("request-{}.json", Uuid::new_v4()));
        private_file(&captured_request, &bytes)?;
        Some(captured_request.as_path())
    } else { request };
    let request_value: Value = if driving {
        request.filter(|p| !p.as_os_str().is_empty())
            .map(|p| -> Result<Value, CliError> { Ok(serde_json::from_slice(&fs::read(p)?)?) })
            .transpose()?.unwrap_or_else(|| json!({}))
    } else { json!({}) };
    let authoritative_supervision = if let Some(id) = request_value["run_id"].as_str() {
        let run = crate::core::RunId(crate::cli::parse_uuid("run_id", id)?);
        let db = crate::persistence::Database::open(state.join("coordinator.sqlite3"))
            .map_err(|e| CoreError::Internal(e.to_string()))?;
        crate::coordination::supervision::snapshot(&db, run)?
            .is_some_and(|(s, _)| !s.revisions.is_empty())
    } else { false };
    let supervised = authoritative_supervision || request_value["supervision"]["enabled"] == true;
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
    let guard = if driving || matches!(action, GraphAction::Repair) {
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
    if driving && supervised {
        use std::os::{fd::AsRawFd, unix::process::{CommandExt, ExitStatusExt}};
        use std::process::Stdio;
        let launch_id = Uuid::new_v4();
        let directory = state.join("feature-launches");
        create_directory(&directory)?;
        let request_file = directory.join(format!("{launch_id}.request.json"));
        private_file(&request_file, &serde_json::to_vec(&request_value)?)?;
        let mut arguments: Vec<_> = cmd.get_args().map(|arg| arg.to_owned()).collect();
        arguments[6] = request_file.into_os_string();
        let mut detached = Command::new("node");
        detached.args(arguments);
        let log_path = directory.join(format!("{launch_id}.log"));
        private_file(&log_path, b"")?;
        let log = OpenOptions::new().append(true).open(&log_path)?;
        let fd = guard.as_ref().expect("driving command lock").as_raw_fd();
        // Transfer the OS lock without a release/reacquire race.
        unsafe {
            detached.pre_exec(move || {
                if libc::setsid() < 0 { return Err(io::Error::last_os_error()); }
                if libc::fcntl(fd, libc::F_SETFD, 0) < 0 { return Err(io::Error::last_os_error()); }
                Ok(())
            });
        }
        let receipt_path = directory.join(format!("{launch_id}.json"));
        let mut receipt = json!({"launch_id":launch_id,"status":"launching","run_id":request_value["run_id"],"log":log_path,"receipt":receipt_path});
        private_file(&receipt_path, &serde_json::to_vec_pretty(&receipt)?)?;
        detached.env("TESSELATE_LAUNCH_RECEIPT", &receipt_path).env("TESSELATE_LAUNCH_ID", launch_id.to_string());
        let child = detached.stdin(Stdio::null()).stdout(log.try_clone()?).stderr(log).spawn()?;
        receipt["pid"] = json!(child.id());
        receipt["status"] = json!("launched");
        // The child owns terminal/link observations; the parent writes only a separate spawn receipt.
        private_file(&directory.join(format!("{launch_id}.spawn.json")), &serde_json::to_vec_pretty(&receipt)?)?;
        println!("{}", serde_json::to_string_pretty(&receipt)?);
        return Ok(ExitStatus::from_raw(0));
    }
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
