//! A human-approved replacement for the historical correction-dispatch scope bug.
use super::*;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct RecoveryPreview {
    pub id: Uuid,
    pub hash: String,
    pub evidence_version: String,
    pub failed_checkpoint: Checkpoint,
    pub replacement_id: Uuid,
    pub corrections: Vec<ActionIntent>,
    pub attempts_spent: u32,
    pub attempts_remaining: u32,
    pub original_assessment_deadline: DateTime<Utc>,
    pub replacement_window_start: DateTime<Utc>,
    pub replacement_window_deadline: DateTime<Utc>,
    pub run_started_at: DateTime<Utc>,
    pub run_deadline: DateTime<Utc>,
    pub limits: WorkflowLimits,
    pub answer: Option<PreviewAnswer>,
    pub applied_event: Option<EventId>,
}

/// The pinned controller ceiling used for both the historical and replacement clocks.
pub(super) fn assessment_ceiling(db: &Database, run: &Run) -> CoreResult<Option<u32>> {
    let Some((projection, _)) = db.load::<ControllerRecord>(EntityKind::ControllerRecord, &run.id.0.to_string()).map_err(storage)? else { return Ok(None) };
    let state = snapshot(db, run.id)?;
    // A specification revision carries its own supervision terms; the projection is
    // the fallback for runs pinned before the terms were amendable. The fallback keeps
    // its original validation so a malformed pinned value is reported, not guessed.
    let seconds = match state.as_ref().and_then(|(state, _)| state.current().content.supervision.as_ref()) {
        Some(terms) => match (terms.enabled, terms.max_checkpoint_seconds) {
            (true, Some(seconds)) => u64::from(seconds),
            (true, None) => 120,
            (false, _) => return Ok(None),
        },
        None => match projection.record.pointer("/spec/supervision/max_checkpoint_seconds") {
            Some(value) => value.as_u64().ok_or_else(|| invalid("invalid checkpoint ceiling"))?,
            None if projection.record.pointer("/spec/supervision/enabled") == Some(&json!(true)) => 120,
            None => return Ok(None),
        },
    };
    if !(1..=7200).contains(&seconds) { return Err(invalid("invalid checkpoint ceiling")); }
    Ok(Some(seconds as u32))
}

fn evidence(
    db: &Database,
    run: &Run,
    state: &SupervisionState,
    guards: &mut Vec<StatePrecondition>,
) -> CoreResult<String> {
    let retained = authority::retained(db, run, state, guards)?;
    authority::quiescent(&retained)?;
    let projection = db.load::<ControllerRecord>(EntityKind::ControllerRecord, &run.id.0.to_string())
        .map_err(storage)?.map(|(p, _)| p.record);
    digest(&(retained, projection, &state.checkpoints, &state.actions, &state.artifacts, &state.retrievals))
}

