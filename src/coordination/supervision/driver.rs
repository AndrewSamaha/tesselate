//! Attached Drivers own operational recovery, not independent verdicts or fabricated checks.
use super::*;
use std::{
    fs::{File, OpenOptions},
    io::Read,
    path::{Path, PathBuf},
};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ProbeImport {
    pub probe_id: String,
    pub plan_id: String,
    pub purpose: CheckPurpose,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct DriverRepair {
    pub reason: String,
    #[serde(default)]
    pub human_source: Option<String>,
    #[serde(default)]
    pub release_holds: Vec<Uuid>,
    #[serde(default)]
    pub supersede_checkpoints: Vec<Uuid>,
    #[serde(default)]
    pub retry_checkpoints: Vec<Uuid>,
    #[serde(default)]
    pub import_probes: Vec<ProbeImport>,
    #[serde(default)]
    pub retry_probes: Vec<String>,
    #[serde(default)]
    pub supersede_attempts: Vec<Uuid>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ImportedProbe {
    pub probe_id: String,
    pub evidence_id: String,
    pub execution_id: Uuid,
    pub log_hash: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AssessmentGrant {
    pub checkpoint_id: Uuid,
    pub previous_limit: u32,
    pub next_limit: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AttemptBudgetGrant {
    pub grant_id: Uuid,
    pub task_id: TaskId,
    pub previous_max_task_retries: u32,
    pub previous_max_review_rounds: u32,
    pub mode: RepairMode,
    pub human_source: String,
    pub at: DateTime<Utc>,
    #[serde(default)]
    pub consumed_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GrantAction {
    SquadReshape,
    AcceptanceAmend,
    ReviewWaive,
    ReviewRetry,
    BudgetChange,
    DeadlineExtend,
    ValidationSubstitute,
    FindingWaive,
    AttemptRetry,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct GrantScope {
    pub actions: Vec<GrantAction>,
    #[serde(default)]
    pub tasks: Option<Vec<TaskId>>,
    #[serde(default)]
    pub candidates: Option<Vec<String>>,
    #[serde(default)]
    pub review_seconds_max: Option<u32>,
    #[serde(default)]
    pub run_extension_hours_max: Option<u64>,
    #[serde(default)]
    pub review_quorum_min: Option<u32>,
    #[serde(default)]
    pub require_per_action_for: Vec<GrantAction>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AuthorizationGrant {
    pub id: Uuid,
    pub human_source: String,
    pub reason: String,
    pub scope: GrantScope,
    pub issued_at: DateTime<Utc>,
    pub expires_at: DateTime<Utc>,
    pub one_shot: bool,
    pub consumed_at: Option<DateTime<Utc>>,
    pub revoked_at: Option<DateTime<Utc>>,
    pub actor: ActorId,
    pub session_id: SessionId,
    pub event_id: EventId,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct DelegatedPolicy {
    #[serde(default)]
    pub grant_id: Option<Uuid>,
    #[serde(default)]
    pub human_source: Option<String>,
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(default)]
    pub extend_run_hours: Option<u64>,
    #[serde(default)]
    pub review_seconds: Option<u32>,
    #[serde(default)]
    pub worker_seconds: Option<u32>,
    #[serde(default)]
    pub retry_timed_out: Vec<String>,
    /// Run-scoped policy changes. Each named setting is an audited grant action, so a
    /// driver can adapt the run without editing the project file for every run.
    #[serde(default)]
    pub min_independent_reviewers: Option<u32>,
    #[serde(default)]
    pub max_review_rounds: Option<u32>,
    #[serde(default)]
    pub max_task_retries: Option<u32>,
    #[serde(default)]
    pub max_concurrent_assignments: Option<u32>,
    #[serde(default)]
    pub attempts_per_label: Option<u32>,
    #[serde(default)]
    pub review_quorum: Option<u32>,
    #[serde(default)]
    pub task_id: Option<TaskId>,
    #[serde(default)]
    pub candidate: Option<CommitRef>,
    #[serde(default)]
    pub repair: Option<RepairRequest>,
}

impl DelegatedPolicy {
    pub(super) fn deadline_only(&self) -> bool {
        self.extend_run_hours.is_some()
            && self.review_seconds.is_none()
            && self.worker_seconds.is_none()
            && self.retry_timed_out.is_empty()
            && self.min_independent_reviewers.is_none()
            && self.max_review_rounds.is_none()
            && self.max_task_retries.is_none()
            && self.max_concurrent_assignments.is_none()
            && self.attempts_per_label.is_none()
            && self.review_quorum.is_none()
            && self.task_id.is_none()
            && self.candidate.is_none()
            && self.repair.is_none()
    }
}


#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct RepairRequest {
    pub authorize: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct GrantRequest {
    pub scope: GrantScope,
    pub human_source: String,
    pub reason: String,
    pub expires_in_minutes: u32,
    #[serde(default)]
    pub one_shot: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct DriverRepairReceipt {
    pub event_id: EventId,
    pub actor: ActorId,
    pub at: DateTime<Utc>,
    pub reason: String,
    #[serde(default)]
    pub human_source: Option<String>,
    #[serde(default)]
    pub released_holds: Vec<Uuid>,
    #[serde(default)]
    pub assessment_grants: Vec<AssessmentGrant>,
    pub superseded_checkpoints: Vec<Uuid>,
    pub replacement_checkpoints: Vec<Uuid>,
    pub imported_probes: Vec<ImportedProbe>,
    pub retried_probes: Vec<String>,
    #[serde(default)]
    pub attempt_budget_grants: Vec<AttemptBudgetGrant>,
    #[serde(default)]
    pub superseded_attempts: Vec<Uuid>,
}

/// A worker whose process vanished can leave a reserved attempt that no actor owns.
/// Only an attached Driver may close it, and only when the retained evidence shows the
/// attempt is not live: a terminal receipt on disk or an expired deadline. A success
/// claim is refused so this cannot fabricate a pass.
/// The controller projection keeps its own worker entry per attempt. Closing a
/// dead attempt without settling that entry leaves the run blocked on a worker
/// nobody is running. The entry is settled from its recorded receipt, and a
/// receipt that reports success is refused rather than trusted.
fn settle_superseded_workers(record: &mut Value, ids: &[Uuid]) -> CoreResult<()> {
    if ids.is_empty() {
        return Ok(());
    }
    let workers = record["workers"]
        .as_object_mut()
        .ok_or_else(|| invalid("controller projection has no worker map"))?;
    for (label, worker) in workers.iter_mut() {
        let attempt = worker.get_mut("attempt").ok_or_else(|| invalid("worker has no attempt"))?;
        let Some(id) = attempt["id"].as_str().and_then(|value| Uuid::parse_str(value).ok()) else {
            continue;
        };
        if !ids.contains(&id) {
            continue;
        }
        if attempt["result"].is_object() {
            continue;
        }
        let receipt = attempt["receipt"].as_str().unwrap_or_default();
        let outcome = recorded_outcome(Path::new(receipt))
            .ok_or_else(|| invalid(format!("superseded worker {label} has no readable terminal receipt")))?;
        if outcome == "succeeded" {
            return Err(invalid(
                "a worker that recorded success cannot be superseded; reconcile its result instead",
            ));
        }
        attempt["result"] = json!({"outcome": outcome});
        worker["finished"] = json!(true);
    }
    Ok(())
}

/// Read the outcome a runner recorded for an attempt.
///
/// A receipt that records an explicit outcome wins. A receipt whose process
/// finished without a recorded outcome is `interrupted`: the attempt did not
/// complete as an attempt, which claims neither success nor a defect in the
/// work. A receipt that did not launch, or that is unreadable, yields none.
fn recorded_outcome(path: &Path) -> Option<&'static str> {
    let bytes = std::fs::read(path).ok()?;
    let value: Value = serde_json::from_slice(&bytes).ok()?;
    match value["result"]["outcome"].as_str() {
        Some("succeeded") => return Some("succeeded"),
        Some("failed") => return Some("failed"),
        Some("timed_out") => return Some("timed_out"),
        Some("interrupted") => return Some("interrupted"),
        Some("unknown") => return Some("unknown"),
        _ => {}
    }
    if value["launched"].as_bool() != Some(true) {
        return None;
    }
    if value["cancelled"].as_bool() == Some(true) || value["timed_out"].as_bool() == Some(true) {
        return Some("interrupted");
    }
    if value["code"].as_i64().is_some_and(|code| code != 0) {
        return Some("failed");
    }
    value["finished_at"].is_string().then_some("interrupted")
}

fn supersede_attempts(
    state: &mut SupervisionState,
    retained: &mut Value,
    ids: &[Uuid],
) -> CoreResult<()> {
    let recorded: Vec<String> = retained["attempts"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|a| a["id"].as_str().map(str::to_owned))
        .collect();
    let mut seen = std::collections::HashSet::new();
    for id in ids {
        if !seen.insert(*id) {
            return Err(invalid("duplicate superseded attempt"));
        }
        if !recorded.iter().any(|value| value == &id.to_string()) {
            return Err(CoreError::NotFound);
        }
        let attempt = state
            .attempts
            .iter_mut()
            .find(|a| a.id == *id)
            .ok_or(CoreError::NotFound)?;
        if !matches!(
            attempt.outcome,
            AttemptOutcome::Reserved | AttemptOutcome::Running | AttemptOutcome::Unknown
        ) {
            return Err(invalid("only a non-terminal attempt can be superseded"));
        }
        let receipt_readable = attempt
            .receipt
            .as_ref()
            .is_some_and(|path| Path::new(path).is_file());
        if !receipt_readable && Utc::now() < attempt.deadline_at {
            return Err(invalid(
                "attempt is neither receipted nor past its deadline; reconcile it instead of superseding",
            ));
        }
        let receipt = if receipt_readable {
            attempt.receipt.clone().unwrap_or_default()
        } else {
            format!("superseded: no terminal receipt; deadline {} passed", attempt.deadline_at)
        };
        attempt.outcome = AttemptOutcome::Interrupted;
        attempt.receipt = Some(receipt.clone());
        if let Some(entry) = retained["attempts"]
            .as_array_mut()
            .into_iter()
            .flatten()
            .find(|a| a["id"].as_str() == Some(id.to_string().as_str()))
        {
            entry["outcome"] = json!("interrupted");
            entry["receipt"] = json!(receipt);
        }
    }
    Ok(())
}

fn text<'a>(v: &'a Value, key: &str) -> CoreResult<&'a str> {
    v[key]
        .as_str()
        .ok_or_else(|| invalid(format!("repair requires retained {key}")))
}
fn time(v: &Value, key: &str) -> CoreResult<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(text(v, key)?)
        .map(|t| t.with_timezone(&Utc))
        .map_err(|_| invalid("invalid retained execution time"))
}
fn regular_file(path: &Path) -> CoreResult<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW);
    }
    let file = options
        .open(path)
        .map_err(|_| invalid("retained receipt/request/log is missing or unreadable"))?;
    if !file
        .metadata()
        .map_err(|_| invalid("unreadable retained file metadata"))?
        .is_file()
    {
        return Err(invalid("retained execution files must be regular files"));
    }
    Ok(file)
}
fn read_json(path: &Path) -> CoreResult<Value> {
    let mut bytes = Vec::new();
    regular_file(path)?
        .take(256 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| invalid("cannot read retained execution file"))?;
    if bytes.len() > 256 * 1024 {
        return Err(invalid("retained execution file exceeds 256 KiB"));
    }
    serde_json::from_slice(&bytes).map_err(|_| invalid("invalid retained execution JSON"))
}
fn log_hash(path: &Path) -> CoreResult<String> {
    let mut file = regular_file(path)?;
    let mut hash = Sha256::new();
    let mut buffer = [0; 65536];
    let mut bytes = 0;
    loop {
        let n = file
            .read(&mut buffer)
            .map_err(|_| invalid("cannot read retained execution log"))?;
        if n == 0 {
            break;
        }
        bytes += n;
        if bytes > 64 * 1024 * 1024 {
            return Err(invalid("retained execution log exceeds 64 MiB"));
        }
        hash.update(&buffer[..n]);
    }
    Ok(format!("{:x}", hash.finalize()))
}

fn terminal(record: &Value, run: &Run, probe_id: &str) -> CoreResult<(Value, Value)> {
    let suffix = probe_id
        .strip_prefix("probe:")
        .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or_else(|| invalid("supply a retained probe ID"))?;
    let probe = record["probes"]
        .get(probe_id)
        .ok_or_else(|| invalid("unknown retained probe"))?;
    if !probe["validation_attempts"]
        .as_u64()
        .is_some_and(|n| (1..=2).contains(&n))
    {
        return Err(invalid(
            "missing or exhausted retained probe attempt accounting",
        ));
    }
    let e = &probe["validation_execution"];
    let id =
        Uuid::parse_str(text(e, "id")?).map_err(|_| invalid("invalid retained execution ID"))?;
    let integration = PathBuf::from(text(record, "integration_dir")?);
    let root = integration
        .parent()
        .filter(|p| {
            p.is_absolute() && p.file_name().and_then(|n| n.to_str()) == Some(&run.id.0.to_string())
        })
        .ok_or_else(|| invalid("execution root is not scoped to this run"))?;
    if Path::new(text(e, "cwd")?) != root.join(format!("probe-{}", &suffix[..24])) {
        return Err(invalid(
            "retained probe worktree is outside its execution identity",
        ));
    }
    let log = PathBuf::from(text(e, "log")?);
    if log.parent() != Some(root)
        || !["regression_before", "regression_after"]
            .iter()
            .any(|purpose| log == root.join(format!("probe-{purpose}-{id}.log")))
        || e["request"] != json!(format!("{}.request.json", log.display()))
        || e["receipt"] != json!(format!("{}.receipt.json", log.display()))
    {
        return Err(invalid(
            "retained execution paths differ from their scoped intent",
        ));
    }
    let receipt = read_json(Path::new(text(e, "receipt")?))?;
    let request = read_json(Path::new(text(e, "request")?))?;
    let mut expected = json!({"binary":"/bin/sh","args":["-c",e["command"]],"cwd":e["cwd"],"prompt":null,
        "id":e["id"],"deadline":e["deadline"],"receipt":e["receipt"],"log":e["log"]});
    let assertion_probe = e["assertion_probe"] == true;
    if assertion_probe {
        let command = text(e, "command")?;
        let script = command.strip_prefix("node ").filter(|script| {
            !script.starts_with('-')
                && script.bytes().all(|b| b.is_ascii_alphanumeric() || b"_./-".contains(&b))
                && [".cjs", ".mjs", ".js", ".ts"]
                    .iter()
                    .any(|ext| script.ends_with(ext) && script.len() > ext.len())
        });
        if script.is_none() || log != root.join(format!("probe-regression_before-{id}.log")) {
            return Err(invalid("invalid retained assertion probe command or purpose"));
        }
        expected["assertion_probe"] = json!(true);
    }
    let code = receipt["code"]
        .as_i64()
        .filter(|n| i32::try_from(*n).is_ok());
    if request != expected
        || receipt != e["terminal"]
        || receipt["id"] != e["id"]
        || e["spawn_requested"] != true
        || receipt["launched"] != true
        || receipt["cancelled"] == true
        || receipt["timed_out"] == true
        || !receipt["signal"].is_null()
        || !receipt["error"].is_null()
        || code.is_none()
        || (receipt["assertion_failure"] == true && (!assertion_probe || code != Some(1)))
        || e["outcome"]
            != if code == Some(0) {
                "succeeded"
            } else {
                "failed"
            }
        || time(&receipt, "finished_at")? < time(e, "started_at")?
        || time(&receipt, "finished_at")? > time(e, "deadline")?
        || time(e, "deadline")?
            > run.effective_deadline()
        || probe["validation_started_at"] != e["started_at"]
        || probe["validation_finished_at"] != receipt["finished_at"]
        || probe["validation_log"] != e["log"]
        || receipt["log_hash"] != log_hash(&log)?
    {
        return Err(invalid(
            "retained execution request, receipt, times or log hash do not match",
        ));
    }
    Ok((e.clone(), receipt))
}

pub(super) fn verify_assertion_evidence(
    db: &Database,
    run: &Run,
    evidence: &CheckEvidence,
    guards: &mut Vec<StatePrecondition>,
) -> CoreResult<()> {
    let (projection, revision) = db
        .load::<ControllerRecord>(EntityKind::ControllerRecord, &run.id.0.to_string())
        .map_err(storage)?
        .ok_or_else(|| invalid("assertion evidence requires a durable controller projection"))?;
    let (execution, receipt) = terminal(&projection.record, run, &evidence.id)?;
    let worktree = Path::new(&evidence.worktree);
    let log = Path::new(&evidence.log);
    if evidence.purpose != CheckPurpose::RegressionBefore
        || evidence.exit_code != 1
        || execution["assertion_probe"] != true
        || receipt["assertion_failure"] != true
        || execution["command"] != json!(evidence.command)
        || Path::new(text(&execution, "cwd")?) != worktree
        || Path::new(text(&execution, "log")?) != log
        || execution["sha"] != json!(evidence.candidate.commit_id)
        || projection.record["repository_id"] != json!(evidence.candidate.repository_id)
        || time(&execution, "started_at")? != evidence.started_at
        || time(&receipt, "finished_at")? != evidence.finished_at
    {
        return Err(invalid("assertion evidence does not match the controller receipt"));
    }
    guards.push(StatePrecondition {
        kind: EntityKind::ControllerRecord,
        id: run.id.0.to_string(),
        expected_revision: revision,
    });
    Ok(())
}

/// Read the terminal receipt a runner recorded, rejecting symlinks, oversized
/// files and unreadable JSON. This is the only reader of attempt receipts.
pub(super) fn receipt(path: &Path) -> CoreResult<Value> {
    read_json(path)
}

pub(super) fn projected_terminal_success(
    db: &Database,
    run: &Run,
    state: &SupervisionState,
    attempt: &ExecutionAttempt,
    guards: &mut Vec<StatePrecondition>,
) -> CoreResult<Option<String>> {
    if !matches!(attempt.role.as_str(), "coder" | "reviewer")
        || !matches!(attempt.outcome, AttemptOutcome::Reserved | AttemptOutcome::Running)
    {
        return Ok(None);
    }
    let Some((projection, revision)) = db
        .load::<ControllerRecord>(EntityKind::ControllerRecord, &run.id.0.to_string())
        .map_err(storage)?
    else {
        return Ok(None);
    };
    let Some(worker) = projection.record["workers"].get(&attempt.label) else {
        return Ok(None);
    };
    let observed = &worker["attempt"];
    if observed["id"] != json!(attempt.id) || observed["result"]["outcome"] != "succeeded" {
        return Ok(None);
    }
    let verified = || -> CoreResult<String> {
        let log = Path::new(text(worker, "log")?);
        let retained = attempt.recovery.as_ref().ok_or_else(|| invalid("missing reservation context"))?;
        if worker["role"] != json!(attempt.role)
            || retained["log"] != worker["log"]
            || worker["finished"] != true
            || observed["acknowledged"] != true
            || time(worker, "started_at")? != attempt.started_at
            || time(observed, "deadline_at")? != attempt.deadline_at
            || !log.is_absolute()
            || log.parent().and_then(Path::file_name).and_then(|name| name.to_str()) != Some(&run.id.0.to_string())
            || !log.file_name().and_then(|name| name.to_str()).is_some_and(|name| name.starts_with(&format!("{}-", attempt.label)) && name.ends_with(".log"))
        {
            return Err(invalid("worker identity, scope or acknowledgment mismatch"));
        }
        let path = text(observed, "receipt")?;
        if path != format!("{}.receipt.json", log.display()) {
            return Err(invalid("receipt path does not match the reserved worker log"));
        }
        let receipt = read_json(Path::new(path))?;
        let hash = log_hash(log)?;
        let finished_at = time(&receipt, "finished_at")?;
        let delivery = state.deliveries.iter().find(|d| d.attempt_id == attempt.id
            && d.stock && d.acknowledged && !d.blocked && Some(d.task_id) == attempt.task_id
            && d.spec_revision == state.current().revision && matches!((d.role, attempt.role.as_str()), (Role::Coder, "coder") | (Role::Reviewer, "reviewer"))
            && observed["manifest_hash"] == json!(d.manifest_hash));
        if receipt != observed["transport_receipt"] || receipt["id"] != observed["id"]
            || receipt["launched"] != true || receipt["code"] != 0 || !receipt["signal"].is_null()
            || !receipt["error"].is_null() || receipt["timed_out"] != false || receipt["cancelled"] != false
            || receipt["log_hash"] != json!(hash)
            || finished_at != time(observed, "finished_at")?
            || finished_at < attempt.started_at || finished_at > attempt.deadline_at || finished_at > Utc::now()
            || !delivery.and_then(|d| d.prompt.as_ref()).is_some_and(|p| {
                receipt["prompt_hash"] == json!(p.hash) && observed["prompt_hash"] == json!(p.hash)
                    && p.launch_log_hash.as_deref() == Some(&hash)
            })
        {
            return Err(invalid("receipt, output or observed launch mismatch"));
        }
        serde_json::to_string(&json!({"result":observed["result"],"path":path,"transport":receipt})).map_err(serialization)
    };
    let receipt = verified().map_err(|error| invalid(format!("reconciliation-blocked: projected terminal result for {}: {error}", attempt.label)))?;
    guards.push(StatePrecondition {
        kind: EntityKind::ControllerRecord,
        id: run.id.0.to_string(),
        expected_revision: revision,
    });
    Ok(Some(receipt))
}

pub(super) fn apply(
    db: &Database,
    ctx: &SessionContext,
    run: &Run,
    state: &mut SupervisionState,
    repair: &DriverRepair,
    guards: &mut Vec<StatePrecondition>,
    changes: &mut Vec<StateChange>,
    event: EventId,
) -> CoreResult<()> {
    bounded(&repair.reason, 4000, "driver repair reason")?;
    if let Some(source) = &repair.human_source {
        bounded(source, 2000, "human continuation source")?;
    }
    if !repair.release_holds.is_empty() && repair.human_source.is_none() {
        return Err(invalid("releasing an answered operational hold requires the human continuation source"));
    }
    let count = repair.release_holds.len() + repair.supersede_checkpoints.len()
        + repair.retry_checkpoints.len()
        + repair.import_probes.len()
        + repair.retry_probes.len()
        + repair.supersede_attempts.len();
    if count == 0 || count > 32 {
        return Err(invalid("driver repair requires 1..32 explicit operations"));
    }
    let mut retained = authority::retained(db, run, state, guards)?;
    supersede_attempts(state, &mut retained, &repair.supersede_attempts)?;
    authority::quiescent(&retained)?;
    let (projection, revision) = db
        .load::<ControllerRecord>(EntityKind::ControllerRecord, &run.id.0.to_string())
        .map_err(storage)?
        .ok_or_else(|| invalid("driver repair requires a durable controller projection"))?;
    let mut record = projection.record;
    settle_superseded_workers(&mut record, &repair.supersede_attempts)?;
    if record["phase"] == "done"
        || record["workers"]
            .as_object()
            .into_iter()
            .flatten()
            .any(|(_, w)| {
                w["finished"] != true && w.pointer("/attempt/result").is_none_or(Value::is_null)
            })
    {
        return Err(invalid(
            "driver repair cannot overlap live or ambiguous workers",
        ));
    }
    let mut receipt = DriverRepairReceipt {
        event_id: event,
        actor: ctx.actor_id(),
        at: Utc::now(),
        reason: repair.reason.clone(),
        human_source: repair.human_source.clone(),
        released_holds: vec![],
        assessment_grants: vec![],
        superseded_checkpoints: vec![],
        replacement_checkpoints: vec![],
        imported_probes: vec![],
        retried_probes: vec![],
        attempt_budget_grants: vec![],
        superseded_attempts: repair.supersede_attempts.clone(),
    };
    let mut checkpoints = std::collections::HashSet::new();
    for id in &repair.release_holds {
        if !checkpoints.insert(*id) { return Err(invalid("duplicate driver checkpoint operation")); }
        let c = state.checkpoints.iter_mut().find(|c| c.id == *id).ok_or(CoreError::NotFound)?;
        if c.spec_revision != state.revisions.last().unwrap().revision
            || c.reason != "workflow-failure" || c.task_id.is_some() || c.answer.is_none()
            || !matches!(c.status, CheckpointStatus::Decided | CheckpointStatus::Applied)
            || !c.proposal.as_ref().is_some_and(|p| matches!(p.decision, Action::Escalate { .. })) {
            return Err(invalid("only an answered run-level operational pause can be released; pending or product questions still require their exact answer"));
        }
        c.status = CheckpointStatus::Superseded;
        receipt.released_holds.push(*id);
        receipt.superseded_checkpoints.push(*id);
    }
    for id in &repair.supersede_checkpoints {
        if !checkpoints.insert(*id) {
            return Err(invalid("duplicate driver checkpoint operation"));
        }
        let c = state
            .checkpoints
            .iter_mut()
            .find(|c| c.id == *id)
            .ok_or(CoreError::NotFound)?;
        if c.spec_revision != state.revisions.last().unwrap().revision
            || !((c.status == CheckpointStatus::Applied
                && c.proposal
                    .as_ref()
                    .is_some_and(|p| matches!(p.decision, Action::Stop {})))
                || (c.status == CheckpointStatus::Failed
                    && c.proposal.is_none()
                    && c.answer.is_none()))
        {
            return Err(invalid("supersede requires an applied stop or failed assessment; human questions use their answer path"));
        }
        c.status = CheckpointStatus::Superseded;
        receipt.superseded_checkpoints.push(*id);
    }
    for id in &repair.retry_checkpoints {
        if !checkpoints.insert(*id) {
            return Err(invalid("duplicate driver checkpoint operation"));
        }
        let old = state
            .checkpoints
            .iter()
            .find(|c| c.id == *id)
            .ok_or(CoreError::NotFound)?
            .clone();
        let stopped = old.status == CheckpointStatus::Applied
            && old
                .proposal
                .as_ref()
                .is_some_and(|p| matches!(p.decision, Action::Stop {}));
        if old.spec_revision != state.current().revision
            || !(stopped
                || (old.proposal.is_none()
                    && matches!(
                        old.status,
                        CheckpointStatus::Failed
                            | CheckpointStatus::Pending
                            | CheckpointStatus::Running
                    )))
        {
            return Err(invalid(
                "checkpoint retry requires an undecided assessment or applied stop",
            ));
        }
        if let Some(task) = old.task_id { require_task(db, run.id, task)?; }
        if let Some(candidate) = &old.candidate { validate_candidate(db, run, old.task_id, candidate)?; }
        let seconds = recovery::assessment_ceiling(db, run)?
            .ok_or_else(|| invalid("checkpoint retry requires supervised controller configuration or an explicit assessment timeout"))?;
        let mut next = old.clone();
        next.id = Uuid::new_v4();
        if old.attempts >= old.attempt_limit {
            next.attempt_limit = old.attempts.checked_add(1).ok_or_else(|| invalid("assessment attempt counter overflow"))?;
            receipt.assessment_grants.push(AssessmentGrant {checkpoint_id:next.id,previous_limit:old.attempt_limit,next_limit:next.attempt_limit});
        }
        next.status = CheckpointStatus::Pending;
        next.error = None;
        next.proposal = None;
        next.answer = None;
        let started = Utc::now();
        next.started_at = Some(started);
        next.assessment_deadline_at = Some(
            (started + chrono::Duration::seconds(seconds as i64)).min(
                run.effective_deadline(),
            ),
        );
        next.supersedes = Some(old.id);
        next.request_revision += 1;
        state
            .checkpoints
            .iter_mut()
            .find(|c| c.id == old.id)
            .unwrap()
            .status = CheckpointStatus::Superseded;
        receipt.superseded_checkpoints.push(old.id);
        receipt.replacement_checkpoints.push(next.id);
        state.checkpoints.push(next);
    }
    let mut probes = std::collections::HashSet::new();
    for import in &repair.import_probes {
        if !probes.insert(import.probe_id.clone()) {
            return Err(invalid("duplicate driver probe operation"));
        }
        let (e, observed) = terminal(&record, run, &import.probe_id)?;
        let plan = state
            .regression_plans
            .iter()
            .find(|p| p.id == import.plan_id)
            .ok_or(CoreError::NotFound)?
            .clone();
        let action = state
            .actions
            .iter()
            .find(|a| a.id == plan.action_id && a.spec_revision == state.current().revision)
            .ok_or(CoreError::NotFound)?;
        let task = action
            .task_id
            .ok_or_else(|| invalid("probe import requires a scoped correction"))?;
        let lane = record
            .pointer("/graph/lanes")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
            .find(|(_, l)| l["task_id"] == json!(task))
            .map(|(_, l)| l)
            .ok_or_else(|| invalid("probe task is absent from controller graph"))?;
        let candidate = match import.purpose {
            CheckPurpose::RegressionBefore => action
                .candidate
                .clone()
                .ok_or_else(|| invalid("correction has no original candidate"))?,
            CheckPurpose::RegressionAfter => CommitRef {
                repository_id: plan.source.repository_id,
                commit_id: text(lane, "last_head")?.into(),
            },
            CheckPurpose::Validation => {
                return Err(invalid(
                    "regression probe import cannot stand in for final integration validation",
                ))
            }
        };
        validate_candidate(db, run, Some(task), &plan.source)?;
        if e["sha"] != json!(candidate.commit_id)
            || e["command"] != json!(plan.command)
            || record["repository_id"] != json!(candidate.repository_id)
            || plan.source.repository_id != candidate.repository_id
            || format!("{:x}", Sha256::digest(plan.content.as_bytes())) != plan.payload_hash
        {
            return Err(invalid(
                "probe import does not match immutable plan, task or candidate",
            ));
        }
        let mut coverage = plan.finding_ids.clone();
        coverage.sort_by_key(|id| id.0);
        coverage.dedup();
        if coverage.is_empty()
            || coverage.iter().any(|id| {
                !action
                    .decision
                    .finding_groups
                    .iter()
                    .any(|g| g.finding_ids.contains(id))
            })
        {
            return Err(invalid("probe plan claims findings outside its correction"));
        }
        let identity = |ids: &Vec<FindingId>| {
            digest(&json!([
                "prepared-frozen-install-v1",
                import.purpose,
                task,
                candidate.commit_id,
                state.current().revision,
                action.id,
                ids,
                plan.id
            ]))
        };
        let id = format!("probe:{}", identity(&coverage)?);
        if import.probe_id != id
            && !action.decision.finding_groups.iter().any(|g| {
                let mut ids = g.finding_ids.clone();
                ids.sort_by_key(|id| id.0);
                ids.dedup();
                identity(&ids).is_ok_and(|h| format!("probe:{h}") == import.probe_id)
            })
        {
            return Err(invalid(
                "probe identity is not bound to this action, plan and specification",
            ));
        }
        let evidence = CheckEvidence {
            id: id.clone(),
            candidate,
            spec_revision: state.current().revision,
            regression_plan: Some(plan.id),
            purpose: import.purpose,
            finding_ids: coverage,
            command: plan.command,
            worktree: text(&e, "cwd")?.into(),
            dirty: false,
            started_at: time(&e, "started_at")?,
            finished_at: time(&observed, "finished_at")?,
            exit_code: observed["code"].as_i64().unwrap() as i32,
            assertion_failure: e["assertion_probe"] == true && observed["assertion_failure"] == true,
            log: text(&e, "log")?.into(),
        };
        if let Some(prior) = state.evidence.iter().find(|p| p.id == id) {
            if prior != &evidence {
                return Err(invalid(
                    "existing evidence identity has different execution provenance",
                ));
            }
        } else {
            admit_check_evidence(state, &evidence)?;
        }
        receipt.imported_probes.push(ImportedProbe {
            probe_id: import.probe_id.clone(),
            evidence_id: id,
            execution_id: Uuid::parse_str(text(&e, "id")?).unwrap(),
            log_hash: text(&observed, "log_hash")?.into(),
        });
    }
    for id in &repair.retry_probes {
        if !probes.insert(id.clone()) {
            return Err(invalid("duplicate driver probe operation"));
        }
        let (execution, _) = terminal(&record, run, id)?;
        if state
            .evidence
            .iter()
            .any(|e| json!(e.log) == execution["log"])
        {
            return Err(invalid(
                "admitted evidence is immutable; retry_probes only retries unadmitted executions",
            ));
        }
        let probe = record["probes"]
            .get_mut(id)
            .and_then(Value::as_object_mut)
            .ok_or(CoreError::NotFound)?;
        let attempts = probe["validation_attempts"]
            .as_u64()
            .ok_or_else(|| invalid("missing probe attempt accounting"))?;
        if attempts >= 2 {
            return Err(invalid("probe retry budget exhausted"));
        }
        let execution = probe.remove("validation_execution").unwrap();
        let history = probe
            .entry("validation_history")
            .or_insert_with(|| json!([]))
            .as_array_mut()
            .ok_or_else(|| invalid("invalid validation history"))?;
        history.push(execution);
        for key in [
            "validation_log",
            "validation_failed",
            "validation_passed",
            "validation_started_at",
            "validation_finished_at",
        ] {
            probe.remove(key);
        }
        receipt.retried_probes.push(id.clone());
    }
    if !repair.retry_probes.is_empty() || !repair.supersede_attempts.is_empty() {
        changes.push(
            StateChange::update(
                EntityKind::ControllerRecord,
                run.id.0.to_string(),
                EntityScope {
                    project_id: Some(run.project_id.0.to_string()),
                    run_id: Some(run.id.0.to_string()),
                    ..Default::default()
                },
                revision,
                &ControllerRecord {
                    record,
                    event_id: event,
                },
            )
            .map_err(storage)?,
        );
    }
    state.driver_repairs.push(receipt);
    Ok(())
}

/// Grants are human-sourced and non-delegable: a Driver cites a person's
/// instruction, it cannot manufacture or renew one for itself.
pub(super) fn issue_grant(
    ctx: &SessionContext,
    run: &Run,
    state: &mut SupervisionState,
    request: &GrantRequest,
    event: EventId,
) -> CoreResult<AuthorizationGrant> {
    bounded(&request.human_source, 2000, "human authority source")?;
    bounded(&request.reason, 2000, "grant reason")?;
    if request.scope.actions.is_empty() || request.scope.actions.len() > 16 {
        return Err(invalid("a grant requires 1..16 explicit action kinds"));
    }
    let mut seen = std::collections::HashSet::new();
    if request
        .scope
        .actions
        .iter()
        .chain(request.scope.require_per_action_for.iter())
        .any(|action| !seen.insert(*action))
    {
        return Err(invalid("duplicate grant action kind"));
    }
    if !(1..=60 * 24 * 14).contains(&request.expires_in_minutes) {
        return Err(invalid("grant lifetime must be 1 minute to 14 days"));
    }
    if let Some(seconds) = request.scope.review_seconds_max {
        if !(1..=86_400).contains(&seconds) {
            return Err(invalid("granted review allowance must be 1 second to 24 hours"));
        }
    }
    if let Some(hours) = request.scope.run_extension_hours_max {
        if !(1..=24 * 30).contains(&hours) {
            return Err(invalid("granted run extension must be 1..720 hours"));
        }
    }
    if request.scope.tasks.as_ref().is_some_and(|tasks| tasks.is_empty())
        || request.scope.candidates.as_ref().is_some_and(|candidates| {
            candidates.is_empty() || candidates.iter().any(GrantScope::invalid_candidate)
        })
    {
        return Err(invalid("grant targets must be nonempty and candidate-shaped"));
    }
    let now = Utc::now();
    let grant = AuthorizationGrant {
        id: Uuid::new_v4(),
        human_source: request.human_source.clone(),
        reason: request.reason.clone(),
        scope: request.scope.clone(),
        issued_at: now,
        expires_at: now + chrono::Duration::minutes(request.expires_in_minutes as i64),
        one_shot: request.one_shot,
        consumed_at: None,
        revoked_at: None,
        actor: ctx.actor_id(),
        session_id: ctx.session_id(),
        event_id: event,
    };
    if let Some(existing) = state
        .authorization_grants
        .iter()
        .find(|existing| existing.one_shot && existing.consumed_at.is_none() && existing.human_source == grant.human_source && existing.scope == grant.scope && existing.expires_at > now)
    {
        // Repeating an identical human instruction is idempotent: the existing
        // grant already carries the same scope, ceilings and provenance.
        return Ok(existing.clone());
    }
    if run.status == RunStatus::Active {
        // Grants qualify authority; they do not resume stopped work.
    }
    state.authorization_grants.push(grant.clone());
    Ok(grant)
}

impl GrantScope {
    fn invalid_candidate(candidate: &String) -> bool {
        candidate.len() != 40 || !candidate.bytes().all(|b| b.is_ascii_hexdigit())
    }
}

pub(super) fn revoke_grant(
    state: &mut SupervisionState,
    grant_id: Uuid,
    reason: &str,
) -> CoreResult<()> {
    bounded(reason, 2000, "grant revocation reason")?;
    let grant = state
        .authorization_grants
        .iter_mut()
        .find(|grant| grant.id == grant_id)
        .ok_or(CoreError::NotFound)?;
    if grant.revoked_at.is_some() {
        return Err(invalid("grant is already revoked"));
    }
    grant.revoked_at = Some(Utc::now());
    Ok(())
}

/// One resolution path for both per-action and standing authority.
pub(super) fn authorize(
    state: &SupervisionState,
    action: GrantAction,
    task: Option<TaskId>,
    candidate: Option<&CommitRef>,
    amount: Option<u64>,
    now: DateTime<Utc>,
) -> CoreResult<AuthorizationGrant> {
    let covering = state
        .authorization_grants
        .iter()
        .filter(|grant| {
            grant.revoked_at.is_none()
                && grant.expires_at > now
                && !(grant.one_shot && grant.consumed_at.is_some())
                && grant.scope.actions.contains(&action)
                && !grant.scope.require_per_action_for.contains(&action)
                && grant.scope.tasks.as_ref().is_none_or(|tasks| task.is_some_and(|t| tasks.contains(&t)))
                && grant
                    .scope
                    .candidates
                    .as_ref()
                    .is_none_or(|candidates| candidate.is_some_and(|c| candidates.contains(&c.commit_id)))
                && match action {
                    GrantAction::BudgetChange => amount
                        .zip(grant.scope.review_seconds_max)
                        .is_none_or(|(requested, ceiling)| requested <= ceiling as u64),
                    GrantAction::DeadlineExtend => amount
                        .zip(grant.scope.run_extension_hours_max)
                        .is_none_or(|(requested, ceiling)| requested <= ceiling),
                    _ => true,
                }
        })
        .max_by_key(|grant| {
            let implied_floor = if grant.scope.actions.contains(&GrantAction::ReviewWaive) {
                grant.scope.review_quorum_min.map_or(1, |floor| floor)
            } else { 0 };
            (grant.scope.actions.len(), implied_floor)
        })
        .cloned()
        .ok_or_else(|| invalid("no covering human authorization grant for this action"))?;
    Ok(covering)
}

/// Consume a one-shot grant, recording the exact action it authorized.
pub(super) fn consume_one_shot(state: &mut SupervisionState, grant_id: Uuid, now: DateTime<Utc>) {
    if let Some(grant) = state
        .authorization_grants
        .iter_mut()
        .find(|grant| grant.id == grant_id && grant.one_shot)
    {
        grant.consumed_at = Some(now);
    }
}

pub(super) fn delegated_authority(
    ctx: &SessionContext,
    run: &Run,
    state: &mut SupervisionState,
    request: &DelegatedPolicy,
    action: GrantAction,
    event: EventId,
) -> CoreResult<AuthorizationGrant> {
    if let Some(grant_id) = request.grant_id {
        return authorize(state, action, request.task_id, request.candidate.as_ref(), None, Utc::now())
            .and_then(|grant| if grant.id == grant_id { Ok(grant) } else { Err(invalid("cited grant is not the covering authority for this action")) });
    }
    // A batch may apply several changes under one instruction. Reuse any
    // covering grant already issued for this scope instead of duplicating it.
    if let Ok(covering) = authorize(state, action, request.task_id, request.candidate.as_ref(), None, Utc::now()) {
        return Ok(covering);
    }
    // A repeated, separately consumed repair instruction needs a fresh grant
    // even when its scope matches; otherwise an operational model failure
    // could be retried without a current human decision.
    let repeated_repair = action == GrantAction::AttemptRetry && request.repair.is_some();
    if !repeated_repair {
        if let Ok(covering) = authorize(state, action, request.task_id, request.candidate.as_ref(), None, Utc::now()) {
            return Ok(covering);
        }
    }
    let Some(source) = request.human_source.clone() else {
        return Err(invalid("supply a covering grant_id or the human instruction authorizing this change"));
    };
    let one_shot = GrantRequest {
        scope: GrantScope {
            actions: vec![action],
            tasks: request.task_id.map(|task| vec![task]),
            candidates: request.candidate.as_ref().map(|candidate| vec![candidate.commit_id.clone()]),
            review_seconds_max: request.review_seconds,
            run_extension_hours_max: request.extend_run_hours,
            review_quorum_min: request.review_quorum,
            require_per_action_for: vec![],
        },
        human_source: source,
        reason: request.reason.clone().unwrap_or_else(|| "Per-action delegated policy change".into()),
        expires_in_minutes: 30,
        one_shot: true,
    };
    let grant = issue_grant(ctx, run, state, &one_shot, event)?;
    authorize(state, action, request.task_id, request.candidate.as_ref(), None, Utc::now())
        .map(|covering| if covering.id == grant.id { covering } else { grant })
}

pub(super) fn apply_delegated(
    ctx: &SessionContext,
    run: &mut Run,
    state: &mut SupervisionState,
    request: &DelegatedPolicy,
    event: EventId,
) -> CoreResult<Vec<GrantAction>> {
    let mut actions = vec![];
    if request.extend_run_hours.is_some() { actions.push(GrantAction::DeadlineExtend); }
    if request.review_seconds.is_some() || request.worker_seconds.is_some() { actions.push(GrantAction::BudgetChange); }
    if request.review_quorum.is_some() { actions.push(GrantAction::ReviewWaive); }
    if request.attempts_per_label.is_some() { actions.push(GrantAction::AttemptRetry); }
    if request.max_review_rounds.is_some() || request.max_task_retries.is_some()
        || request.max_concurrent_assignments.is_some() { actions.push(GrantAction::BudgetChange); }
    if request.min_independent_reviewers.is_some() { actions.push(GrantAction::ReviewWaive); }
    if request.repair.is_some() { actions.push(GrantAction::AttemptRetry); }
    if !request.retry_timed_out.is_empty() { actions.push(GrantAction::ReviewRetry); }
    if actions.is_empty() { return Err(invalid("supply at least one delegated policy change")); }

    // One human instruction authorizes the whole batch. Resolve (or create) a
    // single covering grant carrying every requested ceiling, then apply each
    // change against it so a later, larger request cannot reuse a smaller one.
    if request.repair.is_some() && request.review_seconds.is_some() {
        return Err(invalid("repair and execution-budget changes must be separate human decisions"));
    }
    let review_ceiling = request.review_seconds.or(request.worker_seconds);
    let grant = if let Some(grant_id) = request.grant_id {
        let grant = state.authorization_grants.iter().find(|grant| grant.id == grant_id).cloned()
            .ok_or(CoreError::NotFound)?;
        if grant.revoked_at.is_some() || grant.expires_at <= Utc::now() || (grant.one_shot && grant.consumed_at.is_some()) {
            return Err(invalid("cited grant is expired, revoked or already consumed"));
        }
        if !actions.iter().all(|action| grant.scope.actions.contains(action)) {
            return Err(invalid("cited grant does not cover every requested change"));
        }
        grant
    } else {
        let Some(source) = request.human_source.clone() else {
            return Err(invalid("supply a covering grant_id or the human instruction authorizing this change"));
        };
        let one_shot = GrantRequest {
            scope: GrantScope {
                actions: actions.clone(),
                tasks: request.task_id.map(|task| vec![task]),
                candidates: request.candidate.as_ref().map(|candidate| vec![candidate.commit_id.clone()]),
                review_seconds_max: review_ceiling,
                run_extension_hours_max: request.extend_run_hours,
                review_quorum_min: request.review_quorum,
                require_per_action_for: vec![],
            },
            human_source: source,
            reason: request.reason.clone().unwrap_or_else(|| "Per-action delegated policy change".into()),
            expires_in_minutes: 30,
            one_shot: true,
        };
        issue_grant(ctx, run, state, &one_shot, event)?
    };

    if let Some(hours) = request.extend_run_hours {
        if !(1..=720).contains(&hours) { return Err(invalid("a run extension must be 1..720 hours")); }
        if grant.scope.tasks.is_some() || grant.scope.candidates.is_some() || grant.scope.require_per_action_for.contains(&GrantAction::DeadlineExtend) {
            return Err(invalid("a run extension requires run-wide human authorization for the deadline"));
        }
        if grant.scope.run_extension_hours_max.is_some_and(|ceiling| hours > ceiling) {
            return Err(invalid("run extension exceeds the amount this grant authorizes"));
        }
        run.deadline_extensions.push(crate::core::DeadlineExtension { grant_id: grant.id, hours,
            reason: request.reason.clone().unwrap_or_else(|| "Delegated run extension".into()), at: Utc::now() });
    }
    for seconds in [request.review_seconds, request.worker_seconds].into_iter().flatten() {
        if !(1..=86_400).contains(&seconds) {
            return Err(invalid("delegated duration must be 1 second to 24 hours"));
        }
        if grant.scope.review_seconds_max.is_some_and(|ceiling| seconds > ceiling) {
            return Err(invalid("duration exceeds the amount this grant authorizes"));
        }
        if request.review_seconds == Some(seconds) { run.review_seconds = Some(seconds); }
        else { run.worker_seconds = Some(seconds); }
    }
    if let Some(quorum) = request.review_quorum {
        if quorum > 16 {
            return Err(invalid("review quorum must be at most 16"));
        }
        // A quorum reduction is a waiver, not a spend: the grant must state the
        // floor it permits. An approved review grant alone cannot drop the gate.
        let floor = grant.scope.review_quorum_min.unwrap_or(u32::MAX);
        if quorum < floor {
            return Err(invalid("review quorum is below the floor authorized by this grant"));
        }
        state.review_quorum = Some(quorum);
    }
    if let Some(reviewers) = request.min_independent_reviewers {
        // Lowering a quorum waives review capacity: the grant must state the floor.
        if reviewers == 0 || reviewers > 16 {
            return Err(invalid("min_independent_reviewers must be 1..=16"));
        }
        let floor = grant.scope.review_quorum_min.unwrap_or(u32::MAX);
        if reviewers < floor {
            return Err(invalid("min_independent_reviewers is below the floor authorized by this grant"));
        }
        run.policy = Some(crate::core::RunPolicy {
            min_independent_reviewers: Some(reviewers),
            ..run.policy.unwrap_or(crate::core::RunPolicy {
                min_independent_reviewers: None, max_review_rounds: None,
                max_task_retries: None, max_concurrent_assignments: None,
            })
        });
    }
    for (value, field) in [
        (request.max_review_rounds, 0u8),
        (request.max_task_retries, 1u8),
        (request.max_concurrent_assignments, 2u8),
    ] {
        let Some(amount) = value else { continue };
        if amount == 0 || amount > 64 {
            return Err(invalid("run policy counts must be 1..=64"));
        }
        let mut policy = run.policy.unwrap_or(crate::core::RunPolicy {
            min_independent_reviewers: None, max_review_rounds: None,
            max_task_retries: None, max_concurrent_assignments: None,
        });
        match field {
            0 => policy.max_review_rounds = Some(amount),
            1 => policy.max_task_retries = Some(amount),
            _ => policy.max_concurrent_assignments = Some(amount),
        }
        run.policy = Some(policy);
    }
    if let Some(amount) = request.max_review_rounds { run.limits.max_review_rounds = amount; }
    if let Some(amount) = request.max_task_retries { run.limits.max_task_retries = amount; }
    if let Some(amount) = request.max_concurrent_assignments { run.limits.max_concurrent_assignments = amount; }
    if let Some(repair) = &request.repair {
        if !repair.authorize {
            return Err(invalid("a repair grant must explicitly authorize reopening the exact task budget"));
        }
        let task = request.task_id.ok_or_else(|| invalid("a repair grant requires the exact task"))?;
        if grant.scope.tasks.as_ref().is_none_or(|tasks| !tasks.contains(&task)) {
            return Err(invalid("a repair grant must name the exact task it reopens"));
        }
        state.attempt_budget_grants.push(AttemptBudgetGrant {
            grant_id: grant.id, task_id: task, previous_max_task_retries: run.limits.max_task_retries,
            previous_max_review_rounds: run.limits.max_review_rounds, mode: RepairMode::RetryOnce,
            human_source: grant.human_source.clone(), at: Utc::now(), consumed_at: None,
        });
    }
    if let Some(attempts) = request.attempts_per_label {
        if !(2..=8).contains(&attempts) { return Err(invalid("attempt allowance must be 2..8")); }
        state.attempts_per_label = Some(attempts);
    }
    for label in &request.retry_timed_out {
        bounded(label, 300, "worker label")?;
        let attempt = state.attempts.iter_mut().rev().find(|attempt| &attempt.label == label)
            .ok_or_else(|| invalid("retry names an unknown execution attempt"))?;
        if attempt.outcome != AttemptOutcome::TimedOut {
            return Err(invalid("only a terminal timed-out attempt can be retried by this operation"));
        }
        attempt.retry_authorized = Some(true);
    }
    consume_one_shot(state, grant.id, Utc::now());
    Ok(actions)
}
