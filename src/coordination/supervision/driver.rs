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
    let expected = json!({"binary":"/bin/sh","args":["-c",e["command"]],"cwd":e["cwd"],"prompt":null,
        "id":e["id"],"deadline":e["deadline"],"receipt":e["receipt"],"log":e["log"]});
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
        || e["outcome"]
            != if code == Some(0) {
                "succeeded"
            } else {
                "failed"
            }
        || time(&receipt, "finished_at")? < time(e, "started_at")?
        || time(&receipt, "finished_at")? > time(e, "deadline")?
        || time(e, "deadline")?
            > run.started_at + chrono::Duration::hours(run.limits.max_duration_hours as i64)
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
        + repair.retry_probes.len();
    if count == 0 || count > 32 {
        return Err(invalid("driver repair requires 1..32 explicit operations"));
    }
    let retained = authority::retained(db, run, state, guards)?;
    authority::quiescent(&retained)?;
    let (projection, revision) = db
        .load::<ControllerRecord>(EntityKind::ControllerRecord, &run.id.0.to_string())
        .map_err(storage)?
        .ok_or_else(|| invalid("driver repair requires a durable controller projection"))?;
    let mut record = projection.record;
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
                run.started_at + chrono::Duration::hours(run.limits.max_duration_hours as i64),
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
    if !repair.retry_probes.is_empty() {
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