fn correction_packet(db: &Database, run: &Run, state: &SupervisionState, c: &Checkpoint) -> CoreResult<(Value, Vec<ActionIntent>, u32)> {
    if c.status != CheckpointStatus::Failed || c.reason != "before-implementation"
        || c.spec_revision != state.current().revision || c.supersedes.is_some()
        || c.attempts != 1 || c.started_at.is_none() || c.proposal.is_some()
        || !c.error.as_deref().is_some_and(|e| e.contains("finding outside checkpoint scope or grouped twice"))
        || c.packet["reviews"] != json!([]) || c.packet["dispatch_only"] == true
        || state.retrievals.iter().any(|r| r.checkpoint_id == c.id)
    {
        return Err(invalid("recovery only replaces the known failed correction-dispatch scope assessment with one remaining attempt"));
    }
    check_fresh(db, state, c)?;
    let task_id = c.task_id.ok_or_else(|| invalid("recovery requires a pinned task"))?;
    let candidate = c.candidate.as_ref().ok_or_else(|| invalid("recovery requires a pinned candidate"))?;
    require_task(db, run.id, task_id)?;
    validate_candidate(db, run, Some(task_id), candidate)?;
    let (record, _): (Value, i64) = db.load(EntityKind::Task, &task_id.0.to_string()).map_err(storage)?.ok_or(CoreError::NotFound)?;
    let task: Task = serde_json::from_value(record.get("task").unwrap_or(&record).clone()).map_err(serialization)?;
    if task.status != TaskStatus::RevisionRequired || task.attempts > run.limits.max_task_retries {
        return Err(invalid("recovery cannot reset coding attempts or change task state"));
    }
    let rounds: Page<ReviewRound> = db.list_entities(EntityKind::ReviewRound,
        &EntityScope { run_id: Some(run.id.0.to_string()), task_id: Some(task_id.0.to_string()), ..Default::default() },
        PageRequest { limit: 500, after: None }).map_err(storage)?;
    if rounds.items.len() >= 500 || rounds.items.iter().any(|r| r.round >= run.limits.max_review_rounds) {
        return Err(invalid("recovery cannot reset exhausted review rounds"));
    }
    if state.current().content.phase != Phase::Implementation || state.checkpoints.iter().any(|other| {
        other.id != c.id && other.spec_revision == c.spec_revision && (other.task_id.is_none() || other.task_id == c.task_id)
            && other.status != CheckpointStatus::Superseded
            && (other.status != CheckpointStatus::Applied || other.proposal.as_ref().is_some_and(|p| matches!(p.decision, Action::Stop {})))
    }) || state.previews.iter().any(|p| p.applied_revision.is_none() && p.answer.as_ref().is_none_or(|a| a.approve))
        || state.verification_alternatives.iter().any(|p| p.answer.is_none())
    {
        return Err(invalid("recovery cannot bypass another unresolved, human, specification or stopped gate"));
    }
    let groups = c.packet["unresolved_groups"].as_array().filter(|g| !g.is_empty())
        .ok_or_else(|| invalid("missing original correction groups"))?;
    let mut corrections = Vec::<ActionIntent>::new();
    let mut seen = std::collections::HashSet::new();
    for value in groups {
        let action_id = value["action_id"].as_str().ok_or_else(|| invalid("missing applied correction ID"))?;
        let action = state.actions.iter().find(|a| a.id == action_id)
            .ok_or_else(|| invalid("unknown applied correction"))?;
        let source = state.checkpoints.iter().find(|p| p.id == action.checkpoint_id)
            .ok_or_else(|| invalid("missing applied correction checkpoint"))?;
        let mut group_value = value.clone();
        group_value.as_object_mut().ok_or_else(|| invalid("invalid original group"))?.remove("action_id");
        let group: FindingGroup = serde_json::from_value(group_value).map_err(serialization)?;
        if action.task_id != c.task_id || action.spec_revision != c.spec_revision || action.candidate != c.candidate
            || action.decision.candidate != c.candidate || !matches!(action.decision.decision, Action::Correct { .. })
            || source.status != CheckpointStatus::Applied || source.reason != "reviews-complete"
            || source.task_id != c.task_id || source.spec_revision != c.spec_revision || source.candidate != c.candidate
            || source.proposal.as_ref() != Some(&action.decision) || action.applied_event.is_none()
            || !action.decision.finding_groups.contains(&group) || group.finding_ids.is_empty()
            || group.finding_ids.iter().any(|id| !seen.insert(*id))
            || state.resolutions.iter().any(|r| r.action_id == action.id && (r.finding_ids.is_empty() || group.finding_ids.iter().any(|id| r.finding_ids.contains(id))))
        {
            return Err(invalid("recovery correction lineage, candidate or original finding IDs changed"));
        }
        if !corrections.iter().any(|a| a.id == action.id) { corrections.push(action.clone()); }
    }
    let pending: Vec<_> = state.actions.iter().filter(|a| a.task_id == c.task_id && a.spec_revision == c.spec_revision
        && matches!(a.decision.decision, Action::Correct { .. })).flat_map(|a| a.decision.finding_groups.iter()
        .filter(move |g| !state.resolutions.iter().any(|r| r.action_id == a.id && (r.finding_ids.is_empty() || g.finding_ids.iter().all(|id| r.finding_ids.contains(id)))))
        .flat_map(|g| &g.finding_ids)).collect();
    if pending.iter().any(|id| !seen.contains(id)) { return Err(invalid("recovery may not omit pending original findings")); }
    let mut packet = c.packet.clone();
    packet["dispatch_only"] = json!(true);
    packet["unresolved_groups"] = json!([]);
    packet["applied_corrections"] = json!(corrections.iter().map(|a| json!({
        "action_id":a.id, "finding_ids":a.decision.finding_groups.iter().flat_map(|g| g.finding_ids.clone()).collect::<Vec<_>>()
    })).collect::<Vec<_>>());
    if serde_json::to_vec(&(state.current(), &packet)).map_err(serialization)?.len() > MAX_PACKET_BYTES {
        return Err(invalid("replacement packet exceeds 32 KiB; no evidence was truncated"));
    }
    let seconds = assessment_ceiling(db, run)?.ok_or_else(|| invalid("recovery requires the pinned controller checkpoint budget"))?;
    Ok((packet, corrections, seconds))
}

