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

mod authority;
mod retrieval;
mod recovery;
mod driver;
pub(crate) mod response;
use response::{CorrectionBudget, CorrectionPreview, CorrectionResult, ReviewCorrection};
pub use driver::{AttemptBudgetGrant, AuthorizationGrant, DelegatedPolicy, DriverRepair, DriverRepairReceipt, GrantAction, GrantRequest, GrantScope, ProbeImport, RepairRequest};
pub use recovery::RecoveryPreview;
pub use authority::*;
pub use retrieval::*;

fn is_false(value: &bool) -> bool {
    !*value
}

/// The simulation harness may advance only this supervision boundary through an
/// explicit environment offset. Nothing sets it in production and the host clock is
/// never changed; without the variable this is exactly `Utc::now()`.
fn clock_now() -> DateTime<Utc> {
    std::env::var("TESSELATE_TEST_CLOCK_OFFSET_SECONDS")
        .ok()
        .and_then(|value| value.parse::<i64>().ok())
        .map(|seconds| Utc::now() + chrono::Duration::seconds(seconds))
        .unwrap_or_else(Utc::now)
}

pub const MAX_PACKET_BYTES: usize = 32 * 1024;
const MAX_STATE_BYTES: usize = 4 * 1024 * 1024;

/// Timing budgets and retrieval ceilings for the reasoning supervisor. These live in
/// the specification so an amendment can change them; they were previously fixed at
/// intake, which left a run whose supervisor needed more time unable to obtain it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct SupervisionTerms {
    pub enabled: bool,
    #[serde(default)]
    pub max_checkpoint_seconds: Option<u32>,
    #[serde(default)]
    pub max_review_seconds: Option<u32>,
    #[serde(default)]
    pub max_worker_seconds: Option<u32>,
    #[serde(default)]
    pub review_soft_seconds: Option<u32>,
    /// Fraction of an attempt allowance without meaningful progress before the
    /// runner surfaces a warning. It never cancels work or spends budget.
    #[serde(default)]
    pub stall_warning_fraction: Option<f64>,
    #[serde(default)]
    pub retrieval_limits: Option<retrieval::RetrievalLimits>,
}

