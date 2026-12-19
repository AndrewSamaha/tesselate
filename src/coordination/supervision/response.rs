use super::*;
use std::{collections::HashSet, fs, path::Path};

const SCOPE_PREFIX: &str =
    "Prior unresolved findings for explicit reconciliation, each with a stable short reference: ";
const SCOPE_SUFFIX: &str = ". This is a scoped re-review of the unchanged submission at ";
const REVIEW_LIMIT: usize = 64 * 1024;
const VERDICT_CONFLICT: &str = "pass_with_unverified";
const MAX_RETRY_OUTPUT_TOKENS: u32 = 2048;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct CorrectionBudget {
    pub calls: u32,
    pub input_tokens: u32,
    pub output_tokens: u32,
    pub seconds: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ModelUsage {
    pub input_tokens: Option<u32>,
    pub cached_tokens: Option<u32>,
    pub output_tokens: Option<u32>,
    pub cost_usd: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct DispositionPatch {
    pub r#ref: usize,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "code", rename_all = "snake_case", deny_unknown_fields)]
pub enum CorrectionResult {
    Patch { patch: DispositionPatch },
    ClarifyVerdict { passed: bool },
    InvalidPatch,
    InsufficientEvidence,
    TransportFailed,
    TransportUnavailable,
    InputBudgetExceeded,
    Expired,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct CorrectionProviderOutcome {
    pub http_status: u16,
    pub finish_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct CorrectionTurn {
    pub ordinal: u32,
    pub reserved_at: DateTime<Utc>,
    pub request_hash: String,
    pub receipt_hash: Option<String>,
    pub result: Option<CorrectionResult>,
    pub usage: Option<ModelUsage>,
    pub received_at: Option<DateTime<Utc>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<CorrectionProviderOutcome>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CorrectionRetry {
    pub cause: String,
    pub ordinal: u32,
    pub output_tokens: u32,
    pub prior_deadline: Option<DateTime<Utc>>,
    pub prior_receipt_hash: String,
    pub reason: String,
    pub requested_by: ActorId,
    pub authorized_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ReviewCorrection {
    pub attempt_id: Uuid,
    pub task_id: TaskId,
    pub round_id: ReviewRoundId,
    pub reviewer: ActorId,
    pub spec_revision: u32,
    pub scope_hash: String,
    pub commit_refs: Vec<CommitRef>,
    pub scoped_dispositions: Vec<ScopeDisposition>,
    pub response_hash: String,
    pub log_hash: String,
    pub prompt_hash: String,
    pub model: Option<String>,
    pub diagnostic: String,
    pub missing_ref: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unverified_count: Option<usize>,
    pub path: String,
    pub budget: CorrectionBudget,
    pub reason: String,
    pub requested_by: ActorId,
    pub queued_at: DateTime<Utc>,
    pub deadline: Option<DateTime<Utc>>,
    pub review_hash: Option<String>,
    pub turns: Vec<CorrectionTurn>,
    pub blocked: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retry: Option<CorrectionRetry>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ScopeDisposition {
    pub finding_id: FindingId,
    pub disposition: DispositionKind,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CorrectionPreview {
    pub hash: String,
    pub plans: Vec<ReviewCorrection>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct RawReview {
    passed: bool,
    summary: String,
    findings: Vec<RawFinding>,
    #[serde(default)]
    unverified: Vec<String>,
    #[serde(default)]
    resolved_findings: Vec<RawAssessment>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct RawFinding {
    severity: FindingSeverity,
    location: String,
    evidence: String,
    proposed_correction: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(untagged)]
enum RawAssessment {
    Ref(DispositionPatch),
    Id(ResolvedFindingAssessment),
}

struct Source {
    round: ReviewRound,
    review: RawReview,
    bound: Vec<ResolvedFindingAssessment>,
    response_hash: String,
    log_hash: String,
    prompt_hash: String,
    model: Option<String>,
    missing_array: bool,
    missing: Vec<usize>,
    reviewer: ActorId,
    log_path: std::path::PathBuf,
}

fn fingerprint(text: &[u8]) -> String {
    format!("{:x}", Sha256::digest(text))
}

fn valid_hash(hash: &str) -> bool {
    hash.len() == 64
        && hash
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn retained_file(path: &Path, limit: u64) -> CoreResult<Vec<u8>> {
    use std::io::Read;
    use std::os::unix::fs::OpenOptionsExt;
    let file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .map_err(|_| invalid("retained response file is unavailable"))?;
    if !file
        .metadata()
        .map_err(|_| invalid("cannot verify retained file"))?
        .is_file()
    {
        return Err(invalid("retained response path is not a regular file"));
    }
    let mut content = Vec::new();
    file.take(limit + 1)
        .read_to_end(&mut content)
        .map_err(|_| invalid("cannot read retained response"))?;
    if content.len() as u64 > limit {
        return Err(invalid("retained response exceeds its evidence ceiling"));
    }
    Ok(content)
}

fn official_json<'a>(text: &'a str, manifest: &str) -> CoreResult<&'a str> {
    let (ack, text) = text
        .trim()
        .split_once('\n')
        .ok_or_else(|| invalid("missing standalone response acknowledgment"))?;
    if ack.trim_end() != format!("TESSELATE_ACK {manifest}") {
        return Err(invalid(
            "response does not acknowledge its exact assignment",
        ));
    }
    let text = text.trim();
    let text = if let Some(body) = text
        .strip_prefix("```json")
        .or_else(|| text.strip_prefix("```"))
    {
        body.strip_suffix("```")
            .ok_or_else(|| invalid("malformed response JSON fence"))?
            .trim()
    } else {
        text
    };
    if text.len() > REVIEW_LIMIT {
        return Err(invalid("response exceeds review evidence ceiling"));
    }
    Ok(text)
}

fn decode_review(text: &str) -> CoreResult<(RawReview, bool)> {
    let value: Value =
        serde_json::from_str(text).map_err(|_| invalid("malformed response JSON"))?;
    let map = value
        .as_object()
        .ok_or_else(|| invalid("review response must be an object"))?;
    let missing_array = !map.contains_key("findings");
    let with_array;
    let input = if missing_array {
        let body = text
            .trim_start()
            .strip_prefix('{')
            .ok_or_else(|| invalid("invalid review object"))?;
        with_array = format!("{{\"findings\":[],{body}");
        &with_array
    } else {
        text
    };
    let review: RawReview = serde_json::from_str(input)
        .map_err(|_| invalid("invalid review shape or duplicate field"))?;
    if review.summary.trim().is_empty()
        || review.resolved_findings.len() > 100
        || review.unverified.len() > 100
        || review
            .unverified
            .iter()
            .any(|item| item.trim().is_empty() || item.len() > 2000)
        || review.findings.iter().any(|item| {
            [&item.location, &item.evidence, &item.proposed_correction]
                .iter()
                .any(|s| s.trim().is_empty())
        })
        || (review.passed && !review.findings.is_empty())
        || (!review.passed && review.findings.is_empty() && review.unverified.is_empty())
        || (missing_array && (!review.passed || !review.unverified.is_empty()))
    {
        return Err(invalid(
            "response has conflicting verdict, findings or unverified evidence",
        ));
    }
    Ok((review, missing_array))
}

fn scope_map(prompt: &str, round: &ReviewRound) -> CoreResult<Vec<Vec<FindingId>>> {
    let encoded = prompt
        .rsplit_once(SCOPE_PREFIX)
        .ok_or_else(|| invalid("retained prompt does not contain a pinned review scope"))?
        .1;
    let (data, suffix) = encoded
        .split_once(if round.recheck.is_some() {
            SCOPE_SUFFIX
        } else {
            ". Assess each prior finding"
        })
        .ok_or_else(|| invalid("retained prompt review scope cannot be reconstructed"))?;
    let list: Vec<Value> =
        serde_json::from_str(data).map_err(|_| invalid("invalid pinned reference map"))?;
    if let Some(scope) = &round.recheck {
        let head = round
            .commit_refs
            .last()
            .ok_or_else(|| invalid("round needs a head"))?;
        if !suffix.starts_with(&format!("{}.", head.commit_id))
            || list.len() != scope.dispositions.len()
        {
            return Err(invalid(
                "retained prompt does not describe the same scoped review",
            ));
        }
    }
    list.iter()
        .enumerate()
        .map(|(i, value)| {
            let ids: Vec<FindingId> = serde_json::from_value(value["finding_ids"].clone())
                .map_err(|_| invalid("invalid retained reference IDs"))?;
            if value["ref"] != json!(i + 1)
                || ids.is_empty()
                || ids
                    .iter()
                    .any(|id| !round.previous_finding_ids.contains(id))
            {
                return Err(invalid(
                    "retained reference does not match the review round",
                ));
            }
            if let Some(scope) = &round.recheck {
                let d = &scope.dispositions[i];
                if ids != [d.finding_id]
                    || value["disposition"] != json!(d.disposition)
                    || value["resolution"] != json!(d.reason)
                {
                    return Err(invalid("retained reference disposition has changed"));
                }
            }
            Ok(ids)
        })
        .collect()
}

fn bind_review(
    review: &RawReview,
    map: &[Vec<FindingId>],
    round: &ReviewRound,
) -> CoreResult<(Vec<ResolvedFindingAssessment>, Vec<usize>)> {
    let mut known = HashSet::new();
    let mut bound = Vec::new();
    for entry in &review.resolved_findings {
        let (ids, reason) = match entry {
            RawAssessment::Ref(patch) => (
                patch
                    .r#ref
                    .checked_sub(1)
                    .and_then(|i| map.get(i))
                    .map(Vec::as_slice)
                    .ok_or_else(|| invalid("unknown assessment ref"))?,
                &patch.reason,
            ),
            RawAssessment::Id(entry) => (std::slice::from_ref(&entry.finding_id), &entry.reason),
        };
        for id in ids {
            if !known.insert(*id)
                || !round.previous_finding_ids.contains(id)
                || reason.trim().is_empty()
                || reason.len() > 2000
                || round
                    .recheck
                    .as_ref()
                    .is_some_and(|s| !s.dispositions.iter().any(|d| d.finding_id == *id))
            {
                return Err(invalid(
                    "assessment contains duplicate, ineligible or unsupported evidence",
                ));
            }
            bound.push(ResolvedFindingAssessment {
                finding_id: *id,
                reason: reason.clone(),
            });
        }
    }
    if bound.len() > 100 {
        return Err(invalid("too many bound assessments"));
    }
    let missing = if review.passed && round.recheck.is_some() {
        map.iter()
            .enumerate()
            .filter(|(_, ids)| ids.iter().any(|id| !known.contains(id)))
            .map(|(i, _)| i + 1)
            .collect()
    } else {
        vec![]
    };
    Ok((bound, missing))
}

fn current_round(
    db: &Database,
    run: &Run,
    task_id: TaskId,
    guards: &mut Vec<StatePrecondition>,
) -> CoreResult<ReviewRound> {
    let (task, task_revision): (Value, i64) = db
        .load(EntityKind::Task, &task_id.0.to_string())
        .map_err(storage)?
        .ok_or(CoreError::NotFound)?;
    let task: Task =
        serde_json::from_value(task.get("task").unwrap_or(&task).clone()).map_err(serialization)?;
    if task.run_id != run.id || task.status != TaskStatus::InReview {
        return Err(invalid("task is not accepting review results"));
    }
    let page: Page<ReviewRound> = db
        .list_entities(
            EntityKind::ReviewRound,
            &EntityScope {
                run_id: Some(run.id.0.to_string()),
                task_id: Some(task_id.0.to_string()),
                ..Default::default()
            },
            PageRequest {
                limit: 500,
                after: None,
            },
        )
        .map_err(storage)?;
    if page.items.len() >= 500 {
        return Err(invalid("review-round evidence capacity exhausted"));
    }
    let round = page
        .items
        .into_iter()
        .max_by_key(|r| r.round)
        .ok_or(CoreError::NotFound)?;
    if task.submitted_commits != round.commit_refs {
        return Err(invalid("candidate changed after review dispatch"));
    }
    let (_, rev): (ReviewRound, i64) = db
        .load(EntityKind::ReviewRound, &round.id.0.to_string())
        .map_err(storage)?
        .ok_or(CoreError::NotFound)?;
    guards.extend([
        StatePrecondition {
            kind: EntityKind::Task,
            id: task_id.0.to_string(),
            expected_revision: task_revision,
        },
        StatePrecondition {
            kind: EntityKind::ReviewRound,
            id: round.id.0.to_string(),
            expected_revision: rev,
        },
    ]);
    Ok(round)
}

fn original_response(
    db: &Database,
    run: &Run,
    state: &SupervisionState,
    id: Uuid,
    guards: &mut Vec<StatePrecondition>,
) -> CoreResult<Source> {
    let attempt = state
        .attempts
        .iter()
        .find(|a| a.id == id)
        .ok_or(CoreError::NotFound)?;
    let task_id = attempt
        .task_id
        .ok_or_else(|| invalid("unscoped original attempt"))?;
    if attempt.role != "reviewer" || attempt.outcome != AttemptOutcome::Failed {
        return Err(invalid(
            "only a rejected reviewer response can be recovered",
        ));
    }
    let original: Value = serde_json::from_str(attempt.receipt.as_deref().unwrap_or_default())
        .map_err(|_| invalid("missing original terminal ledger receipt"))?;
    if original["result"]["outcome"] != "invalid_output" {
        return Err(invalid("response did not fail output validation"));
    }
    let round = current_round(db, run, task_id, guards)?;
    if !attempt.label.ends_with(&format!("-round-{}", round.round)) {
        return Err(invalid(
            "attempt was not dispatched for the active review round",
        ));
    }
    let (delivery_idx, delivery) = state
        .deliveries
        .iter()
        .enumerate()
        .rev()
        .find(|(_, d)| {
            d.task_id == task_id
                && state
                    .deliveries
                    .iter()
                    .any(|original| original.attempt_id == id && original.actor == d.actor)
        })
        .ok_or_else(|| invalid("delivery is missing"))?;
    if delivery.attempt_id != id
        || delivery.role != Role::Reviewer
        || !delivery.stock
        || !delivery.acknowledged
        || delivery.blocked
        || delivery.spec_revision != state.current().revision
        || delivery.candidate.as_ref() != round.commit_refs.last()
        || round
            .recheck
            .as_ref()
            .is_some_and(|s| delivery_idx < s.delivery_start)
    {
        return Err(invalid(
            "review delivery is stale, unacknowledged or blocked",
        ));
    }
    let prompt_evidence = delivery
        .prompt
        .as_ref()
        .ok_or_else(|| invalid("prompt binding is missing"))?;
    let receipt_path = original["path"]
        .as_str()
        .and_then(|s| s.strip_suffix(".receipt.json"))
        .filter(|s| s.ends_with(".log"))
        .ok_or_else(|| invalid("invalid original receipt path"))?;
    let log = Path::new(receipt_path);
    if !log.is_absolute()
        || log
            .parent()
            .and_then(Path::file_name)
            .and_then(|name| name.to_str())
            != Some(&run.id.0.to_string())
        || !log
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|s| s.starts_with(&format!("{}-", attempt.label)))
    {
        return Err(invalid("original receipt is outside its run or assignment"));
    }
    let receipt: Value = serde_json::from_slice(&retained_file(
        Path::new(&format!("{receipt_path}.receipt.json")),
        16_384,
    )?)
    .map_err(serialization)?;
    let end = receipt["finished_at"]
        .as_str()
        .and_then(|s| s.parse::<DateTime<Utc>>().ok());
    if receipt != original["transport"]
        || receipt["id"] != json!(id)
        || receipt["launched"] != true
        || receipt["code"] != 0
        || !receipt["signal"].is_null()
        || !receipt["error"].is_null()
        || receipt["timed_out"] != false
        || receipt["cancelled"] != false
        || end.is_none_or(|t| t < attempt.started_at || t > attempt.deadline_at)
        || receipt["prompt_hash"] != prompt_evidence.hash
    {
        return Err(invalid(
            "original process did not complete with a matching receipt",
        ));
    }
    let request: Value = serde_json::from_slice(&retained_file(
        Path::new(&format!("{receipt_path}.request.json")),
        256 * 1024,
    )?)
    .map_err(serialization)?;
    let prompt = request["prompt"]
        .as_str()
        .ok_or_else(|| invalid("retained request lacks a prompt"))?;
    if request["id"] != json!(id)
        || request["log"] != receipt_path
        || request["receipt"] != original["path"]
        || request["manifest"] != delivery.manifest_hash
        || request["binary"] != "freehand"
        || request["stdin_prompt"] != true
        || request["prompt_hash"] != prompt_evidence.hash
        || fingerprint(prompt.as_bytes()) != prompt_evidence.hash
        || !prompt.starts_with("Independent reviewer ")
        || !prompt.contains(&format!(
            "for Tesselate task {}, review round {}.",
            task_id.0, round.round
        ))
    {
        return Err(invalid(
            "retained request does not match its delivery manifest",
        ));
    }
    let body = retained_file(log, 64 * 1024 * 1024)?;
    let log_hash = fingerprint(&body);
    if receipt["log_hash"] != log_hash
        || prompt_evidence.launch_log_hash.as_deref() != Some(&log_hash)
    {
        return Err(invalid("retained response log hash mismatch"));
    }
    let log_text =
        std::str::from_utf8(&body).map_err(|_| invalid("invalid response log encoding"))?;
    let final_line = log_text.trim_end().rsplit('\n').next().unwrap_or_default();
    let event: Value =
        serde_json::from_str(final_line).map_err(|_| invalid("missing final response event"))?;
    if event["type"] != "result" || !matches!(event["status"].as_str(), Some("done" | "replied")) {
        return Err(invalid("missing successful final response"));
    }
    let response = official_json(
        event["summary"]
            .as_str()
            .ok_or_else(|| invalid("missing final answer"))?,
        &delivery.manifest_hash,
    )?;
    let (review, missing_array) = decode_review(response)?;
    let map = scope_map(prompt, &round)?;
    let (bound, missing) = bind_review(&review, &map, &round)?;
    let model = event["model"]
        .as_str()
        .filter(|name| !name.is_empty() && name.len() <= 256);
    let requested = request["args"].as_array().and_then(|list| {
        list.iter()
            .filter_map(Value::as_str)
            .find_map(|arg| arg.strip_prefix("--model="))
    });
    let model = model
        .filter(|reported| requested.is_none_or(|name| name == *reported))
        .map(str::to_owned);
    Ok(Source {
        round,
        review,
        bound,
        response_hash: fingerprint(response.as_bytes()),
        log_hash,
        prompt_hash: prompt_evidence.hash.clone(),
        model,
        missing_array,
        missing,
        reviewer: delivery.actor,
        log_path: log.into(),
    })
}

fn draft_digest(review: &RawReview, bound: &[ResolvedFindingAssessment]) -> CoreResult<String> {
    digest(
        &json!({"passed":review.passed,"summary":review.summary,"findings":review.findings,"unverified":review.unverified,"resolved_findings":bound}),
    )
}

pub(super) fn prepare(
    db: &Database,
    run: &Run,
    state: &SupervisionState,
    actor: ActorId,
    ids: &[Uuid],
    reason: &str,
    budget: CorrectionBudget,
    historical: bool,
    guards: &mut Vec<StatePrecondition>,
) -> CoreResult<CorrectionPreview> {
    bounded(reason, 500, "response recovery reason")?;
    if ids.is_empty()
        || ids.len() > 10
        || ids.iter().collect::<HashSet<_>>().len() != ids.len()
        || !(1..=2).contains(&budget.calls)
        || !(1..=4096).contains(&budget.input_tokens)
        || !(1..=512).contains(&budget.output_tokens)
        || !(1..=90).contains(&budget.seconds)
    {
        return Err(invalid("invalid response recovery selection or budget"));
    }
    if (historical
        && state.attempts.iter().any(|a| {
            matches!(
                a.outcome,
                AttemptOutcome::Reserved | AttemptOutcome::Running | AttemptOutcome::Unknown
            )
        }))
        || state
            .checkpoints
            .iter()
            .any(|c| c.status == CheckpointStatus::NeedsHuman)
    {
        return Err(invalid(
            "response recovery cannot overlap live, ambiguous or human-blocked work",
        ));
    }
    let mut plans = Vec::new();
    for id in ids {
        if state.review_corrections.iter().any(|p| p.attempt_id == *id) {
            return Err(invalid("response recovery already exists for this attempt"));
        }
        let source = original_response(db, run, state, *id, guards)?;
        let round = &source.round;
        let reviews: Page<Review> = db
            .list_entities(
                EntityKind::Review,
                &EntityScope {
                    run_id: Some(run.id.0.to_string()),
                    task_id: Some(round.task_id.0.to_string()),
                    owner_id: Some(source.reviewer.0.to_string()),
                    ..Default::default()
                },
                PageRequest {
                    limit: 500,
                    after: None,
                },
            )
            .map_err(storage)?;
        if reviews.items.len() >= 500 || reviews.items.iter().any(|r| r.round_id == round.id) {
            return Err(invalid(
                "reviewer already has a verdict or review history is ambiguous",
            ));
        }
        let unverified_count = (source.review.passed && !source.review.unverified.is_empty())
            .then_some(source.review.unverified.len());
        let (diagnostic, path, missing_ref, review_hash) = if unverified_count.is_some() {
            (VERDICT_CONFLICT, "/passed", None, None)
        } else {
            match (source.missing_array, source.missing.as_slice()) {
                (true, []) => (
                    "missing_array",
                    "/findings",
                    None,
                    Some(draft_digest(&source.review, &source.bound)?),
                ),
                (false, [id]) => ("missing_assessment", "/resolved_findings", Some(*id), None),
                _ => return Err(invalid("no permitted minimal correction for this response")),
            }
        };
        plans.push(ReviewCorrection {
            attempt_id: *id,
            task_id: round.task_id,
            round_id: round.id,
            reviewer: source.reviewer,
            spec_revision: state.current().revision,
            scope_hash: digest(round)?,
            commit_refs: round.commit_refs.clone(),
            scoped_dispositions: round
                .recheck
                .iter()
                .flat_map(|s| &s.dispositions)
                .map(|d| ScopeDisposition {
                    finding_id: d.finding_id,
                    disposition: d.disposition,
                })
                .collect(),
            response_hash: source.response_hash,
            log_hash: source.log_hash,
            prompt_hash: source.prompt_hash,
            model: source.model,
            diagnostic: diagnostic.into(),
            path: path.into(),
            missing_ref,
            unverified_count,
            review_hash,
            budget,
            reason: reason.into(),
            requested_by: actor,
            queued_at: DateTime::UNIX_EPOCH,
            deadline: None,
            turns: vec![],
            blocked: None,
            retry: None,
        });
    }
    let hash = digest(&(run.id, &plans))?;
    Ok(CorrectionPreview { hash, plans })
}

pub(super) fn validate_source(
    db: &Database,
    run: &Run,
    state: &SupervisionState,
    id: Uuid,
    guards: &mut Vec<StatePrecondition>,
) -> CoreResult<()> {
    let source = original_response(db, run, state, id, guards)?;
    let plan = state
        .review_corrections
        .iter()
        .find(|plan| plan.attempt_id == id)
        .ok_or(CoreError::NotFound)?;
    check_source(&source, plan, state.current().revision)
}

fn check_source(source: &Source, plan: &ReviewCorrection, revision: u32) -> CoreResult<()> {
    if source.response_hash != plan.response_hash
        || source.log_hash != plan.log_hash
        || source.prompt_hash != plan.prompt_hash
        || source.reviewer != plan.reviewer
        || source.model != plan.model
        || digest(&source.round)? != plan.scope_hash
        || revision != plan.spec_revision
    {
        return Err(invalid("response correction scope changed"));
    }
    Ok(())
}

fn transport_cause(provider: Option<&CorrectionProviderOutcome>) -> Option<&'static str> {
    match provider {
        Some(p) if p.http_status == 200 && p.finish_reason.as_deref() == Some("length") => {
            Some("output_truncated")
        }
        Some(p) if p.http_status == 429 && p.finish_reason.is_none() => Some("rate_limited"),
        _ => None,
    }
}

fn retry_cause(plan: &ReviewCorrection, turn: &CorrectionTurn) -> Option<&'static str> {
    if turn.result != Some(CorrectionResult::TransportFailed) {
        return None;
    }
    transport_cause(turn.provider.as_ref()).or_else(|| {
        (turn.provider.is_none()
            && turn.usage.as_ref().and_then(|u| u.output_tokens) == Some(plan.budget.output_tokens))
        .then_some("suspected_output_truncation")
    })
}

pub(super) fn preview_retry(
    db: &Database,
    run: &Run,
    state: &SupervisionState,
    actor: ActorId,
    id: Uuid,
    reason: &str,
    output_tokens: u32,
    guards: &mut Vec<StatePrecondition>,
) -> CoreResult<CorrectionPreview> {
    bounded(reason, 500, "response retry reason")?;
    if state.attempts.iter().any(|a| {
        matches!(
            a.outcome,
            AttemptOutcome::Reserved | AttemptOutcome::Running | AttemptOutcome::Unknown
        )
    }) || state
        .checkpoints
        .iter()
        .any(|c| c.status == CheckpointStatus::NeedsHuman)
        || state
            .review_corrections
            .iter()
            .any(|p| p.turns.last().is_some_and(|t| t.result.is_none()))
    {
        return Err(invalid(
            "response retry cannot overlap live, ambiguous or human-blocked work",
        ));
    }
    let mut plan = state
        .review_corrections
        .iter()
        .find(|p| p.attempt_id == id)
        .cloned()
        .ok_or(CoreError::NotFound)?;
    let previous = plan
        .turns
        .last()
        .ok_or_else(|| invalid("response retry requires a finished correction call"))?;
    if plan.retry.is_some()
        || plan.review_hash.is_some()
        || plan.model.is_none()
        || plan.blocked.is_none()
        || plan.turns.len() as u32 >= plan.budget.calls
        || previous.ordinal != plan.turns.len() as u32
    {
        return Err(invalid("response correction cannot use another call"));
    }
    let cause = retry_cause(&plan, previous)
        .ok_or_else(|| invalid("the saved correction has no retryable transport diagnosis"))?;
    if !(plan.budget.output_tokens..=MAX_RETRY_OUTPUT_TOKENS).contains(&output_tokens)
        || (cause == "rate_limited" && output_tokens != plan.budget.output_tokens)
        || (cause == "suspected_output_truncation" && output_tokens == plan.budget.output_tokens)
    {
        return Err(invalid(
            "retry output cap must stay within policy; suspected truncation requires a higher cap, rate limits keep the original cap",
        ));
    }
    let source = original_response(db, run, state, id, guards)?;
    check_source(&source, &plan, state.current().revision)?;
    let path = source.log_path.with_file_name(format!(
        "response-correction-{id}-{}.json",
        previous.ordinal
    ));
    let bytes = retained_file(&path, 16 * 1024)?;
    let prior_receipt_hash = fingerprint(&bytes);
    if previous.receipt_hash.as_deref() != Some(&prior_receipt_hash) {
        return Err(invalid("saved correction receipt changed"));
    }
    let receipt: CorrectionReceipt =
        serde_json::from_slice(&bytes).map_err(|_| invalid("invalid correction receipt shape"))?;
    if receipt.attempt_id != id
        || receipt.ordinal != previous.ordinal
        || receipt.request_hash != previous.request_hash
        || Some(&receipt.result) != previous.result.as_ref()
        || receipt.usage != previous.usage
        || receipt.provider != previous.provider
        || Some(receipt.received_at) != previous.received_at
    {
        return Err(invalid(
            "saved correction receipt does not match its recorded turn",
        ));
    }
    plan.retry = Some(CorrectionRetry {
        cause: cause.into(),
        ordinal: previous.ordinal + 1,
        output_tokens,
        prior_deadline: plan.deadline,
        prior_receipt_hash,
        reason: reason.into(),
        requested_by: actor,
        authorized_at: DateTime::UNIX_EPOCH,
    });
    plan.blocked = None;
    plan.deadline = None;
    let hash = digest(&(run.id, run.effective_deadline(), &plan))?;
    Ok(CorrectionPreview {
        hash,
        plans: vec![plan],
    })
}

pub(super) fn reserve(
    run: &Run,
    plan: &mut ReviewCorrection,
    ordinal: u32,
    request_hash: &str,
) -> CoreResult<()> {
    if plan.blocked.is_some()
        || plan.review_hash.is_some()
        || (plan.missing_ref.is_none() && plan.diagnostic != VERDICT_CONFLICT)
        || !valid_hash(request_hash)
        || ordinal != plan.turns.len() as u32 + 1
        || ordinal > plan.budget.calls
        || plan.turns.last().is_some_and(|turn| turn.result.is_none())
    {
        return Err(invalid(
            "response correction already reserved, terminal or out of calls",
        ));
    }
    let now = Utc::now();
    let deadline = *plan.deadline.get_or_insert_with(|| {
        (now + chrono::Duration::seconds(plan.budget.seconds.into())).min(run.effective_deadline())
    });
    if now >= deadline {
        return Err(invalid("response correction time budget exhausted"));
    }
    plan.turns.push(CorrectionTurn {
        ordinal,
        reserved_at: now,
        request_hash: request_hash.into(),
        receipt_hash: None,
        result: None,
        usage: None,
        received_at: None,
        provider: None,
    });
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CorrectionReceipt {
    attempt_id: Uuid,
    ordinal: u32,
    request_hash: String,
    result: CorrectionResult,
    usage: Option<ModelUsage>,
    received_at: DateTime<Utc>,
    #[serde(default)]
    provider: Option<CorrectionProviderOutcome>,
}

pub(super) fn finish(
    db: &Database,
    run: &Run,
    state: &mut SupervisionState,
    id: Uuid,
    ordinal: u32,
    receipt_hash: &str,
    guards: &mut Vec<StatePrecondition>,
) -> CoreResult<()> {
    let mut source = original_response(db, run, state, id, guards)?;
    let revision = state.current().revision;
    let plan = state
        .review_corrections
        .iter_mut()
        .find(|plan| plan.attempt_id == id)
        .ok_or(CoreError::NotFound)?;
    check_source(&source, plan, revision)?;
    let turn = plan
        .turns
        .last_mut()
        .filter(|turn| turn.ordinal == ordinal && turn.result.is_none())
        .ok_or_else(|| invalid("no matching pending correction call"))?;
    let path = source
        .log_path
        .with_file_name(format!("response-correction-{id}-{ordinal}.json"));
    let bytes = retained_file(&path, 16 * 1024)?;
    if !valid_hash(receipt_hash) || fingerprint(&bytes) != receipt_hash {
        return Err(invalid("invalid correction receipt digest"));
    }
    let receipt: CorrectionReceipt =
        serde_json::from_slice(&bytes).map_err(|_| invalid("invalid correction receipt shape"))?;
    if receipt.attempt_id != id
        || receipt.ordinal != ordinal
        || receipt.request_hash != turn.request_hash
        || receipt.received_at < turn.reserved_at
        || receipt.received_at > Utc::now() + chrono::Duration::seconds(5)
        || receipt.provider.as_ref().is_some_and(|p| {
            !(100..=599).contains(&p.http_status)
                || p.finish_reason.as_ref().is_some_and(|r| {
                    r.is_empty()
                        || r.len() > 64
                        || !r
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
                })
        })
    {
        return Err(invalid("correction receipt does not match its reservation"));
    }
    let usage = receipt.usage;
    let output_cap = plan
        .retry
        .as_ref()
        .filter(|retry| retry.ordinal == ordinal)
        .map_or(plan.budget.output_tokens, |retry| retry.output_tokens);
    let over_budget = usage.as_ref().is_some_and(|u| {
        u.input_tokens.is_some_and(|n| n > plan.budget.input_tokens)
            || u.output_tokens.is_some_and(|n| n > output_cap)
    });
    let result = if over_budget || plan.deadline.is_none_or(|d| receipt.received_at > d) {
        CorrectionResult::Expired
    } else {
        receipt.result
    };
    let result = match &result {
        CorrectionResult::Patch { patch }
            if Some(patch.r#ref) == plan.missing_ref
                && !patch.reason.trim().is_empty()
                && patch.reason.len() <= 2000
                && source.review.summary.contains(&patch.reason) =>
        {
            let mut bound = source.bound;
            let finding_id = source
                .round
                .recheck
                .as_ref()
                .and_then(|s| s.dispositions.get(patch.r#ref - 1))
                .ok_or(CoreError::NotFound)?
                .finding_id;
            bound.push(ResolvedFindingAssessment {
                finding_id,
                reason: patch.reason.clone(),
            });
            plan.review_hash = Some(draft_digest(&source.review, &bound)?);
            result
        }
        CorrectionResult::ClarifyVerdict { passed: false }
            if plan.diagnostic == VERDICT_CONFLICT
                && source.review.passed
                && source.review.findings.is_empty()
                && !source.review.unverified.is_empty()
                && plan.unverified_count == Some(source.review.unverified.len()) =>
        {
            source.review.passed = false;
            plan.review_hash = Some(draft_digest(&source.review, &source.bound)?);
            result
        }
        CorrectionResult::Patch { .. } | CorrectionResult::ClarifyVerdict { .. } => {
            CorrectionResult::InvalidPatch
        }
        _ => result,
    };
    plan.blocked = match &result {
        CorrectionResult::Patch { .. } | CorrectionResult::ClarifyVerdict { .. } => None,
        CorrectionResult::InvalidPatch if ordinal < plan.budget.calls => None,
        CorrectionResult::InvalidPatch => Some("correction_calls_exhausted".into()),
        CorrectionResult::InsufficientEvidence => Some("insufficient_evidence".into()),
        CorrectionResult::TransportFailed => Some(
            match transport_cause(receipt.provider.as_ref()) {
                Some("output_truncated") => "correction_output_truncated",
                Some("rate_limited") => "correction_rate_limited",
                _ => "correction_transport_failed",
            }
            .into(),
        ),
        CorrectionResult::TransportUnavailable => Some("correction_transport_unavailable".into()),
        CorrectionResult::InputBudgetExceeded => Some("correction_input_budget_exceeded".into()),
        CorrectionResult::Expired => Some("correction_time_or_token_budget_exhausted".into()),
    };
    turn.result = Some(result);
    turn.receipt_hash = Some(receipt_hash.into());
    turn.usage = usage;
    turn.received_at = Some(receipt.received_at);
    turn.provider = receipt.provider;
    Ok(())
}

pub(crate) fn review_guard(
    db: &Database,
    run: &Run,
    round: &ReviewRound,
    actor: ActorId,
    request: &SubmitReview,
) -> CoreResult<Option<(StatePrecondition, Uuid)>> {
    let Some((state, revision)) = snapshot(db, run.id)? else {
        return Ok(None);
    };
    let Some(plan) = state
        .review_corrections
        .iter()
        .find(|p| p.round_id == round.id && p.reviewer == actor)
    else {
        return Ok(None);
    };
    let findings: Vec<RawFinding> = request
        .findings
        .iter()
        .map(|f| RawFinding {
            severity: f.severity,
            location: f.location.clone(),
            evidence: f.evidence.clone(),
            proposed_correction: f.proposed_correction.clone(),
        })
        .collect();
    let draft = RawReview {
        passed: request.passed,
        summary: request.summary.clone(),
        findings,
        unverified: request.unverified.clone(),
        resolved_findings: vec![],
    };
    let hash = draft_digest(&draft, &request.resolved_findings)?;
    if plan.review_hash.as_ref() != Some(&hash)
        || plan.blocked.is_some()
        || digest(round)? != plan.scope_hash
        || state.current().revision != plan.spec_revision
        || run.effective_deadline() <= Utc::now()
        || run.status != RunStatus::Active
    {
        return Err(invalid(
            "response correction is incomplete, stale or does not match the submitted review",
        ));
    }
    original_response(db, run, &state, plan.attempt_id, &mut Vec::new())?;
    Ok(Some((
        StatePrecondition {
            kind: EntityKind::Supervision,
            id: run.id.0.to_string(),
            expected_revision: revision,
        },
        plan.attempt_id,
    )))
}
