//! Opt-in reasoning state. Models propose; authenticated controller mutations apply.
use crate::{
    core::*,
    persistence::{
        Database, EntityKind, EntityScope, MutationInput, NewEvent, StateChange, StatePrecondition,
    },
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;

pub const MAX_PACKET_BYTES: usize = 32 * 1024;
const MAX_STATE_BYTES: usize = 4 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Specification {
    pub goal: String,
    pub phase: Phase,
    pub requirements: Vec<Requirement>,
    pub constraints: String,
    pub verification: String,
    pub scope: String,
    pub references: Vec<String>,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    Planning,
    Implementation,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Requirement {
    pub id: String,
    pub acceptance: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SpecRevision {
    pub revision: u32,
    pub parent: Option<u32>,
    pub hash: String,
    pub content: Specification,
    pub actor: ActorId,
    pub at: DateTime<Utc>,
    pub source: String,
    pub classification: Amendment,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Amendment {
    Initial,
    Engineering,
    Editorial,
    Product,
    Policy,
    ImplementationAuthorization,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct FindingGroup {
    pub requirement_id: String,
    pub finding_ids: Vec<FindingId>,
    pub classification: FindingClass,
    pub resolution: String,
    pub evidence_refs: Vec<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum FindingClass {
    ImplementationDefect,
    MissingVerification,
    SpecificationAmbiguity,
    EnvironmentFailure,
    Duplicate,
    NonblockingSuggestion,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Question {
    pub question: String,
    pub choices: Vec<String>,
    pub recommendation: String,
    pub rationale: String,
    pub blocked: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum Action {
    Continue {},
    Correct {
        goal: String,
        required_checks: Vec<String>,
    },
    Escalate {
        question: Question,
    },
    Ready {},
    Stop {},
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Proposal {
    pub checkpoint_id: Uuid,
    pub spec_revision: u32,
    pub evidence_version: String,
    pub candidate: Option<CommitRef>,
    pub decision: Action,
    pub finding_groups: Vec<FindingGroup>,
    pub summary: String,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum CheckpointStatus {
    Pending,
    Running,
    NeedsHuman,
    Decided,
    Applied,
    Failed,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct HumanAnswer {
    pub choice: String,
    pub source: String,
    pub actor: ActorId,
    pub at: DateTime<Utc>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Checkpoint {
    pub id: Uuid,
    pub key: String,
    pub reason: String,
    pub spec_revision: u32,
    pub task_id: Option<TaskId>,
    pub candidate: Option<CommitRef>,
    pub evidence_version: String,
    pub event_sequence_cutoff: u64,
    pub packet: Value,
    pub status: CheckpointStatus,
    pub proposal: Option<Proposal>,
    pub answer: Option<HumanAnswer>,
    pub error: Option<String>,
    pub attempts: u32,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct CheckEvidence {
    pub id: String,
    pub candidate: CommitRef,
    pub spec_revision: u32,
    pub command: String,
    pub worktree: String,
    pub dirty: bool,
    pub started_at: DateTime<Utc>,
    pub finished_at: DateTime<Utc>,
    pub exit_code: i32,
    pub log: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Control {
    StopAndReport,
    NarrowScope,
    ReturnVerdict,
    Guidance,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Instruction {
    pub id: Uuid,
    pub task_id: TaskId,
    pub attempt_id: Option<Uuid>,
    pub spec_revision: u32,
    pub kind: Control,
    pub body: String,
    pub hash: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Delivery {
    pub attempt_id: Uuid,
    pub task_id: TaskId,
    pub actor: ActorId,
    pub spec_revision: u32,
    pub candidate: Option<CommitRef>,
    pub role: Role,
    pub instruction_ids: Vec<Uuid>,
    pub manifest_hash: String,
    pub acknowledged: bool,
    pub blocked: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SupervisionState {
    pub run_id: RunId,
    pub version: u32,
    pub revisions: Vec<SpecRevision>,
    pub checkpoints: Vec<Checkpoint>,
    pub instructions: Vec<Instruction>,
    pub deliveries: Vec<Delivery>,
    pub evidence: Vec<CheckEvidence>,
}
impl SupervisionState {
    pub fn current(&self) -> &SpecRevision {
        self.revisions.last().expect("initialized specification")
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SnapshotRequest {
    pub run_id: RunId,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CommandRequest {
    pub run_id: RunId,
    pub expected_version: u32,
    pub command: Command,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Command {
    Initialize {
        specification: Specification,
        source: String,
    },
    Amend {
        specification: Specification,
        classification: Amendment,
        source: String,
    },
    Open {
        key: String,
        reason: String,
        task_id: Option<TaskId>,
        candidate: Option<CommitRef>,
        packet: Value,
    },
    Start {
        checkpoint_id: Uuid,
    },
    Propose {
        proposal: Proposal,
    },
    Fail {
        checkpoint_id: Uuid,
        error: String,
    },
    Apply {
        checkpoint_id: Uuid,
    },
    Resolve {
        checkpoint_id: Uuid,
        spec_revision: u32,
        evidence_version: String,
        choice: String,
        human_source: String,
    },
    Queue {
        task_id: TaskId,
        attempt_id: Option<Uuid>,
        control: Control,
        body: String,
    },
    Deliver {
        attempt_id: Uuid,
        task_id: TaskId,
        actor: ActorId,
        candidate: Option<CommitRef>,
    },
    Acknowledge {
        attempt_id: Uuid,
        manifest_hash: String,
    },
    Evidence {
        evidence: CheckEvidence,
    },
}
fn invalid(text: impl Into<String>) -> CoreError {
    CoreError::Invalid(text.into())
}
fn storage(error: crate::persistence::PersistenceError) -> CoreError {
    match error {
        crate::persistence::PersistenceError::IdempotencyConflict => CoreError::IdempotencyConflict,
        crate::persistence::PersistenceError::StateConflict(message) => {
            CoreError::Recoverable(message)
        }
        other => CoreError::Internal(other.to_string()),
    }
}
fn serialization(error: serde_json::Error) -> CoreError {
    CoreError::Internal(error.to_string())
}
pub fn digest(value: &impl Serialize) -> CoreResult<String> {
    Ok(format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(value).map_err(serialization)?)
    ))
}
fn bounded(text: &str, max: usize, name: &str) -> CoreResult<()> {
    if text.trim().is_empty() || text.len() > max || text.contains('\0') {
        return Err(invalid(format!("invalid or oversized {name}")));
    }
    Ok(())
}
fn validate_spec(spec: &Specification) -> CoreResult<()> {
    bounded(&spec.goal, 4000, "goal")?;
    let constraints = spec.constraints.to_ascii_lowercase();
    if spec.phase == Phase::Implementation
        && [
            "read-only planning",
            "planning only",
            "no code changes",
            "do not edit or commit",
            "do not modify any files",
        ]
        .iter()
        .any(|restriction| constraints.contains(restriction))
    {
        return Err(invalid("implementation specification retains planning-only restrictions; authorize a consistent revision first"));
    }
    bounded(&spec.verification, 4000, "verification")?;
    if spec.requirements.is_empty() || spec.requirements.len() > 100 {
        return Err(invalid("specification requires 1..100 stable requirements"));
    }
    let mut ids = std::collections::HashSet::new();
    for r in &spec.requirements {
        bounded(&r.id, 100, "requirement ID")?;
        bounded(&r.acceptance, 8000, "acceptance")?;
        if !ids.insert(&r.id) {
            return Err(invalid("duplicate requirement ID"));
        }
    }
    if serde_json::to_vec(spec).map_err(serialization)?.len() > MAX_PACKET_BYTES / 2 {
        return Err(invalid(
            "specification exceeds 16 KiB; split the workflow without dropping requirements",
        ));
    }
    Ok(())
}
fn revision(
    spec: Specification,
    n: u32,
    ctx: &SessionContext,
    source: String,
    classification: Amendment,
) -> CoreResult<SpecRevision> {
    validate_spec(&spec)?;
    bounded(&source, 2000, "approval source")?;
    Ok(SpecRevision {
        revision: n,
        parent: (n > 1).then_some(n - 1),
        hash: digest(&spec)?,
        content: spec,
        actor: ctx.actor_id(),
        at: Utc::now(),
        source,
        classification,
    })
}
pub fn snapshot(db: &Database, run_id: RunId) -> CoreResult<Option<(SupervisionState, i64)>> {
    db.load(EntityKind::Supervision, &run_id.0.to_string())
        .map_err(storage)
}
fn require_task(db: &Database, run: RunId, task: TaskId) -> CoreResult<i64> {
    let (value, revision): (Value, i64) = db
        .load(EntityKind::Task, &task.0.to_string())
        .map_err(storage)?
        .ok_or(CoreError::NotFound)?;
    // TaskEngine persists TaskRecord, while other entities persist their public type.
    let t = value.get("task").unwrap_or(&value);
    if t["run_id"] != json!(run) {
        return Err(CoreError::Forbidden);
    }
    Ok(revision)
}
fn checkpoint_mut(state: &mut SupervisionState, id: Uuid) -> CoreResult<&mut Checkpoint> {
    let current = state.current().revision;
    let c = state
        .checkpoints
        .iter_mut()
        .find(|c| c.id == id)
        .ok_or(CoreError::NotFound)?;
    if c.spec_revision != current {
        return Err(invalid("checkpoint uses a superseded specification"));
    }
    Ok(c)
}
fn evidence_version(
    db: &Database,
    state: &SupervisionState,
    task: Option<TaskId>,
    candidate: &Option<CommitRef>,
) -> CoreResult<String> {
    let task_state: Option<(Value, i64)> = if let Some(id) = task {
        db.load(EntityKind::Task, &id.0.to_string())
            .map_err(storage)?
    } else {
        None
    };
    let scope = EntityScope {
        run_id: Some(state.run_id.0.to_string()),
        task_id: task.map(|t| t.0.to_string()),
        ..Default::default()
    };
    let reviews: Page<Value> = db
        .list_entities(
            EntityKind::Review,
            &scope,
            PageRequest {
                limit: 500,
                after: None,
            },
        )
        .map_err(storage)?;
    if reviews.items.len() >= 500 {
        return Err(invalid("review evidence capacity exhausted"));
    }
    digest(&(
        state.current().hash.clone(),
        task_state,
        reviews.items,
        candidate,
    ))
}
fn check_fresh(db: &Database, state: &SupervisionState, c: &Checkpoint) -> CoreResult<()> {
    if evidence_version(db, state, c.task_id, &c.candidate)? != c.evidence_version {
        return Err(invalid("stale checkpoint evidence; open a new checkpoint"));
    }
    Ok(())
}

pub fn execute(
    db: &Database,
    ctx: &SessionContext,
    guard: StatePrecondition,
    request: CommandRequest,
    key: IdempotencyKey,
) -> CoreResult<Mutation<SupervisionState>> {
    const OP: &str = "supervision.command";
    let resolving = matches!(request.command, Command::Resolve { .. });
    if (!resolving && ctx.role() != Role::Supervisor) || (resolving && ctx.role() != Role::Driver) {
        return Err(CoreError::Forbidden);
    }
    let identity = (request.run_id, &request.command);
    if let Some(prior) = db
        .prior_mutation(ctx, OP, &key, &identity)
        .map_err(storage)?
    {
        return Ok(prior);
    }
    let (run, run_revision): (Run, i64) = db
        .load(EntityKind::Run, &request.run_id.0.to_string())
        .map_err(storage)?
        .ok_or(CoreError::NotFound)?;
    if run.status != RunStatus::Active {
        return Err(invalid("run is not active"));
    }
    if resolving
        && !run.driver.as_ref().is_some_and(|d| {
            d.actor_id == ctx.actor_id()
                && d.session_id == ctx.session_id()
                && d.detached_at.is_none()
        })
    {
        return Err(CoreError::Forbidden);
    }
    let old = snapshot(db, run.id)?;
    let stored_revision = old.as_ref().map(|(_, revision)| *revision);
    let mut state = old.map(|(state, _)| state).unwrap_or(SupervisionState {
        run_id: run.id,
        version: 0,
        revisions: vec![],
        checkpoints: vec![],
        instructions: vec![],
        deliveries: vec![],
        evidence: vec![],
    });
    if state.version != request.expected_version {
        return Err(invalid("supervision state changed; reload before deciding"));
    }
    if state.revisions.is_empty() && !matches!(request.command, Command::Initialize { .. }) {
        return Err(invalid("explicit opt-in initialization required"));
    }
    let mut guards = vec![
        guard,
        StatePrecondition {
            kind: EntityKind::Run,
            id: run.id.0.to_string(),
            expected_revision: run_revision,
        },
    ];
    // Fence review-round revisions before reading evidence: review submissions update
    // rounds, not tasks. A new round is separately fenced by the run revision.
    let scoped_task = match &request.command {
        Command::Open { task_id, .. } => Some(*task_id),
        Command::Propose { proposal } => state
            .checkpoints
            .iter()
            .find(|c| c.id == proposal.checkpoint_id)
            .map(|c| c.task_id),
        Command::Apply { checkpoint_id } | Command::Resolve { checkpoint_id, .. } => state
            .checkpoints
            .iter()
            .find(|c| c.id == *checkpoint_id)
            .map(|c| c.task_id),
        _ => None,
    };
    if let Some(task_id) = scoped_task {
        let rounds: Page<ReviewRound> = db
            .list_entities(
                EntityKind::ReviewRound,
                &EntityScope {
                    run_id: Some(run.id.0.to_string()),
                    task_id: task_id.map(|id| id.0.to_string()),
                    ..Default::default()
                },
                PageRequest {
                    limit: 500,
                    after: None,
                },
            )
            .map_err(storage)?;
        if rounds.items.len() >= 500 {
            return Err(invalid("review-round evidence capacity exhausted"));
        }
        for round in rounds.items {
            let (_, revision): (ReviewRound, i64) = db
                .load(EntityKind::ReviewRound, &round.id.0.to_string())
                .map_err(storage)?
                .ok_or(CoreError::NotFound)?;
            guards.push(StatePrecondition {
                kind: EntityKind::ReviewRound,
                id: round.id.0.to_string(),
                expected_revision: revision,
            });
        }
    }
    match &request.command {
        Command::Initialize {
            specification,
            source,
        } => {
            if !state.revisions.is_empty() {
                return Err(invalid(
                    "already initialized; legacy adoption requires a separate migration",
                ));
            }
            // Cannot silently adopt existing tasks/work: initialization is only for a new run.
            let tasks: Page<Value> = db
                .list_entities(
                    EntityKind::Task,
                    &EntityScope {
                        run_id: Some(run.id.0.to_string()),
                        ..Default::default()
                    },
                    PageRequest {
                        limit: 1,
                        after: None,
                    },
                )
                .map_err(storage)?;
            if !tasks.items.is_empty() {
                return Err(invalid("cannot silently adopt a run with existing tasks"));
            }
            state.revisions.push(revision(
                specification.clone(),
                1,
                ctx,
                source.clone(),
                Amendment::Initial,
            )?);
        }
        Command::Amend {
            specification,
            classification,
            source,
        } => {
            if matches!(classification, Amendment::Initial) {
                return Err(invalid("invalid amendment classification"));
            }
            let prior = state.current();
            if matches!(
                classification,
                Amendment::Editorial | Amendment::Engineering
            ) {
                if specification != &prior.content {
                    return Err(invalid(
                        "semantic specification amendments require a version-bound human decision",
                    ));
                }
            } else {
                let approval = state.checkpoints.iter().rev().find(|c| c.spec_revision == prior.revision && c.answer.as_ref().is_some_and(|a| a.choice == *source) && c.packet.get("amendment") == Some(&json!({"specification": specification, "classification": classification})));
                if approval.is_none() {
                    return Err(invalid(
                        "amendment requires the exact recorded human choice as source",
                    ));
                }
                if !matches!(classification, Amendment::ImplementationAuthorization)
                    && specification.phase != prior.content.phase
                {
                    return Err(invalid(
                        "phase changes require implementation authorization",
                    ));
                }
            }
            let n = prior.revision + 1;
            state.revisions.push(revision(
                specification.clone(),
                n,
                ctx,
                source.clone(),
                *classification,
            )?);
        }
        Command::Open {
            key,
            reason,
            task_id,
            candidate,
            packet,
        } => {
            bounded(key, 500, "checkpoint key")?;
            bounded(reason, 200, "checkpoint reason")?;
            if state.checkpoints.iter().any(|c| c.key == *key) {
                return Err(invalid("checkpoint key already exists"));
            }
            if let Some(task) = task_id {
                guards.push(StatePrecondition {
                    kind: EntityKind::Task,
                    id: task.0.to_string(),
                    expected_revision: require_task(db, run.id, *task)?,
                });
            }
            if let Some(commit) = candidate {
                validate_commit(commit)?;
            }
            if serde_json::to_vec(&(state.current(), packet))
                .map_err(serialization)?
                .len()
                > MAX_PACKET_BYTES
            {
                return Err(invalid(
                    "checkpoint packet exceeds 32 KiB; no evidence was truncated",
                ));
            }
            state.checkpoints.push(Checkpoint {
                id: Uuid::new_v4(),
                key: key.clone(),
                reason: reason.clone(),
                spec_revision: state.current().revision,
                task_id: *task_id,
                candidate: candidate.clone(),
                evidence_version: evidence_version(db, &state, *task_id, candidate)?,
                event_sequence_cutoff: db.latest_run_sequence(run.id).map_err(storage)?,
                packet: packet.clone(),
                status: CheckpointStatus::Pending,
                proposal: None,
                answer: None,
                error: None,
                attempts: 0,
            });
        }
        Command::Start { checkpoint_id } => {
            let c = checkpoint_mut(&mut state, *checkpoint_id)?;
            if !matches!(
                c.status,
                CheckpointStatus::Pending | CheckpointStatus::Running | CheckpointStatus::Failed
            ) || c.attempts >= 2
            {
                return Err(invalid(
                    "checkpoint retry budget exhausted or decision already recorded",
                ));
            }
            c.attempts += 1;
            c.status = CheckpointStatus::Running;
            c.error = None;
        }
        Command::Propose { proposal } => {
            if serde_json::to_vec(proposal).map_err(serialization)?.len() > 16 * 1024 {
                return Err(invalid("supervisor proposal exceeds 16 KiB"));
            }
            bounded(&proposal.summary, 4000, "decision summary")?;
            let c = state
                .checkpoints
                .iter()
                .find(|c| c.id == proposal.checkpoint_id)
                .ok_or(CoreError::NotFound)?;
            check_fresh(db, &state, c)?;
            if c.status != CheckpointStatus::Running
                || c.spec_revision != proposal.spec_revision
                || c.evidence_version != proposal.evidence_version
                || c.candidate != proposal.candidate
            {
                return Err(invalid("proposal identity, state or evidence mismatch"));
            }
            if let Some(task) = c.task_id {
                guards.push(StatePrecondition {
                    kind: EntityKind::Task,
                    id: task.0.to_string(),
                    expected_revision: require_task(db, run.id, task)?,
                });
            }
            let mut findings = std::collections::HashSet::new();
            for group in &proposal.finding_groups {
                if !state
                    .current()
                    .content
                    .requirements
                    .iter()
                    .any(|r| r.id == group.requirement_id)
                {
                    return Err(invalid("unknown requirement in finding group"));
                }
                for id in &group.finding_ids {
                    let (f, _): (Value, i64) = db
                        .load(EntityKind::ReviewFinding, &id.0.to_string())
                        .map_err(storage)?
                        .ok_or(CoreError::NotFound)?;
                    if c.task_id.is_some_and(|task| f["task_id"] != json!(task)) {
                        return Err(invalid("finding belongs to a different task"));
                    }
                    if !findings.insert(*id)
                        || !packet_contains(&c.packet, &id.0.to_string())
                        || f.get("finding").unwrap_or(&f)["id"] != json!(id)
                    {
                        return Err(invalid("finding outside checkpoint scope or grouped twice"));
                    }
                }
                for reference in &group.evidence_refs {
                    if !packet_contains(&c.packet, reference) {
                        return Err(invalid("unknown evidence reference"));
                    }
                }
            }
            if c.reason == "reviews-complete" {
                let expected: std::collections::HashSet<FindingId> = c
                    .packet
                    .get("reviews")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .flat_map(|r| {
                        r.get("findings")
                            .and_then(Value::as_array)
                            .into_iter()
                            .flatten()
                    })
                    .filter_map(|f| serde_json::from_value(f["id"].clone()).ok())
                    .collect();
                if !expected.is_empty()
                    && (!matches!(
                        proposal.decision,
                        Action::Correct { .. } | Action::Escalate { .. } | Action::Stop {}
                    ) || (matches!(proposal.decision, Action::Correct { .. })
                        && findings != expected))
                {
                    return Err(invalid("all blocking findings must be grouped for correction or escalated; no nonblocking policy is configured"));
                }
            }
            if c.reason == "workflow-failure"
                && !matches!(proposal.decision, Action::Escalate { .. } | Action::Stop {})
            {
                return Err(invalid(
                    "failure checkpoints cannot authorize retries or reset budgets",
                ));
            }
            if c.reason == "before-readiness" && matches!(proposal.decision, Action::Ready {}) {
                let candidate = c
                    .candidate
                    .as_ref()
                    .ok_or_else(|| invalid("missing readiness candidate"))?;
                if !state.evidence.iter().any(|e| {
                    e.spec_revision == c.spec_revision
                        && e.candidate == *candidate
                        && e.exit_code == 0
                        && !e.dirty
                }) {
                    return Err(invalid("readiness proposal lacks controller validation"));
                }
            }
            if proposal
                .finding_groups
                .iter()
                .any(|g| matches!(g.classification, FindingClass::SpecificationAmbiguity))
                && !matches!(proposal.decision, Action::Escalate { .. } | Action::Stop {})
            {
                return Err(invalid("specification ambiguity requires human escalation, not an implementation correction"));
            }
            match &proposal.decision {
                Action::Correct {
                    goal,
                    required_checks,
                } => {
                    bounded(goal, 4000, "correction goal")?;
                    for check in required_checks {
                        bounded(check, 2000, "required check")?;
                    }
                    if required_checks.is_empty() || required_checks.len() > 20 {
                        return Err(invalid("correction requires explicit verification"));
                    }
                }
                Action::Escalate { question } => {
                    bounded(&question.question, 4000, "human question")?;
                    bounded(&question.rationale, 2000, "decision rationale")?;
                    bounded(&question.blocked, 2000, "blocked scope")?;
                    let mut choices = std::collections::HashSet::new();
                    for choice in &question.choices {
                        bounded(choice, 2000, "human choice")?;
                        if !choices.insert(choice) {
                            return Err(invalid("human choices must be distinct"));
                        }
                    }
                    if question.choices.len() < 2
                        || question.choices.len() > 8
                        || !question.choices.contains(&question.recommendation)
                    {
                        return Err(invalid(
                            "human question needs 2..8 choices and a recommendation among them",
                        ));
                    }
                }
                Action::Ready {} if c.candidate.is_none() => {
                    return Err(invalid("ready requires a pinned candidate"))
                }
                _ => {}
            }
            let c = checkpoint_mut(&mut state, proposal.checkpoint_id)?;
            c.status = if matches!(proposal.decision, Action::Escalate { .. }) {
                CheckpointStatus::NeedsHuman
            } else {
                CheckpointStatus::Decided
            };
            c.proposal = Some(proposal.clone());
        }
        Command::Fail {
            checkpoint_id,
            error,
        } => {
            bounded(error, 1200, "checkpoint error")?;
            let c = checkpoint_mut(&mut state, *checkpoint_id)?;
            if c.status != CheckpointStatus::Running {
                return Err(invalid("only a running assessment may fail"));
            }
            c.status = CheckpointStatus::Failed;
            c.error = Some(error.clone());
        }
        Command::Resolve {
            checkpoint_id,
            spec_revision,
            evidence_version,
            choice,
            human_source,
        } => {
            bounded(human_source, 2000, "human response source")?;
            if let Some(task) = state
                .checkpoints
                .iter()
                .find(|c| c.id == *checkpoint_id)
                .and_then(|c| c.task_id)
            {
                guards.push(StatePrecondition {
                    kind: EntityKind::Task,
                    id: task.0.to_string(),
                    expected_revision: require_task(db, run.id, task)?,
                });
            }
            let current = state
                .checkpoints
                .iter()
                .find(|c| c.id == *checkpoint_id)
                .ok_or(CoreError::NotFound)?;
            check_fresh(db, &state, current)?;
            let c = checkpoint_mut(&mut state, *checkpoint_id)?;
            let Some(Proposal {
                decision: Action::Escalate { question },
                ..
            }) = &c.proposal
            else {
                return Err(invalid("not a human decision"));
            };
            if c.status != CheckpointStatus::NeedsHuman
                || c.spec_revision != *spec_revision
                || c.evidence_version != *evidence_version
                || !question.choices.contains(choice)
            {
                return Err(invalid("stale human response or unknown choice"));
            }
            c.answer = Some(HumanAnswer {
                choice: choice.clone(),
                source: human_source.clone(),
                actor: ctx.actor_id(),
                at: Utc::now(),
            });
            c.status = CheckpointStatus::Decided;
        }
        Command::Apply { checkpoint_id } => {
            let c = state
                .checkpoints
                .iter()
                .find(|c| c.id == *checkpoint_id)
                .ok_or(CoreError::NotFound)?;
            check_fresh(db, &state, c)?;
            if c.status != CheckpointStatus::Decided {
                return Err(invalid("decision not eligible for application"));
            }
            if let Some(task) = c.task_id {
                guards.push(StatePrecondition {
                    kind: EntityKind::Task,
                    id: task.0.to_string(),
                    expected_revision: require_task(db, run.id, task)?,
                });
            }
            checkpoint_mut(&mut state, *checkpoint_id)?.status = CheckpointStatus::Applied;
        }
        Command::Queue {
            task_id,
            attempt_id,
            control,
            body,
        } => {
            require_task(db, run.id, *task_id)?;
            bounded(body, 4000, "instruction")?;
            let instruction = Instruction {
                id: Uuid::new_v4(),
                task_id: *task_id,
                attempt_id: *attempt_id,
                spec_revision: state.current().revision,
                kind: control.clone(),
                body: body.clone(),
                hash: digest(&(control, body))?,
            };
            for d in &mut state.deliveries {
                if d.task_id == *task_id && attempt_id.is_none_or(|a| a == d.attempt_id) {
                    d.blocked = true;
                }
            }
            state.instructions.push(instruction);
        }
        Command::Deliver {
            attempt_id,
            task_id,
            actor,
            candidate,
        } => {
            let (actor_record, _): (Actor, i64) = db
                .load(EntityKind::Actor, &actor.0.to_string())
                .map_err(storage)?
                .ok_or(CoreError::NotFound)?;
            if !matches!(actor_record.role, Role::Coder | Role::Reviewer) {
                return Err(CoreError::Forbidden);
            }
            if actor_record.role == Role::Reviewer && candidate.is_none() {
                return Err(invalid("review manifest requires the exact candidate"));
            }
            if let Some(commit) = candidate {
                validate_commit(commit)?;
            }
            require_task(db, run.id, *task_id)?;
            if state.current().content.phase != Phase::Implementation {
                return Err(invalid(
                    "planning specification cannot dispatch implementation",
                ));
            }
            if state.deliveries.iter().any(|d| d.attempt_id == *attempt_id) {
                return Err(invalid(
                    "attempt already has an immutable delivery manifest",
                ));
            }
            if !state.checkpoints.iter().any(|c| {
                c.spec_revision == state.current().revision
                    && c.status == CheckpointStatus::Applied
                    && c.proposal.as_ref().is_some_and(|p| {
                        matches!(p.decision, Action::Continue {} | Action::Correct { .. })
                    })
            }) {
                return Err(invalid(
                    "implementation requires an applied supervisor dispatch checkpoint",
                ));
            }
            let ids: Vec<Uuid> = state
                .instructions
                .iter()
                .filter(|i| {
                    i.task_id == *task_id
                        && i.spec_revision == state.current().revision
                        && i.attempt_id.is_none_or(|a| a == *attempt_id)
                })
                .map(|i| i.id)
                .collect();
            let hash = digest(&(
                attempt_id,
                task_id,
                actor,
                state.current().revision,
                &ids,
                &state.current().hash,
                candidate,
                actor_record.role,
            ))?;
            state.deliveries.push(Delivery {
                attempt_id: *attempt_id,
                task_id: *task_id,
                actor: *actor,
                spec_revision: state.current().revision,
                candidate: candidate.clone(),
                role: actor_record.role,
                instruction_ids: ids,
                manifest_hash: hash,
                acknowledged: false,
                blocked: false,
            });
        }
        Command::Acknowledge {
            attempt_id,
            manifest_hash,
        } => {
            let current = state.current().revision;
            let d = state
                .deliveries
                .iter_mut()
                .find(|d| d.attempt_id == *attempt_id)
                .ok_or(CoreError::NotFound)?;
            if d.manifest_hash != *manifest_hash || d.spec_revision != current || d.blocked {
                return Err(invalid(
                    "instruction acknowledgment mismatch or delivery-blocked",
                ));
            }
            d.acknowledged = true;
        }
        Command::Evidence { evidence } => {
            validate_commit(&evidence.candidate)?;
            bounded(&evidence.id, 200, "evidence ID")?;
            if evidence.spec_revision != state.current().revision
                || evidence.command != state.current().content.verification
                || evidence.dirty
                || evidence.finished_at < evidence.started_at
                || evidence.log.is_empty()
                || evidence.worktree.is_empty()
                || state.evidence.iter().any(|e| e.id == evidence.id)
            {
                return Err(invalid(
                    "invalid, duplicate, dirty or stale validation evidence",
                ));
            }
            state.evidence.push(evidence.clone());
        }
    }
    state.version += 1;
    if serde_json::to_vec(&state).map_err(serialization)?.len() > MAX_STATE_BYTES {
        return Err(invalid(
            "supervision history capacity exhausted; preserve work and escalate",
        ));
    }
    let scope = EntityScope {
        project_id: Some(run.project_id.0.to_string()),
        run_id: Some(run.id.0.to_string()),
        ..Default::default()
    };
    let change = if let Some(rev) = stored_revision {
        StateChange::update(
            EntityKind::Supervision,
            run.id.0.to_string(),
            scope,
            rev,
            &state,
        )
    } else {
        StateChange::insert(EntityKind::Supervision, run.id.0.to_string(), scope, &state)
    }
    .map_err(storage)?;
    db.commit_mutation(MutationInput {
        context: ctx,
        operation: OP,
        idempotency_key: &key,
        request: &identity,
        preconditions: guards,
        result: &state,
        changes: vec![change],
        event: NewEvent::from_context(
            ctx,
            "workflow controller",
            EventScope {
                project_id: Some(run.project_id),
                run_id: Some(run.id),
                task_id: None,
            },
            "supervision.changed",
            json!({"version": state.version, "command": request.command}),
        ),
    })
    .map_err(storage)
}
fn packet_contains(packet: &Value, needle: &str) -> bool {
    match packet {
        Value::String(s) => s == needle,
        Value::Array(a) => a.iter().any(|v| packet_contains(v, needle)),
        Value::Object(o) => o.values().any(|v| packet_contains(v, needle)),
        _ => false,
    }
}
fn validate_commit(commit: &CommitRef) -> CoreResult<()> {
    if commit.commit_id.len() != 40 || !commit.commit_id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(invalid("candidate must be a full Git SHA"));
    }
    Ok(())
}

/// A compare-only fence keeps amendments atomic with submission/completion.
pub fn submission_guard(
    db: &Database,
    run: RunId,
    task: TaskId,
    actor: ActorId,
    commits: Option<&[CommitRef]>,
) -> CoreResult<Option<StatePrecondition>> {
    let Some((state, revision)) = snapshot(db, run)? else {
        return Ok(None);
    };
    let delivery = state
        .deliveries
        .iter()
        .rev()
        .find(|d| d.task_id == task && d.actor == actor)
        .ok_or_else(|| invalid("assignment has no delivery manifest"))?;
    if commits.is_some_and(|refs| {
        !delivery
            .candidate
            .as_ref()
            .is_some_and(|c| refs.contains(c))
    }) || !delivery.acknowledged
        || delivery.blocked
        || delivery.spec_revision != state.current().revision
    {
        return Err(invalid(
            "assignment instructions unacknowledged, stale or delivery-blocked",
        ));
    }
    Ok(Some(StatePrecondition {
        kind: EntityKind::Supervision,
        id: run.0.to_string(),
        expected_revision: revision,
    }))
}
pub fn completion_guard(
    db: &Database,
    run: RunId,
    commits: &[CommitRef],
) -> CoreResult<Option<StatePrecondition>> {
    let Some((state, revision)) = snapshot(db, run)? else {
        return Ok(None);
    };
    let current = state.current().revision;
    if state.checkpoints.iter().any(|c| {
        c.spec_revision == current
            && c.status == CheckpointStatus::Applied
            && c.proposal
                .as_ref()
                .is_some_and(|p| matches!(p.decision, Action::Stop {}))
    }) {
        return Err(invalid(
            "supervisor stop requires explicit recovery before completion",
        ));
    }
    let ready = state
        .checkpoints
        .iter()
        .rev()
        .find(|c| {
            c.spec_revision == current
                && c.status == CheckpointStatus::Applied
                && c.proposal
                    .as_ref()
                    .is_some_and(|p| matches!(p.decision, Action::Ready {}))
        })
        .ok_or_else(|| invalid("current specification lacks an applied readiness checkpoint"))?;
    let candidate = ready
        .candidate
        .as_ref()
        .ok_or_else(|| invalid("missing readiness candidate"))?;
    if !commits.contains(candidate)
        || !state.evidence.iter().any(|e| {
            e.spec_revision == current && e.candidate == *candidate && e.exit_code == 0 && !e.dirty
        })
    {
        return Err(invalid(
            "current candidate lacks exact-commit passing controller validation",
        ));
    }
    let tasks: Page<Value> = db
        .list_entities(
            EntityKind::Task,
            &EntityScope {
                run_id: Some(run.0.to_string()),
                ..Default::default()
            },
            PageRequest {
                limit: 500,
                after: None,
            },
        )
        .map_err(storage)?;
    if tasks.items.len() >= 500 {
        return Err(invalid("completion task capacity exhausted"));
    }
    for value in tasks.items {
        let task: Task = serde_json::from_value(value.get("task").unwrap_or(&value).clone())
            .map_err(serialization)?;
        if !task.submitted_commits.iter().any(|c| commits.contains(c)) {
            continue;
        }
        let eligible: Vec<&Delivery> = state
            .deliveries
            .iter()
            .filter(|d| {
                d.task_id == task.id && d.spec_revision == current && d.acknowledged && !d.blocked
            })
            .collect();
        let head = task
            .submitted_commits
            .last()
            .ok_or_else(|| invalid("task has no candidate"))?;
        let reviewers: std::collections::HashSet<ActorId> = eligible
            .iter()
            .filter(|d| d.role == Role::Reviewer && d.candidate.as_ref() == Some(head))
            .map(|d| d.actor)
            .collect();
        if !eligible.iter().any(|d| d.role == Role::Coder) || reviewers.len() < 2 {
            return Err(invalid("current specification lacks acknowledged coder/reviewer evidence for every delivered task"));
        }
    }
    if state
        .checkpoints
        .iter()
        .any(|c| c.spec_revision == current && !matches!(c.status, CheckpointStatus::Applied))
    {
        return Err(invalid(
            "unresolved supervisor checkpoints block completion",
        ));
    }
    Ok(Some(StatePrecondition {
        kind: EntityKind::Supervision,
        id: run.0.to_string(),
        expected_revision: revision,
    }))
}

#[cfg(test)]
mod tests;