impl SupervisionTerms {
    fn validate(&self) -> CoreResult<()> {
        for (name, value, ceiling) in [
            ("max_checkpoint_seconds", self.max_checkpoint_seconds, 7200),
            ("max_review_seconds", self.max_review_seconds, 7200),
            ("max_worker_seconds", self.max_worker_seconds, 7200),
            ("review_soft_seconds", self.review_soft_seconds, 7200),
        ] {
            if let Some(seconds) = value {
                if !(1..=ceiling).contains(&seconds) {
                    return Err(invalid(format!("{name} must be 1..={ceiling} seconds")));
                }
            }
        }
        if let Some(fraction) = self.stall_warning_fraction {
            if !(0.1..=0.75).contains(&fraction) {
                return Err(invalid(
                    "stall_warning_fraction must be between 0.1 and 0.75 of the attempt allowance",
                ));
            }
        }
        if let Some(limits) = &self.retrieval_limits {
            limits.validate()?;
        }
        Ok(())
    }
}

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
    #[serde(default)]
    pub supervision: Option<SupervisionTerms>,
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
    #[serde(default)]
    pub authorization: Option<Uuid>,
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
    Superseded,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct HumanAnswer {
    pub choice: String,
    pub source: String,
    pub actor: ActorId,
    pub at: DateTime<Utc>,
}
fn default_assessment_attempt_limit() -> u32 { 2 }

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
    #[serde(default = "default_assessment_attempt_limit")]
    pub attempt_limit: u32,
    #[serde(default)]
    pub started_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub request_revision: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub assessment_deadline_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub supersedes: Option<Uuid>,
    #[serde(default)]
    pub retrieval_limits: RetrievalLimits,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct CheckEvidence {
    #[serde(default)]
    pub regression_plan: Option<String>,
    #[serde(default)]
    pub purpose: CheckPurpose,
    #[serde(default)]
    pub finding_ids: Vec<FindingId>,
    pub id: String,
    pub candidate: CommitRef,
    pub spec_revision: u32,
    pub command: String,
    pub worktree: String,
    pub dirty: bool,
    pub started_at: DateTime<Utc>,
    pub finished_at: DateTime<Utc>,
    pub exit_code: i32,
    #[serde(default, skip_serializing_if = "is_false")]
    pub assertion_failure: bool,
    pub log: String,
}
#[derive(Debug, Default, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum CheckPurpose {
    #[default]
    Validation,
    RegressionBefore,
    RegressionAfter,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FindingResolution {
    #[serde(default)]
    pub finding_ids: Vec<FindingId>,
    pub action_id: String,
    pub candidate: CommitRef,
    pub evidence_ids: Vec<String>,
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
    #[serde(default)]
    pub acknowledged: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PromptEvidence {
    pub hash: String,
    pub launch_log_hash: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Delivery {
    #[serde(default, skip_serializing_if = "is_false")]
    pub stock: bool,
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
    #[serde(default)]
    pub action_id: String,
    #[serde(default)]
    pub startup_acknowledged: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt: Option<PromptEvidence>,
}
impl Delivery {
    fn has_launch_evidence(&self) -> bool {
        if self.stock {
            self.prompt
                .as_ref()
                .is_some_and(|p| p.launch_log_hash.is_some())
        } else {
            self.startup_acknowledged
        }
    }
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Milestone {
    pub id: EventId,
    pub sequence: u32,
    pub kind: String,
    pub at: DateTime<Utc>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SupervisionState {
    pub run_id: RunId,
    #[serde(default)]
    pub legacy_specification: Option<Value>,
    pub version: u32,
    pub revisions: Vec<SpecRevision>,
    pub checkpoints: Vec<Checkpoint>,
    pub instructions: Vec<Instruction>,
    pub deliveries: Vec<Delivery>,
    pub evidence: Vec<CheckEvidence>,
    #[serde(default)]
    pub regression_plans: Vec<RegressionPlan>,
    #[serde(default)]
    pub verification_alternatives: Vec<VerificationAlternative>,
    #[serde(default)]
    pub previews: Vec<Preview>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub recovery_previews: Vec<RecoveryPreview>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub driver_repairs: Vec<DriverRepairReceipt>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub review_corrections: Vec<ReviewCorrection>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub review_correction_preview: Option<CorrectionPreview>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub authorization_grants: Vec<AuthorizationGrant>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub review_quorum: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attempts_per_label: Option<u32>,
    #[serde(default)]
    pub attempt_budget_grants: Vec<AttemptBudgetGrant>,
    #[serde(default)]
    pub actions: Vec<ActionIntent>,
    #[serde(default)]
    pub attempts: Vec<ExecutionAttempt>,
    #[serde(default)]
    pub artifacts: Vec<ReasoningArtifact>,
    #[serde(default)]
    pub retrievals: Vec<Retrieval>,
    #[serde(default)]
    pub resolutions: Vec<FindingResolution>,
    #[serde(default)]
    pub milestones: Vec<Milestone>,
    #[serde(default)]
    pub delivered_candidate: Option<CommitRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub controller_record: Option<Value>,
}
impl SupervisionState {
    pub(crate) fn redact_controller_state(&mut self) {
        for turn in self.review_corrections.iter_mut().flat_map(|p| &mut p.turns) {
            if let Some(CorrectionResult::Patch { patch }) = &mut turn.result { patch.reason.clear(); }
        }
        self.controller_record = None;
        for attempt in &mut self.attempts {
            attempt.recovery = None;
        }
        for preview in &mut self.previews {
            for attempt in preview
                .retained
                .get_mut("attempts")
                .and_then(Value::as_array_mut)
                .into_iter()
                .flatten()
            {
                if let Some(fields) = attempt.as_object_mut() {
                    fields.remove("recovery");
                }
            }
        }
    }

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
    DriverRepair { repair: DriverRepair },
    PrepareReviewCorrections { attempt_ids: Vec<Uuid>, reason: String, budget: CorrectionBudget, historical: bool, preview_hash: Option<String> },
    RetryReviewCorrection { attempt_id: Uuid, reason: String, output_tokens: u32, preview_hash: Option<String> },
    ReserveReviewCorrection { attempt_id: Uuid, ordinal: u32, request_hash: String },
    FinishReviewCorrection { attempt_id: Uuid, ordinal: u32, receipt_hash: String },
    GrantAuthority { grant: GrantRequest },
    RevokeGrant { grant_id: Uuid, reason: String },
    ExtendPolicy { policy: DelegatedPolicy },
    SetReviewQuorum { grant_id: Uuid, quorum: u32 },
    RefreshCheckpoint { checkpoint_id: Uuid, packet: Value },
    PreviewRecovery {
        id: Uuid,
        checkpoint_id: Uuid,
        assessment_seconds: u32,
    },
    ResolveRecovery {
        preview_id: Uuid,
        preview_hash: String,
        approve: bool,
        human_source: String,
    },
    ApplyRecovery {
        preview_id: Uuid,
        preview_hash: String,
    },
    PreviewAlternative {
        alternative: AlternativeRequest,
    },
    ResolveAlternative {
        preview_id: Uuid,
        preview_hash: String,
        approve: bool,
        human_source: String,
    },
    RegisterRegression {
        plan: RegressionPlan,
    },
    PinLegacySpecification {
        specification: Value,
    },
    RecordProjection {
        record: Value,
    },
    DeliverIntegration {
        candidate: CommitRef,
    },
    ReviseQuestion {
        checkpoint_id: Uuid,
        question: Question,
        human_source: String,
    },
    ResolveFindings {
        resolution: FindingResolution,
    },
    AdmitArtifact {
        artifact: ReasoningArtifact,
    },
    Retrieve {
        id: Uuid,
        checkpoint_id: Uuid,
        artifact_id: Uuid,
        offset: u32,
        length: u32,
    },
    Preview {
        id: Uuid,
        specification: Specification,
        classification: Amendment,
        adoption: bool,
        context: Value,
    },
    ResolvePreview {
        preview_id: Uuid,
        preview_hash: String,
        approve: bool,
        human_source: String,
    },
    ApplyPreview {
        preview_id: Uuid,
        preview_hash: String,
    },
    ReserveAttempt {
        attempt: ExecutionAttempt,
    },
    BeginAttemptLaunch {
        attempt_id: Uuid,
    },
    FinishAttempt {
        attempt_id: Uuid,
        outcome: AttemptOutcome,
        receipt: String,
        #[serde(default = "Utc::now")]
        finished_at: DateTime<Utc>,
    },
    ReconcileAttempt {
        attempt_id: Uuid,
    },
    ControlReceipt {
        instruction_id: Uuid,
        attempt_id: Uuid,
        manifest_hash: String,
    },
    BindPrompt {
        attempt_id: Uuid,
        manifest_hash: String,
        prompt_hash: String,
    },
    ObserveLaunch {
        attempt_id: Uuid,
        manifest_hash: String,
        prompt_hash: String,
        log_hash: String,
    },
    CarryForward {
        instruction_id: Uuid,
    },
    Startup {
        attempt_id: Uuid,
        manifest_hash: String,
    },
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
        #[serde(default)]
        retrieval_limits: Option<RetrievalLimits>,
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
        #[serde(default, skip_serializing_if = "is_false")]
        stock: bool,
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
/// Validate the exact specification a client intends to initialize before the
/// coordinator creates a run. Run creation is idempotent, and a prior committed
/// run is returned before this check, so a saved intent whose acknowledgement was
/// lost still settles to the same run.
pub(crate) fn validate_intake(value: &Value) -> CoreResult<()> {
    // Count the exact submitted bytes first. Deserializing into the known struct
    // would otherwise drop an unknown oversized field from the size check.
    if serde_json::to_vec(value).map_err(serialization)?.len() > MAX_PACKET_BYTES / 2 {
        return Err(invalid(
            "specification exceeds 16 KiB; split the workflow without dropping requirements",
        ));
    }
    let spec: Specification = serde_json::from_value(value.clone())
        .map_err(|error| invalid(format!("specification: {error}")))?;
    validate_spec(&spec)
}
fn validate_spec(spec: &Specification) -> CoreResult<()> {
    if let Some(terms) = &spec.supervision {
        terms.validate()?;
    }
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
        authorization: None,
    })
}
#[derive(Debug, Clone, Serialize, Deserialize)]
struct ControllerRecord {
    record: Value,
    event_id: EventId,
}
pub fn snapshot(db: &Database, run_id: RunId) -> CoreResult<Option<(SupervisionState, i64)>> {
    let mut stored: Option<(SupervisionState, i64)> = db
        .load(EntityKind::Supervision, &run_id.0.to_string())
        .map_err(storage)?;
    if let Some((state, _)) = &mut stored {
        state.controller_record = db
            .load::<ControllerRecord>(EntityKind::ControllerRecord, &run_id.0.to_string())
            .map_err(storage)?
            .map(|(r, _)| r.record);
    }
    Ok(stored)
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
    ignore_checkpoint: Option<Uuid>,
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
    let mut entities = vec![];
    for kind in [EntityKind::ReviewRound, EntityKind::FindingDisposition] {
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
            return Err(invalid("scoped evidence capacity exhausted"));
        }
        entities.push(page.items);
    }
    digest(&(
        &state.current().hash,
        task_state,
        reviews.items,
        entities,
        candidate,
        state
            .instructions
            .iter()
            .filter(|i| task.is_none_or(|t| i.task_id == t))
            .collect::<Vec<_>>(),
        state
            .deliveries
            .iter()
            .filter(|d| task.is_none_or(|t| d.task_id == t))
            .collect::<Vec<_>>(),
        state
            .evidence
            .iter()
            .filter(|e| candidate.as_ref().is_none_or(|c| e.candidate == *c))
            .collect::<Vec<_>>(),
        state
            .checkpoints
            .iter()
            .filter(|c| {
                Some(c.id) != ignore_checkpoint
                    && c.answer.is_some()
                    && (c.task_id.is_none() || task.is_none_or(|t| c.task_id == Some(t)))
            })
            .map(|c| (&c.id, &c.answer))
            .collect::<Vec<_>>(),
        state
            .resolutions
            .iter()
            .filter(|r| {
                task.is_none()
                    || state
                        .actions
                        .iter()
                        .any(|a| a.id == r.action_id && a.task_id == task)
            })
            .collect::<Vec<_>>(),
        &state.delivered_candidate,
        &state.driver_repairs,
        &state.regression_plans,
        &state.verification_alternatives,
        state
            .previews
            .iter()
            .filter(|p| p.answer.is_some())
            .map(|p| (&p.id, &p.hash, &p.answer))
            .collect::<Vec<_>>(),
    ))
}
fn check_fresh(db: &Database, state: &SupervisionState, c: &Checkpoint) -> CoreResult<()> {
    if evidence_version(db, state, c.task_id, &c.candidate, Some(c.id))? != c.evidence_version {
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
    let resolving = matches!(
        request.command,
        Command::Resolve { .. }
            | Command::ResolvePreview { .. }
            | Command::ResolveAlternative { .. }
            | Command::ResolveRecovery { .. }
    );
    let presenting = matches!(
        request.command,
        Command::Preview { .. }
            | Command::ReviseQuestion { .. }
            | Command::PreviewAlternative { .. }
            | Command::PreviewRecovery { .. }
    );
    let repairing = matches!(request.command, Command::PrepareReviewCorrections { historical: true, .. } | Command::RetryReviewCorrection { .. } | Command::DriverRepair { .. } | Command::GrantAuthority { .. } | Command::RevokeGrant { .. } | Command::ExtendPolicy { .. } | Command::SetReviewQuorum { .. });
    if (!repairing && !resolving && !(presenting && ctx.role() == Role::Driver) && ctx.role() != Role::Supervisor)
        || (resolving && ctx.role() != Role::Driver)
    {
        return Err(CoreError::Forbidden);
    }
    if matches!(request.command, Command::PreviewRecovery { .. }) && ctx.role() != Role::Driver {
        return Err(CoreError::Forbidden);
    }
    if repairing {
        super::capabilities::require(ctx, "workflow.repair")?;
    }
    let identity = (request.run_id, &request.command);
    if let Some(prior) = db
        .prior_mutation(ctx, OP, &key, &identity)
        .map_err(storage)?
    {
        return Ok(prior);
    }
    let (mut run, run_revision): (Run, i64) = db
        .load(EntityKind::Run, &request.run_id.0.to_string())
        .map_err(storage)?
        .ok_or(CoreError::NotFound)?;
    if let Command::RecordProjection { record } = &request.command {
        if record["run_id"] != json!(run.id)
            || record["project_id"] != json!(run.project_id)
            || record["version"] != 1
            || serde_json::to_vec(record).map_err(serialization)?.len() > 1024 * 1024
        {
            return Err(invalid("invalid or oversized controller projection"));
        }
        let (mut state, _supervision_revision) = snapshot(db, run.id)?
            .ok_or_else(|| invalid("projection requires explicit supervision state"))?;
        let prior = db
            .load::<ControllerRecord>(EntityKind::ControllerRecord, &run.id.0.to_string())
            .map_err(storage)?;
        if let Some((p, _)) = &prior {
            let prior_revision = p
                .record
                .get("controller_revision")
                .and_then(Value::as_u64);
            let incoming_revision = record.get("controller_revision").and_then(Value::as_u64);
            if let (Some(prior_revision), Some(incoming_revision)) =
                (prior_revision, incoming_revision)
            {
                if incoming_revision <= prior_revision {
                    // A delayed save from a superseded controller must not
                    // overwrite the newer projection it was racing.
                    state.controller_record = Some(p.record.clone());
                    return Ok(Mutation {
                        value: state,
                        event_id: p.event_id,
                        replayed: true,
                    });
                }
            }
            if &p.record == record {
                return Ok(Mutation {
                    value: state,
                    event_id: p.event_id,
                    replayed: true,
                });
            }
        }
        let event = NewEvent::from_context(
            ctx,
            "workflow controller",
            EventScope {
                project_id: Some(run.project_id),
                run_id: Some(run.id),
                task_id: None,
            },
            "controller.projection_recorded",
            json!({"hash":digest(record)?}),
        );
        let projection = ControllerRecord {
            record: record.clone(),
            event_id: event.event_id,
        };
        let scope = EntityScope {
            project_id: Some(run.project_id.0.to_string()),
            run_id: Some(run.id.0.to_string()),
            ..Default::default()
        };
        let change = if let Some((_, rev)) = prior {
            StateChange::update(
                EntityKind::ControllerRecord,
                run.id.0.to_string(),
                scope,
                rev,
                &projection,
            )
        } else {
            StateChange::insert(
                EntityKind::ControllerRecord,
                run.id.0.to_string(),
                scope,
                &projection,
            )
        }
        .map_err(storage)?;
        state.controller_record = Some(record.clone());
        return db
            .commit_mutation(MutationInput {
                context: ctx,
                operation: OP,
                idempotency_key: &key,
                request: &identity,
                preconditions: vec![guard],
                result: &state,
                changes: vec![change],
                event,
            })
            .map_err(storage);
    }
    let deadline_elapsed = clock_now() >= run.effective_deadline();
    let stopped_for_duration = run.stopped_for_duration();
    let recover_deadline = (deadline_elapsed || stopped_for_duration)
        && (run.status == RunStatus::Active || stopped_for_duration)
        && matches!(&request.command, Command::ExtendPolicy { policy } if policy.deadline_only());
    if !matches!(request.command, Command::FinishAttempt { .. })
        && !recover_deadline
        && (run.status != RunStatus::Active || deadline_elapsed)
    {
        if (run.status == RunStatus::Active && deadline_elapsed) || stopped_for_duration {
            return Err(invalid("run is not active: duration limit reached; an attached Driver must extend the deadline separately"));
        }
        return Err(invalid("run is not active"));
    }
    if (repairing || resolving || (presenting && ctx.role() == Role::Driver))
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
        attempt_budget_grants: vec![],
        version: 0,
        legacy_specification: None,
        revisions: vec![],
        checkpoints: vec![],
        instructions: vec![],
        deliveries: vec![],
        evidence: vec![],
        regression_plans: vec![],
        verification_alternatives: vec![],
        previews: vec![],
        recovery_previews: vec![],
        driver_repairs: vec![],
        review_corrections: vec![],
        review_correction_preview: None,
        authorization_grants: vec![],
        review_quorum: None,
        attempts_per_label: None,
        actions: vec![],
        attempts: vec![],
        artifacts: vec![],
        retrievals: vec![],
        resolutions: vec![],
        milestones: vec![],
        delivered_candidate: None,
        controller_record: None,
    });
    let replay_event = match &request.command {
        Command::ApplyRecovery { preview_id, preview_hash } => state.recovery_previews.iter()
            .find(|p| p.id == *preview_id && p.hash == *preview_hash)
            .and_then(|p| p.applied_event),
        Command::Apply { checkpoint_id } => state
            .actions
            .iter()
            .find(|a| {
                a.checkpoint_id == *checkpoint_id && a.spec_revision == state.current().revision
            })
            .and_then(|a| a.applied_event),
        Command::ApplyPreview {
            preview_id,
            preview_hash,
        } => state
            .previews
            .iter()
            .find(|p| {
                p.id == *preview_id && p.hash == *preview_hash && p.applied_revision.is_some()
            })
            .and_then(|p| p.applied_event),
        _ => None,
    };
    if let Some(event_id) = replay_event {
        return Ok(Mutation {
            value: state,
            event_id,
            replayed: true,
        });
    }
    let mutation_event = EventId::new();
    state.controller_record = None;
    if state.version != request.expected_version {
        return Err(invalid("supervision state changed; reload before deciding"));
    }
    if state.revisions.is_empty()
        && !matches!(
            request.command,
            Command::Initialize { .. }
                | Command::PinLegacySpecification { .. }
                | Command::Preview { .. }
                | Command::ResolvePreview { .. }
                | Command::ApplyPreview { .. }
        )
    {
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
        Command::ResolveFindings { resolution } => state
            .actions
            .iter()
            .find(|a| a.id == resolution.action_id)
            .map(|a| a.task_id),
        Command::RefreshCheckpoint { checkpoint_id, .. } => state.checkpoints.iter().find(|c| c.id == *checkpoint_id).map(|c| c.task_id),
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
    let mut extra_changes = vec![];
    match &request.command {
        Command::RecordProjection { .. } => unreachable!(),
        Command::PrepareReviewCorrections { attempt_ids, reason, budget, historical, preview_hash } => {
            let preview = response::prepare(db, &run, &state, ctx.actor_id(), attempt_ids, reason, *budget, *historical, &mut guards)?;
            if let Some(hash) = preview_hash {
                if hash != &preview.hash { return Err(invalid("response recovery preview changed; inspect it again")); }
                state.review_corrections.extend(preview.plans.into_iter().map(|mut plan| {
                    plan.queued_at = Utc::now();
                    plan
                }));
            } else {
                state.review_correction_preview = Some(preview);
                return Ok(Mutation { value: state, event_id: mutation_event, replayed: false });
            }
        }
        Command::RetryReviewCorrection { attempt_id, reason, output_tokens, preview_hash } => {
            let mut preview = response::preview_retry(db, &run, &state, ctx.actor_id(), *attempt_id, reason, *output_tokens, &mut guards)?;
            if let Some(hash) = preview_hash {
                if hash != &preview.hash { return Err(invalid("response retry preview changed; inspect it again")); }
                let mut replacement = preview.plans.remove(0);
                replacement.retry.as_mut().unwrap().authorized_at = Utc::now();
                *state.review_corrections.iter_mut().find(|p| p.attempt_id == *attempt_id).ok_or(CoreError::NotFound)? = replacement;
            } else {
                state.review_correction_preview = Some(preview);
                return Ok(Mutation { value: state, event_id: mutation_event, replayed: false });
            }
        }
        Command::ReserveReviewCorrection { attempt_id, ordinal, request_hash } => {
            response::validate_source(db, &run, &state, *attempt_id, &mut guards)?;
            let plan = state.review_corrections.iter_mut().find(|plan| plan.attempt_id == *attempt_id).ok_or(CoreError::NotFound)?;
            response::reserve(&run, plan, *ordinal, request_hash)?;
        }
        Command::FinishReviewCorrection { attempt_id, ordinal, receipt_hash } => {
            response::finish(db, &run, &mut state, *attempt_id, *ordinal, receipt_hash, &mut guards)?;
        }
        Command::DriverRepair { repair } => {
            driver::apply(db, ctx, &run, &mut state, repair, &mut guards, &mut extra_changes, mutation_event)?;
        }
        Command::GrantAuthority { grant } => {
            driver::issue_grant(ctx, &run, &mut state, grant, mutation_event)?;
        }
        Command::RevokeGrant { grant_id, reason } => {
            driver::revoke_grant(&mut state, *grant_id, reason)?;
        }
        Command::SetReviewQuorum { grant_id, quorum } => {
            let grant = state.authorization_grants.iter().find(|grant| grant.id == *grant_id).cloned()
                .ok_or(CoreError::NotFound)?;
            if !grant.scope.actions.contains(&GrantAction::ReviewWaive) { return Err(invalid("grant does not cover review-quorum changes")); }
            if *quorum > 16 { return Err(invalid("review quorum must be at most 16")); }
            state.review_quorum = Some(*quorum);
        }
        Command::ExtendPolicy { policy } => {
            driver::apply_delegated(ctx, &mut run, &mut state, policy, mutation_event)?;
            if recover_deadline {
                if run.effective_deadline() <= clock_now() {
                    return Err(invalid("extension must move the expired run deadline into the future"));
                }
                if stopped_for_duration {
                    run.status = RunStatus::Active;
                    run.outcome = None;
                }
            }
            extra_changes.push(
                StateChange::update(
                    EntityKind::Run,
                    run.id.0.to_string(),
                    EntityScope { project_id: Some(run.project_id.0.to_string()), ..Default::default() },
                    run_revision,
                    &run,
                )
                .map_err(storage)?,
            );
        }
        Command::PreviewRecovery { .. } | Command::ResolveRecovery { .. } | Command::ApplyRecovery { .. } => {
            recovery::apply(db, ctx, &run, &mut state, &request.command, &mut guards, mutation_event)?;
        }
        Command::DeliverIntegration { candidate } => {
            validate_candidate(db, &run, None, candidate)?;
            let tasks: Page<Value> = db
                .list_entities(
                    EntityKind::Task,
                    &EntityScope {
                        run_id: Some(run.id.0.to_string()),
                        ..Default::default()
                    },
                    PageRequest {
                        limit: 500,
                        after: None,
                    },
                )
                .map_err(storage)?;
            if !tasks.items.iter().any(|v| {
                let t = v.get("task").unwrap_or(v);
                t["status"] == json!(TaskStatus::Completed)
                    && t["submitted_commits"].as_array().and_then(|a| a.last())
                        == Some(&json!(candidate))
            }) {
                return Err(invalid("delivered integration must be the exact completed independently reviewed task candidate"));
            }
            if let Some(old) = &state.delivered_candidate {
                if old != candidate {
                    return Err(invalid("delivered integration candidate is immutable until explicit specification reconciliation"));
                }
            }
            state.delivered_candidate = Some(candidate.clone());
        }
        Command::ReviseQuestion {
            checkpoint_id,
            question,
            human_source,
        } => {
            bounded(human_source, 2000, "question revision source")?;
            bounded(&question.question, 4000, "human question")?;
            bounded(&question.blocked, 2000, "blocked scope")?;
            bounded(&question.rationale, 2000, "rationale")?;
            if !(2..=8).contains(&question.choices.len())
                || !question.choices.contains(&question.recommendation)
                || question
                    .choices
                    .iter()
                    .any(|s| s.trim().is_empty() || s.len() > 2000)
                || question
                    .choices
                    .iter()
                    .collect::<std::collections::HashSet<_>>()
                    .len()
                    != question.choices.len()
            {
                return Err(invalid("invalid revised human choices"));
            }
            let c = state
                .checkpoints
                .iter()
                .find(|c| c.id == *checkpoint_id)
                .ok_or(CoreError::NotFound)?
                .clone();
            check_fresh(db, &state, &c)?;
            if c.status != CheckpointStatus::NeedsHuman {
                return Err(invalid("only a pending human question can be revised"));
            }
            let mut next = c.clone();
            next.id = Uuid::new_v4();
            next.key = format!("{}:request-revision:{}", c.key, c.request_revision + 1);
            next.request_revision = c.request_revision + 1;
            next.supersedes = Some(c.id);
            let proposal = next
                .proposal
                .as_mut()
                .ok_or_else(|| invalid("missing question proposal"))?;
            proposal.checkpoint_id = next.id;
            proposal.decision = Action::Escalate {
                question: question.clone(),
            };
            next.packet["question_revision_source"] = json!(human_source);
            checkpoint_mut(&mut state, *checkpoint_id)?.status = CheckpointStatus::Superseded;
            state.checkpoints.push(next);
        }
        Command::RegisterRegression { plan } => {
            authority::register_regression(db, &run, &mut state, plan)?;
        }
        Command::ResolveFindings { resolution } => {
            authority::resolve_findings(db, &run, &mut state, resolution, &mut guards)?;
        }
        Command::AdmitArtifact { .. } | Command::Retrieve { .. } => {
            retrieval::apply(&mut state, &request.command)?
        }
        Command::PreviewAlternative { .. }
        | Command::ResolveAlternative { .. }
        | Command::PinLegacySpecification { .. }
        | Command::Preview { .. }
        | Command::ResolvePreview { .. }
        | Command::ApplyPreview { .. }
        | Command::ReserveAttempt { .. }
        | Command::BeginAttemptLaunch { .. }
        | Command::FinishAttempt { .. }
        | Command::ReconcileAttempt { .. }
        | Command::Startup { .. }
        | Command::BindPrompt { .. }
        | Command::ObserveLaunch { .. } => {
            authority::apply(
                db,
                ctx,
                &run,
                &mut state,
                &request.command,
                &mut guards,
                &mut extra_changes,
            )?;
        }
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
                // Legacy untyped question answers are evidence, never amendment authority.
                return Err(invalid("semantic amendments require preview/resolve_preview/apply_preview with an explicit approving outcome"));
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
            retrieval_limits,
        } => {
            let retrieval_limits = retrieval_limits.clone().unwrap_or_default();
            retrieval_limits.validate()?;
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
                validate_candidate(db, &run, *task_id, commit)?;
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
                evidence_version: evidence_version(db, &state, *task_id, candidate, None)?,
                event_sequence_cutoff: db.latest_run_sequence(run.id).map_err(storage)?,
                packet: packet.clone(),
                status: CheckpointStatus::Pending,
                proposal: None,
                answer: None,
                error: None,
                attempts: 0,
                attempt_limit: default_assessment_attempt_limit(),
                started_at: None,
                request_revision: 1,
                assessment_deadline_at: None,
                supersedes: None,
                retrieval_limits,
            });
        }
        Command::RefreshCheckpoint { checkpoint_id, packet } => {
            let c = state.checkpoints.iter().find(|c| c.id == *checkpoint_id).ok_or(CoreError::NotFound)?.clone();
            if c.status != CheckpointStatus::Pending || c.supersedes.is_none() || c.proposal.is_some()
                || c.spec_revision != state.current().revision {
                return Err(invalid("only a pending replacement checkpoint can receive a refreshed packet"));
            }
            if serde_json::to_vec(&(state.current(), packet)).map_err(serialization)?.len() > MAX_PACKET_BYTES {
                return Err(invalid("checkpoint packet exceeds 32 KiB; no evidence was truncated"));
            }
            if let Some(candidate) = &c.candidate { validate_candidate(db, &run, c.task_id, candidate)?; }
            let evidence_version = evidence_version(db, &state, c.task_id, &c.candidate, Some(c.id))?;
            let cutoff = db.latest_run_sequence(run.id).map_err(storage)?;
            let c = checkpoint_mut(&mut state, *checkpoint_id)?;
            c.packet = packet.clone(); c.evidence_version = evidence_version; c.event_sequence_cutoff = cutoff;
        }
        Command::Start { checkpoint_id } => {
            let c = checkpoint_mut(&mut state, *checkpoint_id)?;
            if !matches!(
                c.status,
                CheckpointStatus::Pending | CheckpointStatus::Running | CheckpointStatus::Failed
            ) || c.attempts >= c.attempt_limit
            {
                return Err(invalid(
                    "checkpoint retry budget exhausted or decision already recorded",
                ));
            }
            if c.assessment_deadline_at.is_some_and(|deadline| Utc::now() >= deadline) {
                return Err(invalid("approved replacement assessment window expired; no clock may be refreshed"));
            }
            if c.assessment_deadline_at.is_none() {
                if let (Some(started), Some(seconds)) = (c.started_at, recovery::assessment_ceiling(db, &run)?) {
                    if Utc::now() >= started + chrono::Duration::seconds(seconds as i64) {
                        return Err(invalid("checkpoint assessment window expired; explicit checked recovery requires human approval"));
                    }
                }
            }
            c.started_at.get_or_insert_with(Utc::now);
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
            if c.assessment_deadline_at.is_some_and(|deadline| Utc::now() >= deadline) {
                return Err(invalid("approved replacement assessment window expired"));
            }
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
            if c.reason == "before-implementation"
                && c.packet["dispatch_only"].as_bool() == Some(true)
                && (!proposal.finding_groups.is_empty()
                    || !matches!(
                        proposal.decision,
                        Action::Continue {} | Action::Escalate { .. } | Action::Stop {}
                    ))
            {
                return Err(invalid(
                    "correction dispatch acknowledges applied instructions; continue, escalate or stop without regrouping findings",
                ));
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
                    if f["run_id"] != json!(run.id)
                        || c.task_id.is_none_or(|task| f["task_id"] != json!(task))
                    {
                        return Err(invalid("finding belongs to a different task"));
                    }
                    let (round, _): (ReviewRound, i64) = db
                        .load(
                            EntityKind::ReviewRound,
                            f["round_id"]
                                .as_str()
                                .ok_or_else(|| invalid("finding lacks round"))?,
                        )
                        .map_err(storage)?
                        .ok_or(CoreError::NotFound)?;
                    if !c
                        .candidate
                        .as_ref()
                        .is_some_and(|candidate| round.commit_refs.contains(candidate))
                    {
                        return Err(invalid("finding candidate differs from checkpoint"));
                    }
                    if !findings.insert(*id)
                        || !c.packet["reviews"].as_array().is_some_and(|reviews| {
                            reviews.iter().any(|r| {
                                r["findings"]
                                    .as_array()
                                    .is_some_and(|fs| fs.iter().any(|v| v["id"] == json!(id)))
                            })
                        })
                        || f.get("finding").unwrap_or(&f)["id"] != json!(id)
                    {
                        return Err(invalid("finding outside checkpoint scope or grouped twice"));
                    }
                }
                for reference in &group.evidence_refs {
                    if !c.packet["evidence_refs"]
                        .as_array()
                        .is_some_and(|refs| refs.iter().any(|r| r.as_str() == Some(reference)))
                    {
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
                        && e.purpose == CheckPurpose::Validation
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
            let action = c
                .proposal
                .as_ref()
                .ok_or_else(|| invalid("missing accepted proposal"))?;
            let intent = ActionIntent {
                id: digest(&(state.run_id, c.id, action))?,
                applied_event: Some(mutation_event),
                checkpoint_id: c.id,
                task_id: c.task_id,
                task_revision: c
                    .task_id
                    .map(|task| require_task(db, run.id, task))
                    .transpose()?,
                candidate: c.candidate.clone(),
                spec_revision: c.spec_revision,
                decision: action.clone(),
            };
            if !state.actions.iter().any(|a| a.id == intent.id) {
                state.actions.push(intent);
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
            if !matches!(control, Control::Guidance) && attempt_id.is_none() {
                return Err(invalid("typed controls require an explicit attempt; use an explicit carry-forward for a replacement"));
            }
            bounded(body, 4000, "instruction")?;
            let instruction = Instruction {
                id: Uuid::new_v4(),
                task_id: *task_id,
                attempt_id: *attempt_id,
                spec_revision: state.current().revision,
                kind: control.clone(),
                body: body.clone(),
                hash: digest(&(control, body))?,
                acknowledged: false,
            };
            for d in &mut state.deliveries {
                if d.task_id == *task_id
                    && attempt_id.is_none_or(|a| a == d.attempt_id)
                    && (!d.stock || matches!(control, Control::StopAndReport))
                {
                    d.blocked = true;
                }
            }
            state.instructions.push(instruction);
        }
        Command::CarryForward { instruction_id } => {
            let source = state
                .instructions
                .iter()
                .find(|i| i.id == *instruction_id)
                .ok_or(CoreError::NotFound)?
                .clone();
            if source.spec_revision != state.current().revision
                || !matches!(source.kind, Control::NarrowScope | Control::ReturnVerdict)
            {
                return Err(invalid(
                    "only current advisory controls can be explicitly carried forward",
                ));
            }
            state.instructions.push(Instruction {
                id: Uuid::new_v4(),
                task_id: source.task_id,
                attempt_id: None,
                spec_revision: source.spec_revision,
                kind: Control::Guidance,
                body: format!("Carry-forward of {}: {}", source.id, source.body),
                hash: digest(&(source.id, &source.body))?,
                acknowledged: false,
            });
        }
        Command::Deliver {
            stock,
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
            if !state.attempts.iter().any(|a| {
                a.id == *attempt_id
                    && matches!(a.outcome, AttemptOutcome::Reserved | AttemptOutcome::Running)
                    && a.deadline_at > Utc::now()
            }) {
                return Err(invalid(
                    "delivery requires a live reserved immutable attempt",
                ));
            }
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
            dispatch_state_guard(&state, Some(*task_id), true)?;
            let task_revision = require_task(db, run.id, *task_id)?;
            let intent = state.actions.iter().rev().find(|a| {
                a.task_id == Some(*task_id)
                    && a.spec_revision == state.current().revision
                    && (actor_record.role != Role::Reviewer || a.candidate == *candidate)
                    && matches!(
                        a.decision.decision,
                        Action::Continue {} | Action::Correct { .. }
                    )
            });
            let action_id = if actor_record.role == Role::Reviewer {
                // Reviewing captured work is deterministic scheduling, not another model decision.
                validate_candidate(db, &run, Some(*task_id), candidate.as_ref().unwrap())?;
                let (value, _): (Value, i64) = db
                    .load(EntityKind::Task, &task_id.0.to_string())
                    .map_err(storage)?
                    .ok_or(CoreError::NotFound)?;
                let task: Task =
                    serde_json::from_value(value.get("task").unwrap_or(&value).clone())
                        .map_err(serialization)?;
                if task.status != TaskStatus::InReview
                    || !task.submitted_commits.contains(candidate.as_ref().unwrap())
                {
                    return Err(invalid(
                        "review dispatch requires the current captured in-review candidate",
                    ));
                }
                guards.push(StatePrecondition {
                    kind: EntityKind::Task,
                    id: task_id.0.to_string(),
                    expected_revision: task_revision,
                });
                format!("review:{}:{}", task_id.0, digest(candidate)?)
            } else {
                let intent = intent.ok_or_else(|| {
                    invalid("dispatch requires an exact task/candidate action intent")
                })?;
                // A human-authorized additional round preserves the correction's
                // authority but changes the task revision by more than the normal
                // dispatch window. Only that recorded grant may reopen it.
                let granted = state.attempt_budget_grants.iter().any(|grant| {
                    grant.task_id == *task_id && grant.mode == RepairMode::RetryOnce
                        && grant.at > Utc::now() - chrono::Duration::minutes(30)
                });
                if !intent.task_revision.is_some_and(|revision| {
                    task_revision >= revision && task_revision <= revision + 2
                }) && !granted {
                    return Err(invalid(
                        "historical action intent cannot dispatch a later task/review round",
                    ));
                }
                intent.id.clone()
            };
            let ids: Vec<Uuid> = state
                .instructions
                .iter()
                .filter(|i| {
                    i.task_id == *task_id
                        && i.spec_revision == state.current().revision
                        && i.attempt_id.is_none_or(|a| a == *attempt_id)
                        && !i.acknowledged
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
                stock: *stock,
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
                action_id,
                startup_acknowledged: false,
                prompt: None,
            });
        }
        Command::ControlReceipt {
            instruction_id,
            attempt_id,
            manifest_hash,
        } => {
            let d = state
                .deliveries
                .iter()
                .find(|d| {
                    d.attempt_id == *attempt_id
                        && d.manifest_hash == *manifest_hash
                        && d.spec_revision == state.current().revision
                })
                .ok_or_else(|| invalid("stale control receipt"))?
                .clone();
            let i = state
                .instructions
                .iter_mut()
                .find(|i| {
                    i.id == *instruction_id
                        && i.attempt_id == Some(*attempt_id)
                        && i.task_id == d.task_id
                        && i.spec_revision == d.spec_revision
                })
                .ok_or_else(|| invalid("wrong control attempt/revision"))?;
            i.acknowledged = true;
            let pending = state.instructions.iter().any(|i| {
                i.task_id == d.task_id
                    && i.spec_revision == d.spec_revision
                    && i.attempt_id.is_none_or(|a| a == *attempt_id)
                    && !d.instruction_ids.contains(&i.id)
                    && !i.acknowledged
            });
            state
                .deliveries
                .iter_mut()
                .find(|d| d.attempt_id == *attempt_id)
                .unwrap()
                .blocked = pending;
        }
        Command::Acknowledge {
            attempt_id,
            manifest_hash,
        } => {
            let current = state.current().revision;
            let instruction_ids = {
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
                d.instruction_ids.clone()
            };
            // A bounded guidance brief is delivered once: after this attempt
            // acknowledges its manifest, a later invocation does not replay it.
            for instruction in state
                .instructions
                .iter_mut()
                .filter(|i| instruction_ids.contains(&i.id))
            {
                instruction.acknowledged = true;
            }
        }
        Command::Evidence { evidence } => {
            if evidence.assertion_failure {
                driver::verify_assertion_evidence(db, &run, evidence, &mut guards)?;
            }
            admit_check_evidence(&mut state, evidence)?;
        }
    }
    if matches!(
        request.command,
        Command::Initialize { .. } | Command::Amend { .. } | Command::ApplyPreview { .. }
    ) {
        // Serialize authority changes with legacy operations that began before opt-in.
        extra_changes.push(
            StateChange::update(
                EntityKind::Run,
                run.id.0.to_string(),
                EntityScope {
                    project_id: Some(run.project_id.0.to_string()),
                    ..Default::default()
                },
                run_revision,
                &run,
            )
            .map_err(storage)?,
        );
    }
    if let Command::ApplyPreview { preview_id, .. } = &request.command {
        if let Some(p) = state.previews.iter_mut().find(|p| p.id == *preview_id) {
            p.applied_event = Some(mutation_event);
        }
    }
    state.version += 1;
    let milestone = match &request.command {
        Command::DriverRepair { .. } => Some("driver-workflow-repaired"),
        Command::PrepareReviewCorrections { .. } => Some("review-correction-queued"),
        Command::RetryReviewCorrection { .. } => Some("review-correction-retry-authorized"),
        Command::ReserveReviewCorrection { .. } => Some("review-correction-reserved"),
        Command::FinishReviewCorrection { .. } => Some("review-correction-received"),
        Command::GrantAuthority { .. } => Some("driver-authority-granted"),
        Command::RevokeGrant { .. } => Some("driver-authority-revoked"),
        Command::ExtendPolicy { .. } => Some("driver-policy-extended"),
        Command::RefreshCheckpoint { .. } => Some("checkpoint-packet-refreshed"),
        Command::Apply { .. } => Some("checkpoint-applied"),
        Command::ApplyPreview { .. } => Some("specification-reconciled"),
        Command::PreviewRecovery { .. } => Some("checkpoint-recovery-previewed"),
        Command::ResolveRecovery { .. } => Some("checkpoint-recovery-answered"),
        Command::ApplyRecovery { .. } => Some("checkpoint-recovered"),
        Command::Resolve { .. } | Command::ResolvePreview { .. } => Some("human-response-recorded"),
        Command::ReviseQuestion { .. } => Some("human-request-revised"),
        Command::Startup { .. } => Some("startup-acknowledged"),
        Command::BindPrompt { .. } => Some("prompt-bound"),
        Command::ObserveLaunch { .. } => Some("launch-observed"),
        Command::CarryForward { .. } => Some("instruction-carried-forward"),
        Command::Queue { .. } => Some("instruction-queued"),
        Command::Evidence { .. } => Some("check-recorded"),
        Command::BeginAttemptLaunch { .. } => Some("attempt-launch-committed"),
        Command::FinishAttempt { .. } => Some("attempt-finished"),
        Command::ReconcileAttempt { .. } => Some("attempt-reconciled"),
        Command::Propose { proposal } if matches!(proposal.decision, Action::Escalate { .. }) => {
            Some("needs-human")
        }
        _ => None,
    };
    if let Some(kind) = milestone {
        state.milestones.push(Milestone {
            id: mutation_event,
            sequence: state.version,
            kind: kind.into(),
            at: Utc::now(),
        });
    }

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
        preconditions: merge_guards(guards)?,
        result: &state,
        changes: {
            extra_changes.push(change);
            extra_changes
        },
        event: {
            let mut event = NewEvent::from_context(
                ctx,
                "workflow controller",
                EventScope {
                    project_id: Some(run.project_id),
                    run_id: Some(run.id),
                    task_id: None,
                },
                "supervision.changed",
                json!({"version": state.version, "command": audit_command(&request.command)?}),
            );
            event.event_id = mutation_event;
            event
        },
    })
    .map_err(storage)
}
pub(super) fn admit_check_evidence(state: &mut SupervisionState, evidence: &CheckEvidence) -> CoreResult<()> {
validate_commit(&evidence.candidate)?;
bounded(&evidence.id, 200, "evidence ID")?;
if evidence.spec_revision != state.current().revision {
    return Err(invalid("stale validation evidence specification revision"));
}
if let Some(id) = &evidence.regression_plan {
    let plan = state.regression_plans.iter().find(|p| &p.id == id)
        .ok_or_else(|| invalid("unknown validation evidence regression plan"))?;
    if plan.command != evidence.command {
        return Err(invalid("validation evidence command differs from regression plan"));
    }
    if !plan.finding_ids.iter().all(|id| evidence.finding_ids.contains(id)) {
        return Err(invalid(format!(
            "regression-plan coverage mismatch: expected {}, submitted {}",
            json!(plan.finding_ids), json!(evidence.finding_ids)
        )));
    }
    if evidence.purpose == CheckPurpose::Validation {
        return Err(invalid("regression-plan evidence cannot replace full validation"));
    }
} else if evidence.command != state.current().content.verification {
    return Err(invalid("validation evidence command differs from approved verification"));
}
if evidence.dirty {
    return Err(invalid("dirty validation evidence worktree"));
}
if evidence.assertion_failure && (evidence.purpose != CheckPurpose::RegressionBefore || evidence.exit_code != 1) {
    return Err(invalid("assertion evidence requires a pre-fix probe with exit 1"));
}
if evidence.finished_at < evidence.started_at {
    return Err(invalid("validation evidence finished before it started"));
}
if evidence.log.is_empty() || evidence.worktree.is_empty() {
    return Err(invalid("validation evidence requires log and worktree paths"));
}
if state.evidence.iter().any(|e| e.id == evidence.id) {
    return Err(invalid("duplicate validation evidence ID"));
}
state.evidence.push(evidence.clone());
    Ok(())
}

