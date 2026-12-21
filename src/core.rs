use chrono::{DateTime, Duration as ChronoDuration, Utc};
use serde::{Deserialize, Serialize};
use thiserror::Error;
use uuid::Uuid;

macro_rules! id_type { ($($name:ident),+ $(,)?) => {$ (#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)] #[serde(transparent)] pub struct $name(pub Uuid); impl $name { pub fn new() -> Self { Self(Uuid::new_v4()) } } impl Default for $name { fn default() -> Self { Self::new() } })+}; }
id_type!(
    ProjectId,
    RepositoryId,
    RunId,
    TaskId,
    ActorId,
    SessionId,
    EventId,
    MessageId,
    ReviewId,
    ReviewRoundId,
    FindingId,
    HumanRequestId,
    WorkspaceId,
    GitOperationId
);

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct IdempotencyKey(pub String);
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    Supervisor,
    Driver,
    Coder,
    Reviewer,
    Cli,
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionContext {
    session_id: SessionId,
    actor_id: ActorId,
    role: Role,
}
impl SessionContext {
    #[allow(dead_code)] // Used by the F05 authenticator when its credential store is implemented.
    pub(crate) fn validated(session_id: SessionId, actor_id: ActorId, role: Role) -> Self {
        Self {
            session_id,
            actor_id,
            role,
        }
    }
    pub fn session_id(&self) -> SessionId {
        self.session_id
    }
    pub fn actor_id(&self) -> ActorId {
        self.actor_id
    }
    pub fn role(&self) -> Role {
        self.role
    }
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskStatus {
    Ready,
    Assigned,
    Coding,
    Submitted,
    InReview,
    RevisionRequired,
    Completed,
    Blocked,
    Failed,
    Cancelled,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunStatus {
    Active,
    Completed,
    Stopped,
    Failed,
    Cancelled,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HumanStatus {
    Pending,
    Resolved,
    Expired,
    Escalated,
}

#[derive(Debug, Error)]
pub enum CoreError {
    #[error("unauthenticated session")]
    Unauthenticated,
    #[error("role is not authorized for this operation")]
    Forbidden,
    #[error("resource not found")]
    NotFound,
    #[error("invalid request: {0}")]
    Invalid(String),
    #[error("idempotency key reused with a different request")]
    IdempotencyConflict,
    #[error("operation is in a recoverable state: {0}")]
    Recoverable(String),
    #[error("internal error: {0}")]
    Internal(String),
}
pub type CoreResult<T> = Result<T, CoreError>;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Project {
    pub id: ProjectId,
    pub name: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Repository {
    pub id: RepositoryId,
    pub project_id: ProjectId,
    pub name: String,
    pub canonical_path: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Run {
    pub id: RunId,
    pub project_id: ProjectId,
    pub goal: String,
    pub started_at: DateTime<Utc>,
    pub limits: WorkflowLimits,
    pub status: RunStatus,
    pub reviewed_commits: Vec<CommitRef>,
    pub outstanding_integration_steps: Vec<String>,
    pub outcome: Option<RunOutcome>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comparison: Option<RunComparison>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub driver: Option<DriverAttachment>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub deadline_extensions: Vec<DeadlineExtension>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub review_seconds: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worker_seconds: Option<u32>,
    /// Per-run overrides of project policy. A run may differ from its project without
    /// editing the project file, which would change every other run.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub policy: Option<RunPolicy>,
}

/// Run-scoped policy. Absent fields inherit the project's value.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct RunPolicy {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_independent_reviewers: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_review_rounds: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_task_retries: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_concurrent_assignments: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct DeadlineExtension {
    pub grant_id: Uuid,
    pub hours: u64,
    pub reason: String,
    pub at: DateTime<Utc>,
}

pub(crate) const RUN_DURATION_LIMIT_REASON: &str = "run duration limit reached";

impl Run {
    pub(crate) fn stopped_for_duration(&self) -> bool {
        self.status == RunStatus::Stopped
            && self.outcome.as_ref().is_some_and(|outcome| outcome.reason == RUN_DURATION_LIMIT_REASON)
    }

    pub fn effective_deadline(&self) -> DateTime<Utc> {
        let hours = self
            .limits
            .max_duration_hours
            .saturating_add(self.deadline_extensions.iter().map(|extension| extension.hours).sum());
        self.started_at + ChronoDuration::hours(hours.min(i64::MAX as u64 / 3600) as i64)
    }
}
/// Latest attachment; immutable attach/detach events preserve previous attachments.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DriverAttachment {
    pub actor_id: ActorId,
    pub session_id: SessionId,
    pub attached_at: DateTime<Utc>,
    pub detached_at: Option<DateTime<Utc>>,
}

/// D5 follow-up: parsed and persisted routing policy; delivery is not wired.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct NotificationRoutes {
    #[serde(default)]
    pub on_validation_failure: Vec<NotificationRecipient>,
    #[serde(default)]
    pub on_stop: Vec<NotificationRecipient>,
    #[serde(default)]
    pub on_completion: Vec<NotificationRecipient>,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum NotificationRecipient { Driver, Supervisor, Human }
/// D7 follow-up: ownership parses today in omp/workflow.ts; enforcement follows separately.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum GateOwner { Worker, Driver, Human }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct ComparisonWorkflow {
    pub candidates: u32,
    pub reviewers_per_candidate: u32,
    pub comparison_reviewers: u32,
    pub winner_approval: WinnerApproval,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum WinnerApproval {
    Human,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RunComparison {
    pub workflow: ComparisonWorkflow,
    /// Stable task IDs in candidate A, candidate B order.
    pub candidates: [TaskId; 2],
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub winner: Option<ComparisonWinner>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ComparisonWinner {
    pub task_id: TaskId,
    pub commit_id: String,
    pub reason: String,
    pub event_id: EventId,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct WorkflowLimits {
    pub max_duration_hours: u64,
    pub max_concurrent_assignments: u32,
    pub max_task_retries: u32,
    pub max_review_rounds: u32,
}

/// Canonical project settings after TOML and local paths have been validated.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ValidatedProjectConfig {
    pub name: String,
    pub repositories: Vec<ConfiguredRepository>,
    pub artifact_dir: String,
    pub workflow_limits: WorkflowLimits,
    pub review_policy: ReviewPolicy,
    /// `None` means no human gates are configured; `Some(false)` is explicit policy.
    pub human_gates: Option<HumanGatePolicy>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notify: Option<NotificationRoutes>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ConfiguredRepository {
    pub id: String,
    pub canonical_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct ReviewPolicy {
    pub min_independent_reviewers: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct HumanGatePolicy {
    #[serde(default)]
    pub completion_approval: bool,
    #[serde(default)]
    pub high_severity_deferral_approval: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RunOutcome {
    pub reason: String,
    pub remaining_task_ids: Vec<TaskId>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Task {
    pub id: TaskId,
    pub run_id: RunId,
    pub title: String,
    pub goal: String,
    pub status: TaskStatus,
    pub owner: Option<ActorId>,
    pub progress: Option<String>,
    pub attempts: u32,
    pub submitted_commits: Vec<CommitRef>,
    pub result: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Actor {
    pub id: ActorId,
    pub display_name: String,
    pub role: Role,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Agent {
    pub actor_id: ActorId,
    pub display_name: String,
    pub role: Role,
    pub status: AgentStatus,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AgentStatus {
    Active,
    Disconnected,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Message {
    pub id: MessageId,
    pub project_id: ProjectId,
    pub run_id: Option<RunId>,
    pub task_id: Option<TaskId>,
    pub sender: ActorId,
    pub body: String,
    pub event_id: EventId,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Workspace {
    pub id: WorkspaceId,
    pub assignment_id: String,
    pub task_id: TaskId,
    pub repository_id: RepositoryId,
    pub base_commit: String,
    pub branch: String,
    pub path: String,
    pub owner: ActorId,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Hash)]
pub struct CommitRef {
    pub repository_id: RepositoryId,
    pub commit_id: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ScopedRecheck {
    pub source_round_id: ReviewRoundId,
    pub dispositions: Vec<FindingDisposition>,
    pub delivery_start: usize,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ReviewRound {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recheck: Option<ScopedRecheck>,
    pub id: ReviewRoundId,
    pub task_id: TaskId,
    pub round: u32,
    pub commit_refs: Vec<CommitRef>,
    pub previous_finding_ids: Vec<FindingId>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ReviewFinding {
    pub id: FindingId,
    pub severity: FindingSeverity,
    pub location: String,
    pub evidence: String,
    pub proposed_correction: String,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum FindingSeverity {
    Low,
    Medium,
    High,
    Critical,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FindingDisposition {
    pub finding_id: FindingId,
    pub disposition: DispositionKind,
    pub reason: String,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DispositionKind {
    CorrectionRequired,
    Fixed,
    Accepted,
    Deferred,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ResolvedFindingAssessment {
    pub finding_id: FindingId,
    pub reason: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Review {
    #[serde(default)]
    pub resolved_findings: Vec<ResolvedFindingAssessment>,
    #[serde(default)]
    pub unverified: Vec<String>,
    pub id: ReviewId,
    pub round_id: ReviewRoundId,
    pub task_id: TaskId,
    pub reviewer: ActorId,
    pub passed: bool,
    pub findings: Vec<ReviewFinding>,
    pub event_id: EventId,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct HumanDecision {
    pub id: HumanRequestId,
    pub project_id: ProjectId,
    pub run_id: Option<RunId>,
    pub task_id: Option<TaskId>,
    /// Internal stable identity for a transition gate; absent for operator-created requests.
    pub gate_key: Option<String>,
    pub question: String,
    pub context: String,
    pub choices: Vec<String>,
    pub requested_by: ActorId,
    pub created_at: DateTime<Utc>,
    pub expires_at: Option<DateTime<Utc>>,
    pub on_expiry: Option<HumanExpiryAction>,
    pub status: HumanStatus,
    pub resolution: Option<HumanResolution>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum HumanExpiryAction {
    Expire,
    Escalate,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct HumanResolution {
    pub choice: String,
    pub actor_id: ActorId,
    pub reason: String,
    pub resolved_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CreateTask {
    pub run_id: RunId,
    pub title: String,
    pub goal: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AssignTask {
    pub task_id: TaskId,
    pub assignee: ActorId,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ClaimTask {
    pub task_id: TaskId,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ReleaseTask {
    pub task_id: TaskId,
    pub reason: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct UpdateProgress {
    pub task_id: TaskId,
    pub progress: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SendMessage {
    pub project_id: ProjectId,
    pub run_id: Option<RunId>,
    pub task_id: Option<TaskId>,
    pub body: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct WorkspaceRequest {
    pub task_id: TaskId,
    pub repository_id: RepositoryId,
    pub base_commit: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ReviewRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recheck_of: Option<ReviewRoundId>,
    pub task_id: TaskId,
    pub commit_refs: Vec<CommitRef>,
    pub previous_finding_ids: Vec<FindingId>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ListReviews {
    pub task_id: TaskId,
    pub page: PageRequest,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ListReviewRounds {
    pub task_id: TaskId,
    pub page: PageRequest,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct HumanRequest {
    pub project_id: ProjectId,
    pub run_id: Option<RunId>,
    pub task_id: Option<TaskId>,
    pub question: String,
    pub context: String,
    pub choices: Vec<String>,
    pub expires_at: Option<DateTime<Utc>>,
    pub on_expiry: Option<HumanExpiryAction>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ListHumanRequests {
    pub project_id: ProjectId,
    pub page: PageRequest,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CreateRun {
    pub project_id: ProjectId,
    pub goal: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub policy: Option<RunPolicy>,
    /// The exact specification the caller intends to initialize. When present,
    /// the coordinator validates it before creating a run, so a rejected intake
    /// cannot become an empty run that a later corrected start must repair.
    /// The value is validated by the supervision module rather than this core type.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub intake: Option<serde_json::Value>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct CreateComparisonRun {
    pub project_id: ProjectId,
    pub goal: String,
    pub workflow: ComparisonWorkflow,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub intake: Option<serde_json::Value>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct SelectCandidate {
    pub run_id: RunId,
    pub task_id: TaskId,
    pub commit_id: String,
    pub reason: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CreateTaskWithDependencies {
    pub run_id: RunId,
    pub title: String,
    pub goal: String,
    pub dependencies: Vec<TaskId>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SubmitTask {
    pub task_id: TaskId,
    pub commits: Vec<CommitRef>,
    pub summary: String,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RepairMode {
    RetryOnce,
    ResetAttempts,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct RepairTask {
    pub run_id: RunId,
    pub task_id: TaskId,
    pub mode: RepairMode,
    pub reason: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct RepairResult {
    pub run: Run,
    pub task: Task,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct CompleteRun {
    pub run_id: RunId,
    pub outstanding_integration_steps: Vec<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct FinalTaskDisposition {
    pub task_id: TaskId,
    pub outcome: FinalTaskOutcome,
    pub reason: String,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum FinalTaskOutcome {
    Completed,
    Blocked,
    Failed,
    Cancelled,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ArtifactRef {
    pub run_id: RunId,
    pub kind: String,
    pub path: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AvailableWork {
    pub tasks: Vec<Task>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ResolveHumanRequest {
    pub request_id: HumanRequestId,
    pub choice: String,
    pub reason: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct InspectWorkspace {
    pub workspace_id: WorkspaceId,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct WorkspaceInspection {
    pub workspace: Workspace,
    pub head: CommitRef,
    /// True when committed work can be captured: ignored local files do not block it.
    pub capture_ready: bool,
    /// Strict worktree cleanliness, including ignored files, for safe deletion.
    pub clean: bool,
    pub changed_paths: Vec<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CaptureWorkspaceCommits {
    pub workspace_id: WorkspaceId,
    pub expected_head: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CleanupWorkspace {
    pub workspace_id: WorkspaceId,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ReadMessages {
    pub project_id: ProjectId,
    pub task_id: Option<TaskId>,
    pub page: PageRequest,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SubmitReview {
    #[serde(default)]
    pub resolved_findings: Vec<ResolvedFindingAssessment>,
    #[serde(default)]
    pub unverified: Vec<String>,
    pub round_id: ReviewRoundId,
    pub passed: bool,
    pub summary: String,
    pub findings: Vec<ReviewFinding>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct DispositionFindings {
    pub task_id: TaskId,
    pub dispositions: Vec<FindingDisposition>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Mutation<T> {
    pub value: T,
    pub event_id: EventId,
    pub replayed: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PageRequest {
    pub limit: u32,
    pub after: Option<EventCursor>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(transparent)]
pub struct EventCursor(pub String);
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Page<T> {
    pub items: Vec<T>,
    pub next_cursor: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct EventScope {
    pub project_id: Option<ProjectId>,
    pub run_id: Option<RunId>,
    pub task_id: Option<TaskId>,
}
/// The durable position of the authoritative event history for a scope. A
/// subscription starts from this cursor so no transition can arrive between an
/// initial status snapshot and the first replay.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TimelineHead {
    pub sequence: u64,
    pub cursor: String,
}
/// A bounded long-poll over the authoritative event history. The request is a
/// read: replaying it never performs the transition it reports.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TimelineWait {
    pub scope: EventScope,
    pub after: Option<EventCursor>,
    pub limit: u32,
    pub timeout_ms: u64,
    #[serde(default)]
    pub event_types: Vec<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Event {
    pub schema_version: u16,
    pub sequence: u64,
    pub event_id: EventId,
    pub occurred_at: DateTime<Utc>,
    pub actor: Actor,
    pub project_id: Option<ProjectId>,
    pub run_id: Option<RunId>,
    pub task_id: Option<TaskId>,
    pub event_type: String,
    pub payload: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct GitOperationIntent {
    pub id: GitOperationId,
    pub assignment_key: String,
    pub repository_id: RepositoryId,
    pub canonical_repository_path: String,
    pub base_commit: String,
    pub branch: String,
    pub worktree_path: String,
    pub owner: ActorId,
    pub checkpoint: GitCheckpoint,
    pub observed: Option<ObservedGitState>,
    pub result: Option<Workspace>,
    pub recovery_reason: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ObservedGitState {
    pub repository_path: String,
    pub worktree_path: String,
    pub branch: Option<String>,
    pub head_commit: Option<String>,
    pub clean: Option<bool>,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum GitCheckpoint {
    Prepared,
    MutationStarted,
    GitApplied,
    Recorded,
    CleanupStarted,
    Cleaned,
    Conflict,
}

pub trait CredentialIssuer: Send + Sync {
    fn bootstrap_supervisor(
        &self,
        bootstrap_secret: &str,
        actor_name: &str,
        key: IdempotencyKey,
    ) -> CoreResult<IssuedCredential>;
    fn issue_driver(
        &self,
        supervisor: &SessionContext,
        actor_name: &str,
        key: IdempotencyKey,
    ) -> CoreResult<IssuedCredential>;
    fn issue_agent(
        &self,
        supervisor: &SessionContext,
        actor_name: &str,
        role: AgentRole,
        key: IdempotencyKey,
    ) -> CoreResult<IssuedCredential>;
    fn issue_cli(
        &self,
        supervisor: &SessionContext,
        actor_name: &str,
        key: IdempotencyKey,
    ) -> CoreResult<IssuedCredential>;
    fn revoke(
        &self,
        supervisor: &SessionContext,
        session: SessionId,
        key: IdempotencyKey,
    ) -> CoreResult<()>;
}
/// Resolves a bearer credential to a coordinator-validated context. The result cannot be
/// deserialized from client input or constructed outside this crate.
pub trait SessionAuthenticator: Send + Sync {
    fn authenticate(&self, bearer_credential: &str) -> CoreResult<SessionContext>;
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AgentRole {
    Coder,
    Reviewer,
}
#[derive(Clone, PartialEq, Eq)]
pub struct IssuedCredential {
    pub session_id: SessionId,
    pub actor_id: ActorId,
    /// Present only on the first successful return. Retries never recover plaintext credentials.
    pub secret: Option<String>,
    pub replayed: bool,
}
impl std::fmt::Debug for IssuedCredential {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("IssuedCredential")
            .field("session_id", &self.session_id)
            .field("actor_id", &self.actor_id)
            .field("secret", &self.secret.as_ref().map(|_| "[REDACTED]"))
            .field("replayed", &self.replayed)
            .finish()
    }
}
#[cfg(test)]
mod authentication_contract_tests {
    use super::*;

    struct CredentialMap;
    impl SessionAuthenticator for CredentialMap {
        fn authenticate(&self, credential: &str) -> CoreResult<SessionContext> {
            match credential {
                "coder-token" => Ok(SessionContext::validated(
                    SessionId::new(),
                    ActorId::new(),
                    Role::Coder,
                )),
                _ => Err(CoreError::Unauthenticated),
            }
        }
    }

    #[test]
    fn client_role_claim_cannot_override_validated_credential_role() {
        let client_claim = Role::Supervisor;
        let context = CredentialMap.authenticate("coder-token").unwrap();
        assert_eq!(client_claim, Role::Supervisor);
        assert_eq!(context.role(), Role::Coder);
        assert!(CredentialMap
            .authenticate("forged-supervisor-token")
            .is_err());
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DriverTransition {
    pub run_id: RunId,
    pub reason: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DriverDecision {
    pub run_id: RunId,
    pub reason: String,
    pub decision: DriverDecisionKind,
    /// The driver's chosen alternative for a graph decision, recorded for audit so
    /// an unattached or stale session cannot author a choice invisibly.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selection: Option<String>,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DriverDecisionKind { Retry, PublishApproval, DriverChoice }
