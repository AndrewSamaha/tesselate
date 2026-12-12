//! Controller-owned previews and execution ledger. Files and PIDs are observations only.
use super::*;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Preview {
    pub id: Uuid,
    pub hash: String,
    pub specification: Specification,
    pub classification: Amendment,
    pub adoption: bool,
    pub context: Value,
    pub retained: Value,
    pub evidence_version: String,
    pub answer: Option<PreviewAnswer>,
    pub applied_revision: Option<u32>,
    #[serde(default)]
    pub applied_event: Option<EventId>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PreviewAnswer {
    pub approve: bool,
    pub human_source: String,
    pub actor: ActorId,
    pub at: DateTime<Utc>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ActionIntent {
    pub id: String,
    #[serde(default)]
    pub applied_event: Option<EventId>,
    pub checkpoint_id: Uuid,
    pub spec_revision: u32,
    pub task_id: Option<TaskId>,
    #[serde(default)]
    pub task_revision: Option<i64>,
    pub candidate: Option<CommitRef>,
    pub decision: Proposal,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum AttemptOutcome {
    Reserved,
    Running,
    Succeeded,
    Failed,
    TimedOut,
    Unknown,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ExecutionAttempt {
    pub id: Uuid,
    pub label: String,
    pub role: String,
    pub started_at: DateTime<Utc>,
    pub deadline_at: DateTime<Utc>,
    pub outcome: AttemptOutcome,
    pub receipt: Option<String>,
}

fn retained(
    db: &Database,
    run: &Run,
    state: &SupervisionState,
    guards: &mut Vec<StatePrecondition>,
) -> CoreResult<Value> {
    let mut records = serde_json::Map::new();
    let scope = EntityScope {
        run_id: Some(run.id.0.to_string()),
        ..Default::default()
    };
    for kind in [
        EntityKind::Task,
        EntityKind::Assignment,
        EntityKind::AssignmentLease,
        EntityKind::Workspace,
        EntityKind::WorkspaceCommit,
        EntityKind::ReviewRound,
        EntityKind::Review,
        EntityKind::GitOperation,
        EntityKind::FindingDisposition,
        EntityKind::HumanRequest,
    ] {
        let page: Page<Value> = db
            .list_entities(
                kind,
                &scope,
                PageRequest {
                    limit: 500,
                    after: None,
                },
            )
            .map_err(storage)?;
        if page.items.len() >= 500 {
            return Err(invalid("preview evidence capacity exhausted"));
        }
        for v in &page.items {
            let id = v.get("task").unwrap_or(v)["id"].as_str();
            if let Some(id) = id {
                if let Some((_, rev)) = db.load::<Value>(kind, id).map_err(storage)? {
                    guards.push(StatePrecondition {
                        kind,
                        id: id.to_owned(),
                        expected_revision: rev,
                    });
                }
            }
        }
        records.insert(format!("{kind:?}"), json!(page.items));
    }
    // Driver attachments, heartbeat/session renewal, previews, and their answers are not work evidence.
    Ok(
        json!({"records":records, "run_id":run.id,"started_at":run.started_at,"limits":run.limits,
        "status":run.status,"reviewed_commits":run.reviewed_commits,"outstanding_integration_steps":run.outstanding_integration_steps,
        "specification_hash":state.revisions.last().map(|r| &r.hash),
        "instructions":state.instructions,"deliveries":state.deliveries,"checks":state.evidence,"attempts":state.attempts}),
    )
}
fn quiescent(retained: &Value) -> CoreResult<()> {
    for value in retained["records"]["Task"].as_array().into_iter().flatten() {
        let t = value.get("task").unwrap_or(value);
        if ["assigned", "coding"].contains(&t["status"].as_str().unwrap_or("")) {
            return Err(invalid("reconciliation-blocked: assigned/coding task must be released through checked operations first"));
        }
    }
    for value in retained["records"]["GitOperation"]
        .as_array()
        .into_iter()
        .flatten()
    {
        if !["recorded", "cleaned"].contains(&value["checkpoint"].as_str().unwrap_or("")) {
            return Err(invalid("reconciliation-blocked: unresolved Git intent; preserve work and reconcile Git first"));
        }
    }
    if retained["attempts"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|a| ["reserved", "running", "unknown"].contains(&a["outcome"].as_str().unwrap_or("")))
    {
        return Err(invalid(
            "reconciliation-blocked: live or ambiguous execution attempt",
        ));
    }
    Ok(())
}

pub(super) fn apply(
    db: &Database,
    ctx: &SessionContext,
    run: &Run,
    state: &mut SupervisionState,
    command: &Command,
    guards: &mut Vec<StatePrecondition>,
    changes: &mut Vec<StateChange>,
) -> CoreResult<()> {
    match command {
        Command::Preview {
            id,
            specification,
            classification,
            adoption,
            context,
        } => {
            validate_spec(specification)?;
            if *adoption != state.revisions.is_empty() {
                return Err(invalid(
                    "use explicit adoption only for an unsupervised legacy run",
                ));
            }
            if matches!(classification, Amendment::Initial | Amendment::Policy) {
                return Err(invalid("initial/policy changes are not authorized by a product preview; policy authority is required"));
            }
            if let Some(prior) = state.revisions.last() {
                if prior.content.phase != specification.phase
                    && *classification != Amendment::ImplementationAuthorization
                {
                    return Err(invalid(
                        "phase transition requires implementation authorization",
                    ));
                }
                if prior.content.verification != specification.verification {
                    return Err(invalid(
                        "verification changes require a separate policy-authorized operation",
                    ));
                }
            }
            if serde_json::to_vec(context).map_err(serialization)?.len() > 16 * 1024 {
                return Err(invalid("preview context too large; no scope was truncated"));
            }
            let retained = retained(db, run, state, guards)?;
            quiescent(&retained)?;
            for value in retained["records"]["Task"].as_array().into_iter().flatten() {
                let t = value.get("task").unwrap_or(value);
                let task: Task = serde_json::from_value(t.clone()).map_err(serialization)?;
                let spent = retained["records"]["ReviewRound"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|r| r["task_id"] == json!(task.id))
                    .filter_map(|r| r["round"].as_u64())
                    .max()
                    .unwrap_or(0);
                if task.attempts > run.limits.max_task_retries
                    || spent >= run.limits.max_review_rounds as u64
                {
                    return Err(invalid("adoption/amendment reconciliation is budget-blocked; no attempts, review rounds or run clock may be reset"));
                }
            }
            let evidence_version = digest(&retained)?;
            let hash = digest(&(
                id,
                specification,
                classification,
                adoption,
                context,
                &retained,
            ))?;
            if let Some(p) = state.previews.iter().find(|p| p.id == *id) {
                if p.hash == hash {
                    return Ok(());
                }
                return Err(invalid(
                    "immutable preview ID already exists with different content",
                ));
            }
            state.previews.push(Preview {
                id: *id,
                hash,
                specification: specification.clone(),
                classification: *classification,
                adoption: *adoption,
                context: context.clone(),
                retained,
                evidence_version,
                answer: None,
                applied_revision: None,
                applied_event: None,
            });
        }
        Command::ResolvePreview {
            preview_id,
            preview_hash,
            approve,
            human_source,
        } => {
            bounded(human_source, 2000, "human source")?;
            let p = state
                .previews
                .last()
                .filter(|p| p.id == *preview_id && p.hash == *preview_hash)
                .ok_or_else(|| {
                    invalid("stale or superseded preview; show the full current preview again")
                })?;
            if p.applied_revision.is_some() {
                return Err(invalid("preview already applied"));
            }
            if let Some(answer) = &p.answer {
                if answer.approve == *approve
                    && answer.human_source == *human_source
                    && answer.actor == ctx.actor_id()
                {
                    return Ok(());
                }
                return Err(invalid("preview already answered differently"));
            }
            if digest(&retained(db, run, state, guards)?)? != p.evidence_version {
                return Err(invalid("stale preview evidence"));
            }
            state.previews.last_mut().unwrap().answer = Some(PreviewAnswer {
                approve: *approve,
                human_source: human_source.clone(),
                actor: ctx.actor_id(),
                at: Utc::now(),
            });
        }
        Command::ApplyPreview {
            preview_id,
            preview_hash,
        } => {
            let p = state
                .previews
                .last()
                .filter(|p| p.id == *preview_id && p.hash == *preview_hash)
                .ok_or_else(|| invalid("stale or superseded preview"))?
                .clone();
            if p.applied_revision.is_some() {
                return Ok(());
            }
            if !p.answer.as_ref().is_some_and(|a| a.approve) {
                return Err(invalid("preview has no explicitly approving human outcome"));
            }
            if digest(&retained(db, run, state, guards)?)? != p.evidence_version {
                return Err(invalid(
                    "preview evidence changed after answer; renewed approval required",
                ));
            }
            quiescent(&p.retained)?;
            // Invalidating acceptance never discards commits, attempts, round history, or pinned budgets.
            for value in p.retained["records"]["Task"]
                .as_array()
                .into_iter()
                .flatten()
            {
                let t = value.get("task").unwrap_or(value);
                let task: Task = serde_json::from_value(t.clone()).map_err(serialization)?;
                if matches!(
                    task.status,
                    TaskStatus::Completed | TaskStatus::InReview | TaskStatus::Submitted
                ) {
                    let (mut record, rev): (Value, i64) = db
                        .load(EntityKind::Task, &task.id.0.to_string())
                        .map_err(storage)?
                        .ok_or(CoreError::NotFound)?;
                    let t = if record.get("task").is_some() {
                        &mut record["task"]
                    } else {
                        &mut record
                    };
                    t["status"] = json!(TaskStatus::RevisionRequired);
                    t["result"] = json!("Current specification requires a new budgeted assignment and independent review; prior commits remain historical.");
                    if record.get("task").is_some() {
                        record["final_disposition"] = Value::Null;
                    }
                    changes.push(
                        StateChange::update(
                            EntityKind::Task,
                            task.id.0.to_string(),
                            EntityScope {
                                project_id: Some(run.project_id.0.to_string()),
                                run_id: Some(run.id.0.to_string()),
                                task_id: Some(task.id.0.to_string()),
                                ..Default::default()
                            },
                            rev,
                            &record,
                        )
                        .map_err(storage)?,
                    );
                }
            }
            let n = state.revisions.last().map_or(1, |r| r.revision + 1);
            let mut r = revision(
                p.specification,
                n,
                ctx,
                format!("preview:{}:{}", p.id, p.hash),
                p.classification,
            )?;
            r.authorization = Some(p.id);
            state.delivered_candidate = None;
            state.revisions.push(r);
            state.previews.last_mut().unwrap().applied_revision = Some(n);
        }
        Command::ReserveAttempt { attempt } => {
            bounded(&attempt.label, 300, "worker label")?;
            bounded(&attempt.role, 100, "worker role")?;
            if let Some(prior) = state.attempts.iter().find(|a| a.id == attempt.id) {
                if prior.label == attempt.label
                    && prior.started_at == attempt.started_at
                    && prior.deadline_at == attempt.deadline_at
                {
                    return Ok(());
                }
                return Err(invalid("attempt identity reused"));
            }
            let run_deadline =
                run.started_at + chrono::Duration::hours(run.limits.max_duration_hours as i64);
            if attempt.outcome != AttemptOutcome::Reserved
                || attempt.receipt.is_some()
                || attempt.started_at > Utc::now() + chrono::Duration::seconds(5)
                || attempt.deadline_at <= Utc::now()
                || attempt.deadline_at <= attempt.started_at
                || attempt.deadline_at > run_deadline
                || attempt.deadline_at - attempt.started_at > chrono::Duration::hours(2)
            {
                return Err(invalid(
                    "invalid immutable attempt deadline or initial state",
                ));
            }
            if state
                .attempts
                .iter()
                .filter(|a| a.label == attempt.label)
                .count()
                >= 2
            {
                return Err(invalid("two-attempt hard retry budget exhausted"));
            }
            if state
                .attempts
                .iter()
                .filter(|a| {
                    matches!(
                        a.outcome,
                        AttemptOutcome::Reserved
                            | AttemptOutcome::Running
                            | AttemptOutcome::Unknown
                    )
                })
                .count()
                >= run.limits.max_concurrent_assignments as usize
            {
                return Err(invalid(
                    "global execution capacity exhausted or unknown attempt needs reconciliation",
                ));
            }
            state.attempts.push(attempt.clone());
        }
        Command::FinishAttempt {
            attempt_id,
            outcome,
            receipt,
            finished_at,
        } => {
            bounded(receipt, 2000, "attempt receipt")?;
            if matches!(outcome, AttemptOutcome::Reserved | AttemptOutcome::Running) {
                return Err(invalid("terminal outcome required"));
            }
            let a = state
                .attempts
                .iter_mut()
                .find(|a| a.id == *attempt_id)
                .ok_or(CoreError::NotFound)?;
            if *finished_at < a.started_at
                || *finished_at > Utc::now() + chrono::Duration::seconds(5)
                || (*outcome == AttemptOutcome::Succeeded && *finished_at > a.deadline_at)
            {
                return Err(invalid(
                    "terminal outcome violates immutable attempt deadline",
                ));
            }
            if !matches!(
                a.outcome,
                AttemptOutcome::Reserved | AttemptOutcome::Running | AttemptOutcome::Unknown
            ) {
                if a.outcome == *outcome && a.receipt.as_ref() == Some(receipt) {
                    return Ok(());
                }
                return Err(invalid("terminal attempt outcome is immutable"));
            }
            a.outcome = *outcome;
            a.receipt = Some(receipt.clone());
        }
        Command::Startup {
            attempt_id,
            manifest_hash,
        } => {
            let current = state.current().revision;
            let d = state
                .deliveries
                .iter_mut()
                .find(|d| d.attempt_id == *attempt_id)
                .ok_or(CoreError::NotFound)?;
            if d.spec_revision != current || d.blocked || d.manifest_hash != *manifest_hash {
                return Err(invalid("stale or mismatched startup receipt"));
            }
            d.startup_acknowledged = true;
        }
        _ => unreachable!(),
    }
    Ok(())
}

pub(super) fn validate_candidate(
    db: &Database,
    run: &Run,
    task: Option<TaskId>,
    commit: &CommitRef,
) -> CoreResult<()> {
    validate_commit(commit)?;
    let (repository, _): (Repository, i64) = db
        .load(EntityKind::Repository, &commit.repository_id.0.to_string())
        .map_err(storage)?
        .ok_or(CoreError::NotFound)?;
    if repository.project_id != run.project_id {
        return Err(CoreError::Forbidden);
    }
    if let Some(task) = task {
        let (v, _): (Value, i64) = db
            .load(EntityKind::Task, &task.0.to_string())
            .map_err(storage)?
            .ok_or(CoreError::NotFound)?;
        let t = v.get("task").unwrap_or(&v);
        let refs: Vec<CommitRef> =
            serde_json::from_value(t["submitted_commits"].clone()).map_err(serialization)?;
        if !refs.contains(commit) && !refs.is_empty() {
            return Err(invalid("candidate is not captured for this task"));
        }
    }
    Ok(())
}

pub(super) fn resolve_findings(
    db: &Database,
    run: &Run,
    state: &mut SupervisionState,
    resolution: &FindingResolution,
) -> CoreResult<()> {
    if let Some(prior) = state
        .resolutions
        .iter()
        .find(|r| r.action_id == resolution.action_id)
    {
        if prior == resolution {
            return Ok(());
        }
        return Err(invalid("finding resolution identity conflict"));
    }
    let action = state
        .actions
        .iter()
        .find(|a| a.id == resolution.action_id && a.spec_revision == state.current().revision)
        .ok_or(CoreError::NotFound)?;
    let task = action
        .task_id
        .ok_or_else(|| invalid("correction lacks task scope"))?;
    let before = action
        .candidate
        .as_ref()
        .ok_or_else(|| invalid("correction lacks candidate"))?;
    validate_candidate(db, run, Some(task), &resolution.candidate)?;
    if before == &resolution.candidate {
        return Err(invalid("correction needs a later candidate"));
    }
    let rounds: Page<ReviewRound> = db
        .list_entities(
            EntityKind::ReviewRound,
            &EntityScope {
                task_id: Some(task.0.to_string()),
                run_id: Some(run.id.0.to_string()),
                ..Default::default()
            },
            PageRequest {
                limit: 500,
                after: None,
            },
        )
        .map_err(storage)?;
    let latest = rounds
        .items
        .iter()
        .max_by_key(|r| r.round)
        .ok_or(CoreError::NotFound)?;
    if !latest.commit_refs.contains(&resolution.candidate) {
        return Err(invalid("resolution candidate is not the current round"));
    }
    let reviews: Page<Review> = db
        .list_entities(
            EntityKind::Review,
            &EntityScope {
                task_id: Some(task.0.to_string()),
                run_id: Some(run.id.0.to_string()),
                ..Default::default()
            },
            PageRequest {
                limit: 500,
                after: None,
            },
        )
        .map_err(storage)?;
    let passes: std::collections::HashSet<_> = reviews
        .items
        .iter()
        .filter(|r| {
            r.round_id == latest.id && r.passed && r.unverified.is_empty() && r.findings.is_empty()
        })
        .map(|r| r.reviewer)
        .collect();
    if passes.len() < 2 {
        return Err(invalid(
            "resolution needs fresh independent passing reviews",
        ));
    }
    let ids: Vec<_> = action
        .decision
        .finding_groups
        .iter()
        .flat_map(|g| g.finding_ids.iter())
        .collect();
    let behavioral = action.decision.finding_groups.iter().any(|g| {
        matches!(
            g.classification,
            FindingClass::ImplementationDefect | FindingClass::Duplicate
        )
    });
    if behavioral {
        for (purpose, candidate, passing) in [
            (CheckPurpose::RegressionBefore, before, false),
            (CheckPurpose::RegressionAfter, &resolution.candidate, true),
        ] {
            if !state.evidence.iter().any(|e| {
                e.spec_revision == state.current().revision
                    && e.candidate == *candidate
                    && e.purpose == purpose
                    && !e.dirty
                    && (e.exit_code == 0) == passing
                    && resolution.evidence_ids.contains(&e.id)
                    && ids.iter().all(|id| e.finding_ids.contains(id))
            }) {
                return Err(invalid("behavioral resolution requires exact fail-before/pass-after controller evidence or a separately authorized verification alternative"));
            }
        }
    }
    state.resolutions.push(resolution.clone());
    Ok(())
}