fn audit_command(command: &Command) -> CoreResult<Value> {
    let mut public = serde_json::to_value(command).map_err(serialization)?;
    if matches!(command, Command::ReserveAttempt { .. }) {
        if let Some(attempt) = public.get_mut("attempt").and_then(Value::as_object_mut) {
            if let Some(recovery) = attempt.remove("recovery") {
                attempt.insert("recovery_hash".into(), json!(digest(&recovery)?));
            }
        }
    }
    Ok(public)
}

fn merge_guards(guards: Vec<StatePrecondition>) -> CoreResult<Vec<StatePrecondition>> {
    let mut revisions = std::collections::HashMap::new();
    let mut merged = Vec::new();
    for guard in guards {
        match revisions.insert((guard.kind, guard.id.clone()), guard.expected_revision) {
            Some(prior) if prior != guard.expected_revision => {
                return Err(CoreError::Recoverable(
                    "evidence changed while collecting transaction preconditions; reload and retry"
                        .into(),
                ))
            }
            Some(_) => {}
            None => merged.push(guard),
        }
    }
    Ok(merged)
}

fn validate_commit(commit: &CommitRef) -> CoreResult<()> {
    if commit.commit_id.len() != 40 || !commit.commit_id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(invalid("candidate must be a full Git SHA"));
    }
    Ok(())
}

