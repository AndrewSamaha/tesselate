//! Controller-owned previews and execution ledger. Files and PIDs are observations only.
use super::*;
use std::path::Path;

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
    Interrupted,
    TimedOut,
    Unknown,
}
/// Default hard ceiling for one attempt, in seconds.
pub const DEFAULT_ATTEMPT_SECONDS: u32 = 7_200;
/// Default review allowance when supervision is enabled without an explicit cap.
pub const DEFAULT_REVIEW_SECONDS: u32 = 1_200;
/// Default checkpoint assessment allowance when supervision is enabled.
pub const DEFAULT_CHECKPOINT_SECONDS: u32 = 120;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ExecutionAttempt {
    pub id: Uuid,
    pub label: String,
    pub role: String,
    #[serde(default)]
    pub task_id: Option<TaskId>,
    #[serde(default)]
    pub recovery: Option<Value>,
    pub started_at: DateTime<Utc>,
    pub deadline_at: DateTime<Utc>,
    pub outcome: AttemptOutcome,
    #[serde(default, skip_serializing_if = "is_false")]
    pub launch_fenced: bool,
    pub receipt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retry_authorized: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct RegressionPlan {
    pub id: String,
    pub action_id: String,
    pub finding_ids: Vec<FindingId>,
    pub source: CommitRef,
    pub path: String,
    pub command: String,
    pub content: String,
    pub payload_hash: String,
}
pub(super) fn register_regression(
    db: &Database,
    run: &Run,
    state: &mut SupervisionState,
    plan: &RegressionPlan,
) -> CoreResult<()> {
    if let Some(prior) = state.regression_plans.iter().find(|p| p.id == plan.id) {
        return if prior == plan {
            Ok(())
        } else {
            Err(invalid("immutable regression plan identity conflict"))
        };
    }
    // A correction recorded under an earlier specification revision still owns the
    // findings it raised: an amendment does not retire them, and the regression the
    // coder wrote is evidence about that same correction. Requiring the current
    // revision rejected a valid footer with a bare "resource not found".
    let action = state
        .actions
        .iter()
        .find(|a| a.id == plan.action_id && matches!(a.decision.decision, Action::Correct { .. }))
        .ok_or_else(|| {
            invalid(format!(
                "regression names correction {} which is not a recorded correction on this run",
                plan.action_id
            ))
        })?;
    let task = action
        .task_id
        .ok_or_else(|| invalid("regression needs task scope"))?;
    validate_candidate(db, run, Some(task), &plan.source)?;
    let name = plan
        .path
        .strip_prefix(".tesselate-regressions/")
        .ok_or_else(|| invalid("regression payload must use the confined test directory"))?;
    if name.is_empty()
        || name.starts_with('.')
        || name.contains('/')
        || !name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
        || ![".cjs", ".mjs", ".js", ".ts"]
            .iter()
            .any(|ext| name.ends_with(ext))
        || ![format!("node {}", plan.path), format!("bun {}", plan.path)].contains(&plan.command)
        || plan.content.is_empty()
        || plan.content.len() > 64 * 1024
        || plan.payload_hash != format!("{:x}", Sha256::digest(plan.content.as_bytes()))
        || plan.id
            != digest(&(
                &plan.action_id,
                &plan.source,
                &plan.command,
                &plan.path,
                &plan.payload_hash,
            ))?
        || plan.finding_ids.is_empty()
        || !plan.finding_ids.iter().all(|id| {
            action
                .decision
                .finding_groups
                .iter()
                .any(|g| g.finding_ids.contains(id))
        })
    {
        return Err(invalid("invalid scoped immutable regression payload"));
    }
    state.regression_plans.push(plan.clone());
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct AlternativeRequest {
    pub id: Uuid,
    pub action_id: String,
    pub finding_ids: Vec<FindingId>,
    pub candidate: CommitRef,
    pub reproduction: String,
    pub infeasible_reason: String,
    pub before_observation: String,
    pub after_observation: String,
    pub evidence_refs: Vec<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct VerificationAlternative {
    pub request: AlternativeRequest,
    pub hash: String,
    pub spec_revision: u32,
    pub evidence_version: String,
    pub answer: Option<PreviewAnswer>,
}

pub(super) fn retained(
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
    let mut validation_executions = Vec::new();
    if let Some((projection, revision)) = db
        .load::<ControllerRecord>(EntityKind::ControllerRecord, &run.id.0.to_string())
        .map_err(storage)?
    {
        guards.push(StatePrecondition {
            kind: EntityKind::ControllerRecord,
            id: run.id.0.to_string(),
            expected_revision: revision,
        });
        let record = &projection.record;
        let mut add = |scope: String, state: &Value| {
            if let Some(execution) = state.get("validation_execution").filter(|v| !v.is_null()) {
                validation_executions.push(json!({"scope":scope,"execution":execution}));
            }
        };
        add("integration".into(), record);
        for (name, lane) in record
            .pointer("/graph/lanes")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
        {
            add(format!("graph:{name}"), lane);
        }
        for (index, lane) in record
            .pointer("/comparison/lanes")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .enumerate()
        {
            add(format!("candidate:{index}"), lane);
        }
        for (name, probe) in record
            .get("probes")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
        {
            add(format!("probe:{name}"), probe);
        }
    }
    // Driver attachments, heartbeat/session renewal, previews, and their answers are not work evidence.
    Ok(
        json!({"records":records, "run_id":run.id,"started_at":run.started_at,"limits":run.limits,
        "validation_executions":validation_executions,"status":run.status,"reviewed_commits":run.reviewed_commits,"outstanding_integration_steps":run.outstanding_integration_steps,
        "specification_hash":state.revisions.last().map(|r| &r.hash), "legacy_specification":state.legacy_specification,
        "instructions":state.instructions,"deliveries":state.deliveries,"checks":state.evidence,"attempts":state.attempts.iter().map(|a| { let mut public=a.clone();public.recovery=None;public }).collect::<Vec<_>>(),"regression_plans":state.regression_plans,"resolutions":state.resolutions}),
    )
}
/// A bare "too large" forces the operator to measure by hand. Report the limit,
/// the total, each component's share, and which graph briefs dominate, so the
/// person knows whether to shorten prose or change policy.
fn preview_context_oversize(context: &Value, graph_only: bool) -> CoreResult<Option<String>> {
    // Approving a graph change means reviewing node ids, roles and briefs; the
    // evidence that produced earlier results is not part of that decision. A
    // specification review keeps the tighter ceiling.
    const LIMIT: usize = 16 * 1024;
    let limit = if graph_only { 48 * 1024 } else { LIMIT };
    let total = serde_json::to_vec(context).map_err(serialization)?.len();
    if total <= limit {
        return Ok(None);
    }
    let len = |value: &Value| serde_json::to_vec(value).map(|bytes| bytes.len()).unwrap_or(0);
    let mut parts: Vec<(&str, usize)> = context
        .as_object()
        .into_iter()
        .flatten()
        .map(|(key, value)| (key.as_str(), len(value)))
        .collect();
    parts.sort_unstable_by(|left, right| right.1.cmp(&left.1));
    let shares: Vec<String> = parts
        .iter()
        .filter(|(_, bytes)| *bytes > 0)
        .map(|(key, bytes)| format!("{key}={bytes}"))
        .collect();
    let mut briefs: Vec<(String, usize)> = context
        .get("graph")
        .and_then(|graph| graph.get("nodes"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|node| {
            (
                node.get("id").and_then(Value::as_str).unwrap_or("?").to_owned(),
                node.get("brief").and_then(Value::as_str).map_or(0, str::len),
            )
        })
        .collect();
    briefs.sort_unstable_by(|left, right| right.1.cmp(&left.1));
    let largest: Vec<String> = briefs
        .iter()
        .filter(|(_, bytes)| *bytes > 0)
        .take(4)
        .map(|(id, bytes)| format!("{id}={bytes}"))
        .collect();
    let duplicated = context.get("graph").zip(context.get("original_graph"))
        .is_some_and(|(graph, original)| graph == original);
    Ok(Some(format!(
        "preview context is {total} bytes, over the {limit} limit by {}; no scope was truncated. Components: {}.          Largest node briefs: {}. {} Shorten the named briefs or reduce the graph; the context is regenerated from          the proposal, not hand-edited.",
        total - limit,
        shares.join(", "),
        if largest.is_empty() { "(none)".to_owned() } else { largest.join(", ") },
        if duplicated {
            "graph and original_graph are identical, so this context ships the graph twice; de-duplicate or shorten briefs."
        } else {
            ""
        }
    )))
}

pub(super) fn quiescent(retained: &Value) -> CoreResult<()> {
    if retained["validation_executions"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|v| {
            !v["execution"]["terminal"].is_object()
                || !["succeeded", "failed", "timed_out"]
                    .contains(&v["execution"]["outcome"].as_str().unwrap_or(""))
        })
    {
        return Err(invalid("reconciliation-blocked: live or ambiguous validation execution must reach its verified terminal receipt first"));
    }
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
        Command::PreviewAlternative { alternative } => {
            for text in [
                &alternative.reproduction,
                &alternative.infeasible_reason,
                &alternative.before_observation,
                &alternative.after_observation,
            ] {
                bounded(text, 4000, "reproduction/alternative evidence")?;
            }
            let action = state
                .actions
                .iter()
                .find(|a| {
                    a.id == alternative.action_id
                        && a.spec_revision == state.current().revision
                        && matches!(a.decision.decision, Action::Correct { .. })
                })
                .ok_or(CoreError::NotFound)?;
            validate_candidate(db, run, action.task_id, &alternative.candidate)?;
            if action.candidate.as_ref() == Some(&alternative.candidate)
                || alternative.finding_ids.is_empty()
                || alternative.evidence_refs.is_empty()
                || alternative.evidence_refs.len() > 16
                || alternative.finding_ids.iter().any(|id| {
                    !action
                        .decision
                        .finding_groups
                        .iter()
                        .any(|g| g.finding_ids.contains(id))
                })
            {
                return Err(invalid("alternative needs exact later candidate, scoped findings and attributed reproduction evidence"));
            }
            let reviews: Page<Review> = db
                .list_entities(
                    EntityKind::Review,
                    &EntityScope {
                        run_id: Some(run.id.0.to_string()),
                        task_id: action.task_id.map(|t| t.0.to_string()),
                        ..Default::default()
                    },
                    PageRequest {
                        limit: 500,
                        after: None,
                    },
                )
                .map_err(storage)?;
            if alternative.evidence_refs.iter().any(|id| {
                !reviews.items.iter().any(|r| r.id.0.to_string() == *id)
                    && !state.evidence.iter().any(|e| e.id == *id)
            }) {
                return Err(invalid("alternative references must identify recorded scoped reviews or controller checks"));
            }
            let retained = retained(db, run, state, guards)?;
            let evidence_version = digest(&retained)?;
            let hash = digest(&(alternative, state.current().revision, &evidence_version))?;
            if let Some(prior) = state
                .verification_alternatives
                .iter()
                .find(|a| a.request.id == alternative.id)
            {
                if prior.hash == hash {
                    return Ok(());
                }
                return Err(invalid("immutable alternative identity conflict"));
            }
            state
                .verification_alternatives
                .push(VerificationAlternative {
                    request: alternative.clone(),
                    hash,
                    spec_revision: state.current().revision,
                    evidence_version,
                    answer: None,
                });
        }
        Command::ResolveAlternative {
            preview_id,
            preview_hash,
            approve,
            human_source,
        } => {
            bounded(human_source, 2000, "human alternative source")?;
            let p = state
                .verification_alternatives
                .last()
                .filter(|p| {
                    p.request.id == *preview_id
                        && p.hash == *preview_hash
                        && p.spec_revision == state.current().revision
                })
                .ok_or_else(|| invalid("stale or superseded verification alternative"))?;
            if let Some(answer) = &p.answer {
                if answer.approve == *approve
                    && answer.human_source == *human_source
                    && answer.actor == ctx.actor_id()
                {
                    return Ok(());
                }
                return Err(invalid("alternative already answered differently"));
            }
            if digest(&retained(db, run, state, guards)?)? != p.evidence_version {
                return Err(invalid(
                    "changed alternative evidence requires renewed approval",
                ));
            }
            state.verification_alternatives.last_mut().unwrap().answer = Some(PreviewAnswer {
                approve: *approve,
                human_source: human_source.clone(),
                actor: ctx.actor_id(),
                at: Utc::now(),
            });
        }
        Command::PinLegacySpecification { specification } => {
            if !state.revisions.is_empty()
                || specification["validation_command"]
                    .as_str()
                    .is_none_or(|s| s.trim().is_empty())
            {
                return Err(invalid(
                    "legacy approved specification snapshot required before adoption",
                ));
            }
            if let Some(prior) = &state.legacy_specification {
                if prior != specification {
                    return Err(invalid("legacy approved specification is immutable; renewed policy authority required"));
                }
            } else {
                state.legacy_specification = Some(specification.clone());
            }
        }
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
            if *adoption
                && state
                    .legacy_specification
                    .as_ref()
                    .and_then(|s| s["validation_command"].as_str())
                    != Some(specification.verification.as_str())
            {
                return Err(invalid("adoption must preserve the pinned legacy verification command; separate policy authority required"));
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
            let graph_only = state
                .revisions
                .last()
                .is_some_and(|current| current.content == *specification);
            if let Some(breakdown) = preview_context_oversize(context, graph_only)? {
                return Err(invalid(breakdown));
            }
            let retained = retained(db, run, state, guards)?;
            quiescent(&retained)?;
            // A graph-only change alters which assignments run, not what is required, so
            // it must not consume the guarantee that a specification amendment cannot
            // grant itself fresh attempts. Only a content change is budget-checked.
            let content_changed = state
                .revisions
                .last()
                .is_none_or(|current| current.content != *specification);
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
                if content_changed
                    && (task.attempts > run.limits.max_task_retries
                        || spent >= run.limits.max_review_rounds as u64)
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
            dispatch_state_guard(
                state,
                attempt.task_id,
                matches!(attempt.role.as_str(), "coder" | "reviewer"),
            )?;
            bounded(&attempt.label, 300, "worker label")?;
            bounded(&attempt.role, 100, "worker role")?;
            if let Some(prior) = state.attempts.iter().find(|a| a.id == attempt.id) {
                if prior.label == attempt.label
                    && prior.launch_fenced == attempt.launch_fenced
                    && prior.started_at == attempt.started_at
                    && prior.deadline_at == attempt.deadline_at
                {
                    return Ok(());
                }
                return Err(invalid("attempt identity reused"));
            }
            if attempt.role == "supervisor" {
                if let Some(c) = state.checkpoints.iter().find(|c| attempt.label.starts_with(&format!("supervisor-{}-", c.id))) {
                    if c.assessment_deadline_at.is_some_and(|d| attempt.deadline_at > d) {
                        return Err(invalid("attempt exceeds approved replacement assessment window"));
                    }
                }
            }
            let run_deadline =
                run.effective_deadline();
            if attempt.outcome != AttemptOutcome::Reserved
                || attempt.receipt.is_some()
                || attempt.started_at > Utc::now() + chrono::Duration::seconds(5)
                || attempt.deadline_at <= Utc::now()
                || attempt.deadline_at <= attempt.started_at
                || attempt.deadline_at > run_deadline
                || attempt.deadline_at - attempt.started_at > attempt_ceiling(state, run, &attempt)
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
                >= state.attempts_per_label.unwrap_or(2) as usize
            {
                return Err(invalid("hard retry budget exhausted"));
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
        Command::BeginAttemptLaunch { attempt_id } => {
            let attempt = state.attempts.iter().find(|a| a.id == *attempt_id).ok_or(CoreError::NotFound)?;
            if !attempt.launch_fenced || attempt.outcome != AttemptOutcome::Reserved || attempt.deadline_at <= Utc::now() {
                return Err(invalid("launch fence requires an open fenced reservation before its deadline"));
            }
            let needs_delivery = matches!(attempt.role.as_str(), "coder" | "reviewer");
            dispatch_state_guard(state, attempt.task_id, needs_delivery)?;
            if needs_delivery && !state.deliveries.iter().any(|d| {
                d.attempt_id == *attempt_id && d.stock && !d.blocked && d.spec_revision == state.current().revision
                    && Some(d.task_id) == attempt.task_id && d.prompt.is_some()
            }) {
                return Err(invalid("launch fence requires the current bound worker prompt"));
            }
            state.attempts.iter_mut().find(|a| a.id == *attempt_id).expect("attempt checked above").outcome = AttemptOutcome::Running;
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
            if a.launch_fenced && a.outcome == AttemptOutcome::Reserved && *outcome == AttemptOutcome::Succeeded {
                return Err(invalid("successful output requires crossing the launch fence"));
            }
            a.outcome = *outcome;
            a.receipt = Some(receipt.clone());
            if *outcome == AttemptOutcome::Succeeded {
                consume_coder_attempt_grant(state, *attempt_id);
            }
        }
        Command::ReconcileAttempt { attempt_id } => {
            let a = state
                .attempts
                .iter()
                .find(|a| a.id == *attempt_id)
                .ok_or(CoreError::NotFound)?;
            if !matches!(
                a.outcome,
                AttemptOutcome::Reserved | AttemptOutcome::Running | AttemptOutcome::Unknown
            ) {
                return Ok(());
            }
            if let Some(receipt) = driver::projected_terminal_success(db, run, state, a, guards)? {
                bounded(&receipt, 2000, "attempt receipt")?;
                let a = state.attempts.iter_mut().find(|a| a.id == *attempt_id).expect("attempt checked above");
                a.outcome = AttemptOutcome::Succeeded;
                a.receipt = Some(receipt);
                consume_coder_attempt_grant(state, *attempt_id);
                return Ok(());
            }
            let observed_launch = state.deliveries.iter().any(|d| d.attempt_id == *attempt_id && d.has_launch_evidence());
            let fenced_prelaunch = a.launch_fenced && a.outcome == AttemptOutcome::Reserved && !observed_launch;
            if a.deadline_at > Utc::now() && a.receipt.is_none() && !fenced_prelaunch {
                return Err(invalid(format!(
                    "reconciliation-blocked: attempt {} ({}, {}) is inside its deadline {} and has no receipt; it may still launch or run. Preserve its output, do not launch a replacement, and retry reconciliation when a verified terminal receipt is available or after the deadline",
                    a.id, a.label, a.role, a.deadline_at
                )));
            }
            let may_have_launched = observed_launch || (a.launch_fenced && !fenced_prelaunch);
            let recorded = a
                .receipt
                .as_deref()
                .map(Path::new)
                .map(driver::receipt)
                .transpose()?;
            // A verified terminal receipt settles the attempt even before its deadline:
            // a process that recorded its own exit is not still running. Without a
            // receipt, only an attempt that never launched can be closed early; a
            // launched attempt stays open until its deadline because it may still run.
            let (outcome, reason) = match recorded {
                Some(receipt) if receipt["id"] == json!(a.id) && receipt["launched"] != json!(true) => (
                    AttemptOutcome::Failed,
                    format!("reconciled: no process was launched; runner recorded {} at {}", receipt["error"], receipt["finished_at"]),
                ),
                Some(receipt) => {
                    if receipt["id"] != json!(a.id) {
                        return Err(invalid(
                            "retained receipt does not describe this launch; preserve it for inspection",
                        ));
                    }
                    let finished_at = chrono::DateTime::parse_from_rfc3339(
                        receipt["finished_at"]
                            .as_str()
                            .ok_or_else(|| invalid("retained receipt has no finish time"))?,
                    )
                    .map_err(|_| invalid("invalid retained receipt finish time"))?
                    .with_timezone(&Utc);
                    if finished_at < a.started_at || finished_at > Utc::now() + chrono::Duration::seconds(5) {
                        return Err(invalid("retained receipt finish time is outside the attempt"));
                    }
                    let outcome = if receipt["cancelled"] == json!(true)
                        || receipt["timed_out"] == json!(true)
                    {
                        AttemptOutcome::Interrupted
                    } else if receipt["error"].is_null() && receipt["code"] == json!(0) {
                        AttemptOutcome::Succeeded
                    } else {
                        AttemptOutcome::Failed
                    };
                    if outcome == AttemptOutcome::Succeeded && finished_at > a.deadline_at {
                        return Err(invalid("a success cannot complete after its deadline"));
                    }
                    let log = receipt["log_hash"].as_str().unwrap_or("no-log-hash");
                    (
                        outcome,
                        format!(
                            "reconciled {}:{}:{log} finished_at {finished_at}",
                            serde_json::to_string(&outcome).map_err(serialization)?.trim_matches('"'),
                            receipt["code"]
                                .as_i64()
                                .map_or_else(|| "no-exit-code".into(), |c| c.to_string()),
                        ),
                    )
                }
                None if a.receipt.is_none() && !may_have_launched => (
                    AttemptOutcome::Failed,
                    format!("reconciled: no process was launched; reservation from {} closed", a.started_at),
                ),
                None if a.deadline_at > Utc::now() => {
                    return Err(invalid(format!(
                        "reconciliation-blocked: attempt {} ({}, {}) has no terminal receipt and may still be running before deadline {}; preserve its output, do not launch a replacement, and retry reconciliation when a verified terminal receipt is available or after the deadline",
                        a.id, a.label, a.role, a.deadline_at
                    )))
                }
                None => (
                    AttemptOutcome::Interrupted,
                    format!("reconciled: no terminal receipt by the {} deadline", a.deadline_at),
                ),
            };
            bounded(&reason, 2000, "attempt receipt")?;
            let a = state
                .attempts
                .iter_mut()
                .find(|a| a.id == *attempt_id)
                .expect("attempt checked above");
            a.outcome = outcome;
            a.receipt = Some(reason);
        }
        Command::BindPrompt {
            attempt_id,
            manifest_hash,
            prompt_hash,
        }
        | Command::ObserveLaunch {
            attempt_id,
            manifest_hash,
            prompt_hash,
            ..
        } => {
            let valid_hash = |h: &str| h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit());
            if !valid_hash(prompt_hash) {
                return Err(invalid("invalid prompt hash"));
            }
            let attempt = state
                .attempts
                .iter()
                .find(|a| a.id == *attempt_id)
                .ok_or(CoreError::NotFound)?;
            if !matches!(
                attempt.outcome,
                AttemptOutcome::Reserved | AttemptOutcome::Running | AttemptOutcome::Unknown
            ) {
                return Err(invalid("cannot change evidence of a terminal attempt"));
            }
            let current = state.current().revision;
            let d = state
                .deliveries
                .iter_mut()
                .find(|d| d.attempt_id == *attempt_id)
                .ok_or(CoreError::NotFound)?;
            if !d.stock
                || d.spec_revision != current
                || d.blocked
                || d.manifest_hash != *manifest_hash
            {
                return Err(invalid("stale, legacy or blocked prompt evidence"));
            }
            match command {
                Command::BindPrompt { .. } => {
                    if d.prompt.as_ref().is_some_and(|p| p.hash != *prompt_hash)
                        || d.startup_acknowledged
                    {
                        return Err(invalid(
                            "prompt identity is immutable; legacy receipts cannot be reinterpreted",
                        ));
                    }
                    d.prompt.get_or_insert(PromptEvidence {
                        hash: prompt_hash.clone(),
                        launch_log_hash: None,
                    });
                }
                Command::ObserveLaunch { log_hash, .. } => {
                    if attempt.launch_fenced && attempt.outcome != AttemptOutcome::Running {
                        return Err(invalid("launch evidence requires crossing the launch fence"));
                    }
                    if !valid_hash(log_hash) {
                        return Err(invalid("invalid launch log hash"));
                    }
                    let p = d
                        .prompt
                        .as_mut()
                        .ok_or_else(|| invalid("bind prompt before observing launch"))?;
                    if p.hash != *prompt_hash
                        || p.launch_log_hash.as_ref().is_some_and(|h| h != log_hash)
                    {
                        return Err(invalid("launch evidence identity mismatch"));
                    }
                    p.launch_log_hash = Some(log_hash.clone());
                }
                _ => unreachable!(),
            }
            if matches!(command, Command::ObserveLaunch { .. }) {
                let attempt = state
                    .attempts
                    .iter_mut()
                    .find(|a| a.id == *attempt_id)
                    .expect("attempt checked above");
                match attempt.outcome {
                    AttemptOutcome::Reserved => attempt.outcome = AttemptOutcome::Running,
                    AttemptOutcome::Running => {}
                    _ => return Err(invalid("launch evidence cannot reopen a terminal attempt")),
                }
            }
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
            if d.stock
                || d.spec_revision != current
                || d.blocked
                || d.manifest_hash != *manifest_hash
            {
                return Err(invalid(
                    "stock delivery or stale/mismatched legacy startup receipt",
                ));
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

pub(super) fn required_reviewers(db: &Database, project: ProjectId) -> CoreResult<usize> {
    let (record, _): (Value, i64) = db
        .load(EntityKind::Project, &project.0.to_string())
        .map_err(storage)?
        .ok_or(CoreError::NotFound)?;
    let count = record
        .pointer("/config/review_policy/min_independent_reviewers")
        .and_then(Value::as_u64)
        .ok_or_else(|| invalid("project review policy is unavailable"))?;
    usize::try_from(count.max(2))
        .map_err(|_| invalid("project reviewer count exceeds supported bounds"))
}

pub(super) fn resolve_findings(
    db: &Database,
    run: &Run,
    state: &mut SupervisionState,
    resolution: &FindingResolution,
    guards: &mut Vec<StatePrecondition>,
) -> CoreResult<()> {
    if let Some(prior) = state
        .resolutions
        .iter()
        .find(|r| r.action_id == resolution.action_id && r.finding_ids == resolution.finding_ids)
    {
        if prior == resolution {
            return Ok(());
        }
        return Err(invalid("finding resolution identity conflict"));
    }
    let action = state
        .actions
        .iter()
        .find(|a| a.id == resolution.action_id)
        .ok_or_else(|| {
            invalid(format!(
                "resolution names correction {} which is not a recorded correction on this run",
                resolution.action_id
            ))
        })?;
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
    let all_ids: Vec<_> = action
        .decision
        .finding_groups
        .iter()
        .flat_map(|g| g.finding_ids.iter().copied())
        .collect();
    let ids = if resolution.finding_ids.is_empty() {
        all_ids.clone()
    } else {
        resolution.finding_ids.clone()
    };
    let unique: std::collections::HashSet<_> = ids.iter().collect();
    if ids.is_empty()
        || unique.len() != ids.len()
        || ids.iter().any(|id| !all_ids.contains(id))
        || action.decision.finding_groups.iter().any(|g| {
            g.finding_ids.iter().any(|id| ids.contains(id))
                && !g.finding_ids.iter().all(|id| ids.contains(id))
        })
    {
        return Err(invalid(
            "resolution must cover complete scoped finding groups",
        ));
    }
    let passes: std::collections::HashSet<_> = reviews
        .items
        .iter()
        .filter(|r| {
            r.round_id == latest.id
                && r.unverified.is_empty()
                && ids
                    .iter()
                    .all(|id| r.resolved_findings.iter().any(|a| a.finding_id == *id))
        })
        .map(|r| r.reviewer)
        .collect();
    if passes.len() < required_reviewers(db, run.project_id)? {
        return Err(invalid("resolution needs the project-required independent explicit scoped reviewer assessments"));
    }
    let behavioral = action
        .decision
        .finding_groups
        .iter()
        .filter(|g| g.finding_ids.iter().any(|id| ids.contains(id)))
        .any(|g| {
            matches!(
                g.classification,
                FindingClass::ImplementationDefect | FindingClass::Duplicate
            )
        });
    let approved_alternative = state.verification_alternatives.iter().find(|a| {
        a.spec_revision == state.current().revision
            && a.request.action_id == action.id
            && a.request.candidate == resolution.candidate
            && ids.iter().all(|id| a.request.finding_ids.contains(id))
            && a.answer.as_ref().is_some_and(|a| a.approve)
            && resolution.evidence_ids.contains(&a.request.id.to_string())
    });
    if let Some(alternative) = approved_alternative {
        if digest(&retained(db, run, state, guards)?)? != alternative.evidence_version {
            return Err(invalid(
                "approved alternative evidence became stale; renewed approval required",
            ));
        }
    }
    if behavioral && approved_alternative.is_none() {
        let qualifies = |e: &CheckEvidence| {
            e.spec_revision == state.current().revision
                && !e.dirty
                && resolution.evidence_ids.contains(&e.id)
                && ids.iter().all(|id| e.finding_ids.contains(id))
        };
        let paired = state.evidence.iter().any(|pre| {
            qualifies(pre)
                && pre.candidate == *before
                && pre.purpose == CheckPurpose::RegressionBefore
                && pre.assertion_failure
                && pre.exit_code == 1
                && state.evidence.iter().any(|post| {
                    qualifies(post)
                        && post.candidate == resolution.candidate
                        && post.purpose == CheckPurpose::RegressionAfter
                        && post.exit_code == 0
                        && post.regression_plan == pre.regression_plan
                })
        });
        if !paired {
            return Err(invalid("behavioral resolution requires a recorded pre-fix assertion failure and exact post-fix pass, or a separately authorized verification alternative"));
        }
    }
    state.resolutions.push(resolution.clone());
    Ok(())
}

fn consume_coder_attempt_grant(state: &mut SupervisionState, attempt_id: Uuid) {
    if let Some(task) = state.attempts.iter().find(|a| a.id == attempt_id && a.role == "coder").and_then(|a| a.task_id) {
        if let Some(grant) = state.attempt_budget_grants.iter_mut().find(|grant| grant.task_id == task && grant.consumed_at.is_none()) {
            grant.consumed_at = Some(Utc::now());
        }
    }
}

/// Applied budgets survive consumption or expiry of the grant that authorized them.
/// The ceiling is derived from the same specification terms the runner uses, then
/// capped by the run clock. An authorized reviewer raise may exceed two hours; a
/// coder raise never exceeds the two-hour attempt ceiling.
fn attempt_ceiling(state: &SupervisionState, run: &Run, attempt: &ExecutionAttempt) -> chrono::Duration {
    let terms = state
        .current()
        .content
        .supervision
        .as_ref()
        .filter(|terms| terms.enabled);
    let seconds = match terms {
        // Legacy runs without pinned supervision terms keep their historical
        // ceilings; an already-applied run review budget still survives.
        None => match attempt.role.as_str() {
            "reviewer" => run
                .review_seconds
                .unwrap_or(DEFAULT_ATTEMPT_SECONDS)
                .max(DEFAULT_ATTEMPT_SECONDS),
            _ => DEFAULT_ATTEMPT_SECONDS,
        },
        Some(terms) => match attempt.role.as_str() {
            "supervisor" => terms
                .max_checkpoint_seconds
                .unwrap_or(DEFAULT_CHECKPOINT_SECONDS),
            "reviewer" => {
                let configured = terms
                    .max_review_seconds
                    .unwrap_or(DEFAULT_REVIEW_SECONDS);
                run.review_seconds
                    .map_or(configured, |granted| granted.max(configured))
            }
            _ => {
                let configured = terms
                    .max_worker_seconds
                    .unwrap_or(DEFAULT_ATTEMPT_SECONDS);
                run.worker_seconds
                    .map_or(configured, |granted| granted.max(configured))
                    .min(DEFAULT_ATTEMPT_SECONDS)
            }
        },
    };
    chrono::Duration::seconds(seconds as i64).min(run.effective_deadline() - attempt.started_at)
}