pub(super) fn apply(db: &Database, ctx: &SessionContext, run: &Run, state: &mut SupervisionState,
    command: &Command, guards: &mut Vec<StatePrecondition>, event: EventId) -> CoreResult<()> {
    match command {
        Command::PreviewRecovery { id, checkpoint_id, assessment_seconds } => {
            if state.recovery_previews.iter().any(|p| p.id == *id) { return Err(invalid("immutable recovery preview ID already exists")); }
            let c = state.checkpoints.iter().find(|c| c.id == *checkpoint_id).ok_or(CoreError::NotFound)?.clone();
            let evidence_version = evidence(db, run, state, guards)?;
            let (_, corrections, ceiling) = correction_packet(db, run, state, &c)?;
            if *assessment_seconds == 0 || *assessment_seconds > ceiling { return Err(invalid("replacement assessment cannot exceed the pinned checkpoint ceiling")); }
            let now = Utc::now();
            let run_deadline = run.effective_deadline();
            let mut preview = RecoveryPreview {
                id: *id, hash: String::new(), evidence_version,
                original_assessment_deadline: c.started_at.unwrap() + chrono::Duration::seconds(ceiling as i64),
                attempts_spent: c.attempts, attempts_remaining: 2 - c.attempts, failed_checkpoint: c,
                replacement_id: Uuid::new_v4(), corrections,
                replacement_window_start: now,
                replacement_window_deadline: (now + chrono::Duration::seconds(*assessment_seconds as i64)).min(run_deadline),
                run_started_at: run.started_at, run_deadline, limits: run.limits.clone(), answer: None, applied_event: None,
            };
            // Refuse a window that has already expired between evidence capture and persistence.
            if preview.replacement_window_deadline <= Utc::now() { return Err(invalid("run or replacement window expired; no preview was created")); }
            preview.hash = digest(&preview)?;
            state.recovery_previews.push(preview);
        }
        Command::ResolveRecovery { preview_id, preview_hash, approve, human_source } => {
            bounded(human_source, 2000, "human source")?;
            let p = current(state, *preview_id, preview_hash)?.clone();
            fresh(db, run, state, &p, guards)?;
            if p.answer.is_some() { return Err(invalid("recovery preview already answered; obtain a new exact preview")); }
            state.recovery_previews.last_mut().unwrap().answer = Some(PreviewAnswer {
                approve: *approve, human_source: human_source.clone(), actor: ctx.actor_id(), at: Utc::now(),
            });
        }
        Command::ApplyRecovery { preview_id, preview_hash } => {
            let p = current(state, *preview_id, preview_hash)?.clone();
            if !p.answer.as_ref().is_some_and(|a| a.approve) { return Err(invalid("recovery preview has no explicitly approving human outcome")); }
            fresh(db, run, state, &p, guards)?;
            let (packet, corrections, _) = correction_packet(db, run, state, &p.failed_checkpoint)?;
            if corrections != p.corrections { return Err(invalid("recovery packet changed; renewed approval required")); }
            let mut replacement = p.failed_checkpoint.clone();
            replacement.id = p.replacement_id;
            replacement.packet = packet;
            replacement.evidence_version = evidence_version(db, state, replacement.task_id, &replacement.candidate, None)?;
            replacement.event_sequence_cutoff = db.latest_run_sequence(run.id).map_err(storage)?;
            replacement.status = CheckpointStatus::Pending;
            replacement.error = None;
            replacement.started_at = Some(p.replacement_window_start);
            replacement.assessment_deadline_at = Some(p.replacement_window_deadline);
            replacement.supersedes = Some(p.failed_checkpoint.id);
            replacement.request_revision += 1;
            // All old immutable fields and receipts remain; only its dispatch-blocking status changes.
            checkpoint_mut(state, p.failed_checkpoint.id)?.status = CheckpointStatus::Superseded;
            state.checkpoints.push(replacement);
            state.recovery_previews.last_mut().unwrap().applied_event = Some(event);
        }
        _ => unreachable!(),
    }
    Ok(())
}
fn current<'a>(state: &'a SupervisionState, id: Uuid, hash: &str) -> CoreResult<&'a RecoveryPreview> {
    state.recovery_previews.last().filter(|p| p.id == id && p.hash == hash && p.applied_event.is_none())
        .ok_or_else(|| invalid("stale or superseded exact recovery preview"))
}
fn fresh(db: &Database, run: &Run, state: &SupervisionState, p: &RecoveryPreview, guards: &mut Vec<StatePrecondition>) -> CoreResult<()> {
    if Utc::now() >= p.replacement_window_deadline { return Err(invalid("replacement window expired; show a new exact preview for approval")); }
    if evidence(db, run, state, guards)? != p.evidence_version { return Err(invalid("recovery evidence changed; renewed approval required")); }
    Ok(())
}