// A global decision covers every task; a task decision must not block unrelated work.
fn dispatch_state_guard(
    state: &SupervisionState,
    task: Option<TaskId>,
    pending: bool,
) -> CoreResult<()> {
    if state.revisions.is_empty() {
        return Ok(());
    }
    if state.checkpoints.iter().any(|c| {
        c.spec_revision == state.current().revision
            && (c.task_id.is_none() || task.is_some_and(|t| c.task_id == Some(t)))
            && c.status != CheckpointStatus::Superseded
            && (c
                .proposal
                .as_ref()
                .is_some_and(|p| matches!(p.decision, Action::Stop {}))
                || c.status == CheckpointStatus::NeedsHuman
                || (pending && !matches!(c.status, CheckpointStatus::Applied)))
    }) {
        return Err(invalid("unresolved or stopped run/task checkpoint blocks dispatch; explicit checked recovery required"));
    }
    Ok(())
}

/// Planning authorization is checked before a coder can claim or be assigned work.
pub fn dispatch_guard(
    db: &Database,
    run: RunId,
    task: Option<TaskId>,
) -> CoreResult<Option<StatePrecondition>> {
    let Some((state, revision)) = snapshot(db, run)? else {
        return Ok(None);
    };
    if state.revisions.is_empty() {
        return Ok(Some(StatePrecondition {
            kind: EntityKind::Supervision,
            id: run.0.to_string(),
            expected_revision: revision,
        }));
    }

    dispatch_state_guard(&state, task, true)?;
    if state
        .revisions
        .last()
        .is_some_and(|r| r.content.phase != Phase::Implementation)
    {
        return Err(invalid("planning cannot authorize a coder claim/assignment; approve the exact implementation preview first"));
    }
    Ok(Some(StatePrecondition {
        kind: EntityKind::Supervision,
        id: run.0.to_string(),
        expected_revision: revision,
    }))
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
    if state.revisions.is_empty() {
        return Ok(Some(StatePrecondition {
            kind: EntityKind::Supervision,
            id: run.0.to_string(),
            expected_revision: revision,
        }));
    }

    let delivery = state
        .deliveries
        .iter()
        .rev()
        .find(|d| d.task_id == task && d.actor == actor)
        .ok_or_else(|| invalid("assignment has no delivery manifest"))?;
    if !state
        .attempts
        .iter()
        .any(|a| a.id == delivery.attempt_id && a.outcome == AttemptOutcome::Succeeded)
    {
        return Err(invalid("assignment lacks a successful terminal attempt receipt; timeout/incomplete/unknown is not a pass"));
    }
    if commits.is_some_and(|refs| {
        !delivery
            .candidate
            .as_ref()
            .is_some_and(|c| refs.contains(c))
    }) || !delivery.has_launch_evidence()
        || !delivery.acknowledged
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
fn run_project(db: &Database, run: RunId) -> CoreResult<ProjectId> {
    let (run, _): (Run, i64) = db
        .load(EntityKind::Run, &run.0.to_string())
        .map_err(storage)?
        .ok_or(CoreError::NotFound)?;
    Ok(run.project_id)
}

pub fn completion_guard(
    db: &Database,
    run: RunId,
    commits: &[CommitRef],
) -> CoreResult<Option<StatePrecondition>> {
    let Some((state, revision)) = snapshot(db, run)? else {
        return Ok(None);
    };
    if state.revisions.is_empty() {
        return Ok(Some(StatePrecondition {
            kind: EntityKind::Supervision,
            id: run.0.to_string(),
            expected_revision: revision,
        }));
    }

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
    if state.delivered_candidate.as_ref() != Some(candidate)
        || !commits.contains(candidate)
        || !state.evidence.iter().any(|e| {
            e.spec_revision == current
                && e.candidate == *candidate
                && e.exit_code == 0
                && e.purpose == CheckPurpose::Validation
                && !e.dirty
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
    let required_reviewers = authority::required_reviewers(db, run_project(db, run)?)?;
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
                d.task_id == task.id
                    && d.spec_revision == current
                    && d.has_launch_evidence()
                    && d.acknowledged
                    && !d.blocked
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
        if !eligible.iter().any(|d| d.role == Role::Coder) || reviewers.len() < required_reviewers {
            return Err(invalid("current specification lacks acknowledged coder/reviewer evidence for every delivered task"));
        }
    }
    if state.actions.iter().any(|a| {
        a.spec_revision == current
            && !a.decision.finding_groups.is_empty()
            && matches!(a.decision.decision, Action::Correct { .. })
            && a.decision.finding_groups.iter().any(|g| {
                !state.resolutions.iter().any(|r| {
                    r.action_id == a.id
                        && (r.finding_ids.is_empty()
                            || g.finding_ids.iter().all(|id| r.finding_ids.contains(id)))
                })
            })
    }) {
        return Err(invalid(
            "correction requires evidence-backed resolution, not merely dispatch",
        ));
    }
    if state.checkpoints.iter().any(|c| {
        c.spec_revision == current
            && !matches!(
                c.status,
                CheckpointStatus::Applied | CheckpointStatus::Superseded
            )
    }) {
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

impl Run {
    pub fn review_seconds(&self, default: u32) -> u32 {
        self.review_seconds.map_or(default, |granted| granted.max(default))
    }
    pub fn worker_seconds(&self, default: u32) -> u32 {
        self.worker_seconds.map_or(default, |granted| granted.max(default))
    }
}
