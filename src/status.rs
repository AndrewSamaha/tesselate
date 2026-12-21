//! Read-only live status for OMP-coordinated runs.
//!
//! The OMP bridge writes per-run heartbeats under `omp-runs/<run_id>/heartbeat/`.
//! This module renders those heartbeats, falling back to recorded worker state and
//! OMP session activity when a run predates heartbeat support.

use crate::core::RunStatus;
use chrono::{DateTime, Local, Utc};
use rusqlite::{Connection, OpenFlags};
use serde::Deserialize;
use std::{
    collections::BTreeMap,
    fs,
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    thread,
    time::{Duration, SystemTime},
};

const SPINNER: [&str; 10] = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const FRESH_SECONDS: i64 = 15;
const ACTIVE_MS: u64 = 45_000;
const TAIL_BYTES: u64 = 128 * 1024;

#[derive(Debug, Deserialize)]
struct CoordinatorRun {
    id: String,
    status: RunStatus,
}

#[derive(Debug, Default, Deserialize)]
struct RunRecord {
    #[serde(default)]
    run_id: String,
    #[serde(default)]
    repository: String,
    #[serde(default)]
    phase: String,
    #[serde(default)]
    round: u32,
    #[serde(default)]
    spec: SpecRecord,
    #[serde(default)]
    workers: BTreeMap<String, WorkerRecord>,
    #[serde(default)]
    error: Option<String>,
    #[serde(default)]
    recovery_failure: Option<String>,
    #[serde(default)]
    comparison: Option<ComparisonRecord>,
    #[serde(default)]
    supervisor_waiting: Option<serde_json::Value>,
    #[serde(default)]
    graph: Option<serde_json::Value>,
    #[serde(default)]
    pending_input: Option<serde_json::Value>,
}

#[derive(Debug, Deserialize)]
struct ComparisonRecord {
    waiting: Option<String>,
    winner: Option<CandidateWinner>,
    lanes: Vec<CandidateRecord>,
}

#[derive(Debug, Deserialize)]
struct CandidateWinner {
    task_id: String,
}

#[derive(Debug, Deserialize)]
struct CandidateRecord {
    task_id: String,
    slot: String,
}

#[derive(Debug, Default, Deserialize)]
struct SpecRecord {
    #[serde(default)]
    goal: String,
}

#[derive(Debug, Default, Deserialize)]
struct WorkerRecord {
    #[serde(default)]
    role: String,
    #[serde(default)]
    started_at: Option<String>,
    #[serde(default)]
    log: Option<String>,
    #[serde(default)]
    pid: Option<u32>,
    #[serde(default)]
    finished: bool,
    #[serde(default)]
    session_dir: Option<String>,
    #[serde(default)]
    assignment: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
struct Heartbeat {
    #[serde(default)]
    assignment: String,
    #[serde(default)]
    started_at: Option<String>,
    #[serde(default)]
    status: String,
    #[serde(default)]
    state: String,
    #[serde(default)]
    updated_at: Option<String>,
    #[serde(default)]
    working: bool,
    #[serde(default)]
    error: Option<String>,
}

#[derive(Debug, Clone)]
struct AgentView {
    role: String,
    assignment: String,
    status: String,
    working: bool,
    elapsed: Option<Duration>,
    order: (u8, u32, u32),
}

/// Elapsed time for a finished agent comes from its log's last write, because the
/// final heartbeat rewrites updated_at for every worker. A running agent uses now.
fn worker_elapsed(worker: &WorkerRecord, working: bool) -> Option<Duration> {
    let started = worker.started_at.as_deref().and_then(rfc3339)?;
    let ended: SystemTime = if working {
        SystemTime::now()
    } else {
        worker.log.as_deref()
            .and_then(|path| fs::metadata(path).and_then(|meta| meta.modified()).ok())
            .unwrap_or(started)
    };
    Some(ended.duration_since(started).unwrap_or_default())
}

/// Whole-run duration for the supervisor line: earliest recorded start to the
/// latest worker log write (or now while the run is active).
fn run_elapsed(record: &RunRecord, live: bool) -> Option<Duration> {
    let started = record.workers.values()
        .filter_map(|worker| worker.started_at.as_deref())
        .filter_map(rfc3339)
        .min()?;
    let ended: SystemTime = if live {
        SystemTime::now()
    } else {
        record.workers.values()
            .filter_map(|worker| worker.log.as_deref())
            .filter_map(|path| fs::metadata(path).and_then(|meta| meta.modified()).ok())
            .max()
            .unwrap_or(started)
    };
    Some(ended.duration_since(started).unwrap_or_default())
}

fn heartbeat_elapsed(heartbeat: &Heartbeat, working: bool) -> Option<Duration> {
    let started = heartbeat.started_at.as_deref().and_then(rfc3339)?;
    let ended: SystemTime = if working {
        SystemTime::now()
    } else {
        rfc3339(heartbeat.updated_at.as_deref()?)?
    };
    Some(ended.duration_since(started).unwrap_or_default())
}

fn rfc3339(value: &str) -> Option<SystemTime> {
    DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|parsed| parsed.with_timezone(&Utc).into())
}

fn format_duration(span: Duration) -> String {
    let seconds = span.as_secs();
    if seconds < 60 {
        format!("{seconds}s")
    } else if seconds < 3_600 {
        format!("{}m{:02}s", seconds / 60, seconds % 60)
    } else {
        format!("{}h{:02}m", seconds / 3_600, seconds % 3_600 / 60)
    }
}

#[derive(Debug, Clone)]
struct RunView {
    short: String,
    repository: String,
    phase: String,
    round: u32,
    supervisor: AgentView,
    agents: Vec<AgentView>,
    supervisor_stale: bool,
    error: Option<String>,
    next: Option<String>,
    updated: SystemTime,
    recent: bool,
}

#[derive(Debug)]
struct Activity {
    age_ms: u64,
    tool: Option<String>,
}

/// Run a one-shot snapshot or continuously refresh until interrupted.
///
/// `watch` is the number of most recently updated runs to show. It is `None`
/// for a one-shot snapshot.
pub fn run(state_dir: &Path, watch: Option<u32>, interval_ms: u64, all: bool) -> io::Result<()> {
    let interval = Duration::from_millis(interval_ms.clamp(80, 5_000));
    let stdout = io::stdout();
    let mut frame = 0usize;
    loop {
        let runs = match watch {
            Some(limit) => snapshot(state_dir, all, Some(limit)),
            None => snapshot(state_dir, all, None),
        };
        let body = render(&runs, frame, terminal_width());
        let mut out = stdout.lock();
        if watch.is_some() {
            write!(out, "\x1b[H\x1b[J{body}")?;
            write!(
                out,
                "\nCtrl+C to exit · refresh {}ms · heartbeat {}s / activity {}s\n",
                interval_ms,
                FRESH_SECONDS,
                ACTIVE_MS / 1000
            )?;
        } else {
            write!(out, "{body}")?;
        }
        out.flush()?;
        if watch.is_none() {
            return Ok(());
        }
        frame = frame.wrapping_add(1);
        thread::sleep(interval);
    }
}

/// Collect the runs to display.
///
/// With no `limit`, active runs are shown and the most recent run is the
/// fallback when nothing is active. A `limit` (watch mode) keeps that many of
/// the most recently updated runs and leaves the selection to `all`.
fn snapshot(state_dir: &Path, all: bool, limit: Option<u32>) -> Vec<RunView> {
    let root = state_dir.join("omp-runs");
    let Ok(entries) = fs::read_dir(&root) else {
        return Vec::new();
    };
    let statuses = coordinator_statuses(state_dir);
    let mut projections=controller_records(state_dir);
    let mut runs = Vec::new();
    for entry in entries.flatten() {
        let dir = entry.path();
        let record_path = dir.join("record.json");
        let file_record=fs::read(&record_path).ok().and_then(|b|serde_json::from_slice::<RunRecord>(&b).ok());
        let Some(record)=dir.file_name().and_then(|n|n.to_str()).and_then(|id|projections.remove(id)).or(file_record) else {continue;};
        if record.run_id.is_empty() {
            continue;
        }
        let active = is_active(&record, statuses.get(&record.run_id));
        runs.push((build_run(&dir, record), active));
    }
    for (id,record) in projections {
        let active=is_active(&record,statuses.get(&id));
        runs.push((build_run(&state_dir.join("omp-runs").join(id),record),active));
    }
    runs.sort_by_key(|(run, _)| std::cmp::Reverse(run.updated));
    if let Some(limit) = limit {
        return runs
            .into_iter()
            .take(limit.max(1) as usize)
            .map(|(run, _)| run)
            .collect();
    }
    if all {
        return runs.into_iter().map(|(run, _)| run).collect();
    }
    let live: Vec<RunView> = runs
        .iter()
        .filter(|(_, active)| *active)
        .map(|(run, _)| run.clone())
        .collect();
    if !live.is_empty() {
        return live;
    }
    runs
        .into_iter()
        .take(1)
        .map(|(mut run, _)| {
            run.recent = true;
            run
        })
        .collect()
}

fn is_active(record: &RunRecord, status: Option<&RunStatus>) -> bool {
    // Fall back to the old behavior when the coordinator database is unavailable
    // (for example, a handoff copied without its state database).
    if let Some(status) = status {
        if *status != RunStatus::Active {
            return false;
        }
    }
    !record
        .comparison
        .as_ref()
        .is_some_and(|comparison| comparison.waiting.is_some())
}

fn controller_records(state_dir:&Path)->BTreeMap<String,RunRecord> {
    let Ok(connection)=Connection::open_with_flags(state_dir.join("coordinator.sqlite3"),OpenFlags::SQLITE_OPEN_READ_ONLY) else {return BTreeMap::new();};
    let Ok(mut statement)=connection.prepare("SELECT payload_json FROM controller_records LIMIT 500") else {return BTreeMap::new();};
    let Ok(rows)=statement.query_map([],|row|row.get::<_,String>(0)) else {return BTreeMap::new();};
    rows.flatten().filter_map(|s|serde_json::from_str::<serde_json::Value>(&s).ok()).filter_map(|v|serde_json::from_value::<RunRecord>(v["record"].clone()).ok()).map(|r|(r.run_id.clone(),r)).collect()
}

fn coordinator_statuses(state_dir: &Path) -> BTreeMap<String, RunStatus> {
    let path = state_dir.join("coordinator.sqlite3");
    let Ok(connection) = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY) else {
        return BTreeMap::new();
    };
    let Ok(mut statement) = connection.prepare("SELECT payload_json FROM runs") else {
        return BTreeMap::new();
    };
    let Ok(rows) = statement.query_map([], |row| row.get::<_, String>(0)) else {
        return BTreeMap::new();
    };
    rows.flatten()
        .filter_map(|payload| serde_json::from_str::<CoordinatorRun>(&payload).ok())
        .map(|run| (run.id, run.status))
        .collect()
}

fn build_run(dir: &Path, mut record: RunRecord) -> RunView {
    if let Some(state_dir) = dir.parent().and_then(Path::parent) {
        if let Ok(connection) = Connection::open_with_flags(state_dir.join("coordinator.sqlite3"), OpenFlags::SQLITE_OPEN_READ_ONLY) {
            if let Ok(payload) = connection.query_row("SELECT payload_json FROM supervision WHERE id=?1", [&record.run_id], |row| row.get::<_,String>(0)) {
                if let Ok(value) = serde_json::from_str::<serde_json::Value>(&payload) {
                    record.supervisor_waiting = value["checkpoints"].as_array().and_then(|cs| cs.iter().find(|c| c["status"] == "needs-human")).cloned()
                        .or_else(|| value["previews"].as_array().and_then(|ps|ps.last()).filter(|p|p["answer"].is_null() && p["applied_revision"].is_null()).cloned());
                }
            }
        }
    }
    let heartbeat_dir = dir.join("heartbeat");
    let supervisor_heartbeat = read_heartbeat(&heartbeat_dir.join("supervisor.json"));
    let supervisor_fresh = supervisor_heartbeat
        .as_ref()
        .is_some_and(|heartbeat| is_fresh(heartbeat.updated_at.as_deref()));
    let goal = nonempty(&record.spec.goal).unwrap_or_else(|| "(no goal)".into());
    let supervisor_assignment = shorten(&goal, 80);
    let mut heartbeat_error = None;
    let done = record.phase == "done";
    let (supervisor, supervisor_stale) = match supervisor_heartbeat.as_ref().filter(|_| supervisor_fresh) {
        Some(heartbeat) => {
            heartbeat_error = heartbeat.error.clone();
            (
                AgentView {
                    role: "supervisor".into(),
                    assignment: nonempty(&heartbeat.assignment).unwrap_or(supervisor_assignment.clone()),
                    status: heartbeat_status(heartbeat, &record),
                    working: heartbeat.working,
                    // The final heartbeat rewrites every updated_at, so a completed run's
                    // supervisor duration is unknown. Elapsed time is only meaningful live.
                    elapsed: if done {
                        run_elapsed(&record, false)
                    } else if heartbeat.working {
                        heartbeat_elapsed(heartbeat, true)
                    } else {
                        None
                    },
                    order: (0, 0, 0),
                },
                false,
            )
        }
        None => {
            let comparison = record.comparison.as_ref();
            let selected = comparison.and_then(|state| {
                let winner = state.winner.as_ref()?;
                state.lanes.iter().find(|lane| lane.task_id == winner.task_id)
            });
            let expected = record.pending_input.as_ref()
                .and_then(|input| input.get("question").and_then(|q| q.as_str()))
                .map(|question| format!("awaiting human input: {}", shorten(question, 100)))
                .or_else(|| record.supervisor_waiting.as_ref().map(|_| "awaiting human decision".into()))
                .or_else(|| record.graph.as_ref().and_then(|g| g.get("waiting")).filter(|v| !v.is_null()).map(|_| "awaiting graph decision or next batch".into()));
            let waiting = expected.or_else(|| comparison.and_then(|state| state.waiting.clone()));
            let paused = waiting.as_deref().is_some_and(|status| status != "awaiting winner approval");
            (
                AgentView {
                    role: "supervisor".into(),
                    assignment: supervisor_assignment,
                    status: if let Some(candidate) = selected.filter(|_| done) {
                        format!("complete · selected {}", candidate.slot)
                    } else if done {
                        "complete".into()
                    } else if let Some(waiting) = waiting {
                        waiting
                    } else if record.error.is_some() {
                        "paused · run stopped; resume to retry".into()
                    } else {
                        "idle · no live process; resume continues, no decision pending".into()
                    },
                    working: false,
                    elapsed: run_elapsed(&record, !done),
                    order: (0, 0, 0),
                },
                !done && !paused,
            )
        }
    };
    let mut agents: Vec<AgentView> = record
        .workers
        .iter()
        .map(|(label, worker)| {
            let heartbeat = read_heartbeat(&heartbeat_dir.join(format!("{label}.json")));
            let fresh = heartbeat
                .as_ref()
                .is_some_and(|heartbeat| is_fresh(heartbeat.updated_at.as_deref()));
            let heartbeat = heartbeat.as_ref().filter(|_| fresh);
            let assignment = heartbeat
                .and_then(|heartbeat| nonempty(&heartbeat.assignment))
                .or_else(|| nonempty(worker.assignment.as_deref().unwrap_or("")))
                .unwrap_or_else(|| fallback_assignment(label));
            let (status, working) = match heartbeat {
                Some(heartbeat) => (
                    if heartbeat.status.is_empty() {
                        heartbeat.state.clone()
                    } else {
                        heartbeat.status.clone()
                    },
                    heartbeat.working,
                ),
                None if worker.finished => ("finished".into(), false),
                None => worker_fallback_status(worker).unwrap_or_else(|| ("process ended".into(), false)),
            };
            AgentView {
                role: display_role(label, &worker.role),
                assignment,
                status,
                working,
                elapsed: worker_elapsed(worker, working),
                order: label_order(label),
            }
        })
        .collect();
    agents.sort_by_key(|agent| agent.order);
    let updated = newest_time([
        dir.join("record.json").metadata().and_then(|m| m.modified()).ok(),
        dir.join("heartbeat")
            .metadata()
            .and_then(|m| m.modified())
            .ok(),
    ]);
    let next = next_action(&record);
    RunView {
        short: record.run_id.chars().take(8).collect(),
        repository: record.repository,
        phase: record.phase,
        round: record.round,
        supervisor,
        agents,
        supervisor_stale,
        error: heartbeat_error.or(record.error),
        next,
        updated,
        recent: false,
    }
}

/// The human view names the condition, who can act, and the supported operation.
/// It deliberately does not promise automatic recovery: every stopped state below
/// needs a checked command or a person's correction.
fn next_action(record: &RunRecord) -> Option<String> {
    let error = record.error.as_deref()?.to_ascii_lowercase();
    let (condition, who, remedy) = if error.contains("reviewer hard execution budget exhausted")
        || error.contains("assessment is incomplete, not a pass")
        || error.contains("attempt budget exhausted")
        || error.contains("timed out")
    {
        ("a review attempt reached its hard time budget", "driver or person",
         "inspect the attempt log; an attached Driver may raise review_seconds with feature extend and re-authorize with feature repair retry_timed_out; no automatic retry")
    } else if error.contains("checkpoint packet exceeds") || error.contains("packet ceiling") {
        ("the checkpoint evidence exceeds its packet ceiling", "driver or person",
         "no automatic recovery: the packet was refused rather than truncated; reduce or restructure the evidence, then resume")
    } else if error.contains("reconciliation-blocked") || error.contains("active or ambiguous worker attempt")
        || error.contains("reserved attempt")
    {
        ("an active or ambiguous attempt blocks recovery", "driver",
         "use feature reconcile for an exact terminal receipt, or report the ambiguity; no automatic recovery")
    } else if error.contains("unauthenticated") {
        ("the coordinator rejected a stored credential", "operator",
         "run tesselate install freehand for an expired Supervisor; a revoked or missing credential needs a private backup or another active Supervisor; then feature attach if detached; provider login is unrelated and no automatic recovery exists")
    } else if error.contains("no driver attached") || error.contains("not authorized") {
        ("the Driver is not attached or lacks authority", "driver",
         "run feature attach with the configured Driver, then retry; no automatic attachment")
    } else if error.contains("duration limit") {
        ("the run duration limit was reached", "driver or person",
         "an attached Driver may extend the run clock with run-wide human authorization, then resume separately")
    } else if error.contains("invalid request") || error.contains("invalid or oversized")
        || error.contains("utf-8 bytes")
    {
        ("the recorded specification or request was rejected", "person",
         "correct the named field and use feature amend or adopt; a plain resume replays the same request")
    } else {
        ("the run stopped on the recorded error", "person or driver",
         "inspect the named failure and log, correct it outside the run, then resume; automatic recovery: none")
    };
    let previous = record.recovery_failure.as_deref()
        .map(|cause| format!("; the previous recovery attempt failed: {}", shorten(cause, 160)))
        .unwrap_or_default();
    Some(format!("{condition} · {who} can act: {remedy}{previous}"))
}

fn heartbeat_status(heartbeat: &Heartbeat, record: &RunRecord) -> String {
    if !heartbeat.status.is_empty() {
        return heartbeat.status.clone();
    }
    match heartbeat.state.as_str() {
        "finished" => "complete".into(),
        "failed" => "failed".into(),
        "stopped" => "stopped".into(),
        _ => format!("{} · round {}", record.phase, record.round),
    }
}

fn worker_fallback_status(worker: &WorkerRecord) -> Option<(String, bool)> {
    if !pid_alive(worker.pid) {
        return None;
    }
    match worker_activity(worker.session_dir.as_deref()) {
        Some(activity) => Some(activity_status(&activity)),
        None => Some(("starting".into(), true)),
    }
}

fn worker_activity(session_dir: Option<&str>) -> Option<Activity> {
    let directory = Path::new(session_dir?);
    let entries = fs::read_dir(directory).ok()?;
    let mut newest: Option<(PathBuf, SystemTime, u64)> = None;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() || path.extension().and_then(|ext| ext.to_str()) != Some("jsonl") {
            continue;
        }
        let metadata = entry.metadata().ok()?;
        let modified = metadata.modified().ok()?;
        if newest
            .as_ref()
            .is_none_or(|(_, current, _)| modified > *current)
        {
            newest = Some((path, modified, metadata.len()));
        }
    }
    let (path, modified, size) = newest?;
    let age_ms = SystemTime::now()
        .duration_since(modified)
        .unwrap_or_default()
        .as_millis() as u64;
    Some(Activity {
        age_ms,
        tool: last_tool(&path, size),
    })
}

fn last_tool(path: &Path, size: u64) -> Option<String> {
    let mut file = fs::File::open(path).ok()?;
    let start = size.saturating_sub(TAIL_BYTES);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut buffer = Vec::with_capacity(size.saturating_sub(start) as usize);
    file.read_to_end(&mut buffer).ok()?;
    let text = String::from_utf8_lossy(&buffer);
    let marker = "\"toolName\":\"";
    let index = text.rfind(marker)?;
    let rest = &text[index + marker.len()..];
    let end = rest.find('"')?;
    let tool = &rest[..end];
    (!tool.is_empty() && tool.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '_'))
        .then(|| tool.to_owned())
}

fn activity_status(activity: &Activity) -> (String, bool) {
    let phrase = activity
        .tool
        .as_deref()
        .map(tool_phrase)
        .unwrap_or("thinking");
    if activity.age_ms <= ACTIVE_MS {
        (format!("{phrase} · {}", ago(activity.age_ms)), true)
    } else {
        (format!("quiet · {}", ago(activity.age_ms)), false)
    }
}

fn tool_phrase(tool: &str) -> &'static str {
    match tool {
        "edit" | "ast_edit" => "editing files",
        "write" => "writing files",
        "bash" => "running commands",
        "read" => "reading code",
        "grep" => "searching code",
        "glob" => "searching files",
        "task" => "delegating work",
        "ask" => "awaiting input",
        "web_search" => "researching",
        _ => "working",
    }
}

fn ago(ms: u64) -> String {
    let seconds = ms / 1000;
    if seconds < 5 {
        "just now".into()
    } else if seconds < 60 {
        format!("{seconds}s ago")
    } else if seconds < 3_600 {
        format!("{}m ago", seconds / 60)
    } else {
        format!("{}h ago", seconds / 3_600)
    }
}

fn pid_alive(pid: Option<u32>) -> bool {
    let Some(pid) = pid else {
        return false;
    };
    #[cfg(unix)]
    {
        pid > 0 && unsafe { libc::kill(pid as i32, 0) } == 0
    }
    #[cfg(not(unix))]
    {
        let _ = pid;
        false
    }
}

fn display_role(label: &str, role: &str) -> String {
    let label = label.strip_prefix("candidate-a-")
        .or_else(|| label.strip_prefix("candidate-b-"))
        .unwrap_or(label);
    if let Some(rest) = label.strip_prefix("reviewer-") {
        if let Some((index, _)) = rest.split_once("-round-") {
            if let Ok(index) = index.parse::<u32>() {
                return format!("reviewer {}", index + 1);
            }
        }
    }
    if label.starts_with("coder-") {
        return "coder".into();
    }
    if label == "comparison-reviewer" {
        return "comparison".into();
    }
    nonempty(role).unwrap_or_else(|| label.into())
}

fn fallback_assignment(label: &str) -> String {
    if let Some(round) = label.strip_prefix("coder-round-") {
        return format!("implementation · round {round}");
    }
    if let Some(rest) = label.strip_prefix("reviewer-") {
        if let Some((index, round)) = rest.split_once("-round-") {
            let index = index.parse::<u32>().map(|value| value + 1).unwrap_or(1);
            return format!("review · round {round} · reviewer {index}/2");
        }
    }
    label.into()
}

fn label_order(label: &str) -> (u8, u32, u32) {
    let (lane, label) = if let Some(label) = label.strip_prefix("candidate-a-") {
        (0, label)
    } else if let Some(label) = label.strip_prefix("candidate-b-") {
        (2, label)
    } else {
        (0, label)
    };
    if let Some(round) = label.strip_prefix("coder-round-") {
        return (lane, round.parse().unwrap_or(0), 0);
    }
    if let Some(rest) = label.strip_prefix("reviewer-") {
        if let Some((index, round)) = rest.split_once("-round-") {
            return (lane + 1, round.parse().unwrap_or(0), index.parse().unwrap_or(0));
        }
    }
    (4, 0, 0)
}

fn read_heartbeat(path: &Path) -> Option<Heartbeat> {
    let bytes = fs::read(path).ok()?;
    serde_json::from_slice(&bytes).ok()
}

fn is_fresh(updated_at: Option<&str>) -> bool {
    let Some(updated_at) = updated_at else {
        return false;
    };
    let Ok(parsed) = DateTime::parse_from_rfc3339(updated_at) else {
        return false;
    };
    let age = Utc::now().signed_duration_since(parsed.with_timezone(&Utc));
    age.num_seconds() <= FRESH_SECONDS
}

fn render(runs: &[RunView], frame: usize, width: usize) -> String {
    let width = width.max(40);
    let mut output = String::new();
    output.push_str(&format!(
        "Tesselate status · {} run{} · {}\n",
        runs.len(),
        if runs.len() == 1 { "" } else { "s" },
        Local::now().format("%H:%M:%S")
    ));
    if runs.is_empty() {
        output.push_str("No OMP runs under the configured state directory.\n");
        return output;
    }
    if runs.iter().any(|run| run.recent) {
        output.push_str("No active runs; showing the most recent run.\n");
    }
    let spinner = SPINNER[frame % SPINNER.len()];
    for run in runs {
        output.push('\n');
        let mut header = format!("Run {} · {}", run.short, basename(&run.repository));
        if !run.phase.is_empty() {
            header.push_str(&format!(" · {}", run.phase));
            if run.round > 0 {
                header.push_str(&format!(" round {}", run.round));
            }
        }
        if run.supervisor_stale {
            header.push_str(" · supervisor stale");
        }
        output.push_str(&truncate(&header, width));
        output.push('\n');
        let role_width = std::iter::once(run.supervisor.role.as_str())
            .chain(run.agents.iter().map(|agent| agent.role.as_str()))
            .map(|role| role.chars().count())
            .max()
            .unwrap_or(8)
            .clamp(8, 14);
        let elapsed_width = std::iter::once(run.supervisor.elapsed)
            .chain(run.agents.iter().map(|agent| agent.elapsed))
            .flatten()
            .map(|_| 8)
            .max()
            .unwrap_or(0);
        let elapsed_column = if elapsed_width > 0 { elapsed_width + 1 } else { 0 };
        let assignment_width = ((width.saturating_sub(role_width + elapsed_column + 4)) * 55 / 100)
            .clamp(18, 58);
        let status_width = width
            .saturating_sub(role_width + assignment_width + elapsed_column + 4)
            .max(8);
        output.push_str(&agent_line(
            &run.supervisor,
            spinner,
            role_width,
            assignment_width,
            elapsed_width,
            status_width,
        ));
        output.push('\n');
        for agent in &run.agents {
            output.push_str(&agent_line(
                agent,
                spinner,
                role_width,
                assignment_width,
                elapsed_width,
                status_width,
            ));
            output.push('\n');
        }
        if let Some(error) = &run.error {
            let mut line = format!("  error · {}", shorten(error, 200));
            line = truncate(&line, width);
            output.push_str(&line);
            output.push('\n');
        }
        if let Some(next) = &run.next {
            let mut line = format!("  next · {}", shorten(next, 220));
            line = truncate(&line, width);
            output.push_str(&line);
            output.push('\n');
        }
    }
    output
}

fn agent_line(
    agent: &AgentView,
    spinner: &str,
    role_width: usize,
    assignment_width: usize,
    elapsed_width: usize,
    status_width: usize,
) -> String {
    let cursor = if agent.working { spinner } else { "·" };
    let role = pad(&truncate(&agent.role, role_width), role_width);
    let assignment = pad(&truncate(&agent.assignment, assignment_width), assignment_width);
    let status = truncate(&agent.status, status_width.max(1));
    if elapsed_width == 0 {
        return format!("{cursor} {role} {assignment} {status}");
    }
    let elapsed = agent
        .elapsed
        .map(format_duration)
        .unwrap_or_else(|| "-".into());
    format!("{cursor} {role} {assignment} {} {status}", pad_left(&elapsed, elapsed_width, ' '))
}

fn pad_left(text: &str, width: usize, fill: char) -> String {
    let length = text.chars().count();
    if length >= width {
        return text.to_owned();
    }
    format!("{}{text}", fill.to_string().repeat(width - length))
}

fn pad(text: &str, width: usize) -> String {
    let length = text.chars().count();
    if length >= width {
        text.to_owned()
    } else {
        format!("{text}{}", " ".repeat(width - length))
    }
}

fn truncate(text: &str, width: usize) -> String {
    if text.chars().count() <= width {
        return text.to_owned();
    }
    if width <= 1 {
        return "…".into();
    }
    let mut shortened: String = text.chars().take(width - 1).collect();
    shortened.push('…');
    shortened
}

fn shorten(text: &str, width: usize) -> String {
    let one_line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    truncate(&one_line, width)
}

fn basename(path: &str) -> String {
    Path::new(path)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(path)
        .to_owned()
}

fn nonempty(value: &str) -> Option<String> {
    (!value.trim().is_empty()).then(|| value.trim().to_owned())
}

fn newest_time(times: [Option<SystemTime>; 2]) -> SystemTime {
    times
        .into_iter()
        .flatten()
        .max()
        .unwrap_or(SystemTime::UNIX_EPOCH)
}

fn terminal_width() -> usize {
    #[cfg(unix)]
    {
        let mut size: libc::winsize = unsafe { std::mem::zeroed() };
        let result = unsafe { libc::ioctl(libc::STDOUT_FILENO, libc::TIOCGWINSZ, &mut size) };
        if result == 0 && size.ws_col > 0 {
            return size.ws_col as usize;
        }
    }
    100
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("tesselate-status-{}", Uuid::new_v4()));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn when(seconds_ago: i64) -> String {
        (Utc::now() - chrono::Duration::seconds(seconds_ago)).to_rfc3339()
    }

    fn write_record(dir: &Path, workers: &str) {
        let record = format!(
            r#"{{"version":1,"run_id":"12345678-90ab-4cde-8f01-234567890abc","repository":"/tmp/demo","branch":"tesselate/demo","phase":"coding","round":2,"spec":{{"goal":"Make idle units return after combat"}},"workers":{{{workers}}},"error":null}}"#
        );
        fs::write(dir.join("record.json"), record).unwrap();
    }

    fn heartbeat(role: &str, assignment: &str, status: &str, state: &str, working: bool, updated: &str) -> String {
        format!(
            r#"{{"version":1,"run_id":"12345678-90ab-4cde-8f01-234567890abc","agent":"x","role":"{role}","assignment":"{assignment}","status":"{status}","state":"{state}","pid":1,"started_at":"{updated}","updated_at":"{updated}","working":{working}}}"#
        )
    }

    #[test]
    fn a_stale_heartbeat_with_a_pending_prompt_is_approval_not_a_missing_driver() {
        let temp = TempDir::new();
        let run = temp.0.join("omp-runs/12345678-90ab-4cde-8f01-234567890abc");
        fs::create_dir_all(run.join("heartbeat")).unwrap();
        write_record(&run, "");
        let record = format!(
            r#"{{"version":1,"run_id":"12345678-90ab-4cde-8f01-234567890abc","repository":"/tmp/demo","branch":"tesselate/demo","phase":"coding","round":5,"spec":{{"goal":"Make idle units return after combat"}},"workers":{{}},"error":null,"pending_input":{{"kind":"select","question":"Task stopped: review budget exhausted with unresolved findings. How should Tesselate repair it?","choices":["Try one more round","Leave for manual repair"]}}}}"#
        );
        fs::write(run.join("record.json"), record).unwrap();
        let runs = snapshot(&temp.0, true, None);
        assert_eq!(runs.len(), 1);
        assert!(runs[0].supervisor.status.starts_with("awaiting human input:"), "{}", runs[0].supervisor.status);
        assert!(!runs[0].supervisor_stale, "a recorded human prompt is a paused state, not a missing driver");
    }

    #[test]
    fn fresh_heartbeats_and_spinner_render() {
        let temp = TempDir::new();
        let run = temp.0.join("omp-runs/12345678-90ab-4cde-8f01-234567890abc");
        fs::create_dir_all(run.join("heartbeat")).unwrap();
        write_record(
            &run,
            r#""coder-round-2":{"role":"coder","pid":999999,"finished":false,"assignment":"revise return behavior · round 2"},"reviewer-1-round-2":{"role":"reviewer","pid":999999,"finished":true}"#,
        );
        let now = Utc::now().to_rfc3339();
        fs::write(
            run.join("heartbeat/supervisor.json"),
            heartbeat("supervisor", "Make idle units return after combat", "coding · round 2", "working", true, &now),
        )
        .unwrap();
        fs::write(
            run.join("heartbeat/coder-round-2.json"),
            heartbeat("coder", "revise return behavior · round 2", "editing files · 2s ago", "working", true, &now),
        )
        .unwrap();
        let runs = snapshot(&temp.0, true, None);
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].phase, "coding");
        assert!(runs[0].supervisor.working);
        assert_eq!(runs[0].agents.len(), 2);
        assert!(runs[0].agents[0].working);
        assert_eq!(runs[0].agents[0].role, "coder");
        assert_eq!(runs[0].agents[1].role, "reviewer 2");
        assert_eq!(runs[0].agents[1].status, "finished");
        let rendered = render(&runs, 0, 120);
        assert!(rendered.contains("Run 12345678 · demo · coding round 2"));
        assert!(rendered.contains("⠋ supervisor"));
        assert!(rendered.contains("⠋ coder"));
        assert!(rendered.contains("editing files · 2s ago"));
        for line in rendered.lines() {
            assert!(line.chars().count() <= 120);
        }
    }

    #[test]
    fn finished_agents_show_duration_from_log_mtime() {
        let temp = TempDir::new();
        let run = temp.0.join("omp-runs/12345678-90ab-4cde-8f01-234567890abc");
        fs::create_dir_all(run.join("heartbeat")).unwrap();
        let log = run.join("reviewer-0-round-1.log");
        fs::write(&log, "").unwrap();
        let started = when(95);
        write_record(
            &run,
            &format!(r#""reviewer-0-round-1":{{"role":"reviewer","finished":true,"started_at":"{started}","log":"{}"}}"#, log.display()),
        );
        let runs = snapshot(&temp.0, true, None);
        assert_eq!(runs.len(), 1);
        let duration = runs[0].agents[0].elapsed.expect("finished worker has a duration");
        // The log was written after start; allow for scheduling and second truncation.
        assert!((90..=100).contains(&(duration.as_secs() as i64)), "unexpected duration: {duration:?}");
        assert!(runs[0].supervisor.elapsed.is_some(), "supervisor shows whole-run duration");
        let rendered = render(&runs, 0, 120);
        assert!(rendered.contains("1m3"), "rendered: {rendered}");
    }

    #[test]
    fn finished_run_uses_earliest_worker_start_for_supervisor() {
        let temp = TempDir::new();
        let run = temp.0.join("omp-runs/12345678-90ab-4cde-8f01-234567890abc");
        fs::create_dir_all(run.join("heartbeat")).unwrap();
        let first = run.join("planner.log");
        let second = run.join("coder.log");
        fs::write(&first, "").unwrap();
        fs::write(&second, "").unwrap();
        let workers = format!(
            r#""planner":{{"role":"advisory","finished":true,"started_at":"{}","log":"{}"}},"coder-round-1":{{"role":"coder","finished":true,"started_at":"{}","log":"{}"}}"#,
            when(7200), first.display(), when(3600), second.display()
        );
        write_record(&run, &workers);
        let runs = snapshot(&temp.0, true, None);
        let duration = runs[0].supervisor.elapsed.expect("run duration");
        assert!(duration.as_secs() >= 3_500, "unexpected run duration: {duration:?}");
    }

    #[test]
    fn stale_supervisor_falls_back_to_session_activity() {
        let temp = TempDir::new();
        let run = temp.0.join("omp-runs/12345678-90ab-4cde-8f01-234567890abc");
        let sessions = run.join("sessions/coder-round-2");
        fs::create_dir_all(run.join("heartbeat")).unwrap();
        fs::create_dir_all(&sessions).unwrap();
        fs::write(
            sessions.join("session.jsonl"),
            "{\"type\":\"message\",\"message\":{\"toolName\":\"edit\"}}\n",
        )
        .unwrap();
        write_record(
            &run,
            &format!(
                r#""coder-round-2":{{"role":"coder","pid":{},"finished":false,"session_dir":"{}"}}"#,
                std::process::id(),
                sessions.display()
            ),
        );
        let stale = (Utc::now() - chrono::Duration::minutes(5)).to_rfc3339();
        fs::write(
            run.join("heartbeat/supervisor.json"),
            heartbeat("supervisor", "Make idle units return after combat", "coding · round 2", "working", true, &stale),
        )
        .unwrap();
        let runs = snapshot(&temp.0, true, None);
        assert!(runs[0].supervisor_stale);
        assert!(!runs[0].supervisor.working);
        assert_eq!(runs[0].supervisor.status, "idle · no live process; resume continues, no decision pending");
        assert_eq!(runs[0].agents.len(), 1);
        assert!(runs[0].agents[0].working);
        assert!(runs[0].agents[0].status.starts_with("editing files"));
    }

    #[test]
    fn stopped_runs_name_the_condition_actor_and_supported_action() {
        let temp = TempDir::new();
        let run = temp.0.join("omp-runs/12345678-90ab-4cde-8f01-234567890abc");
        fs::create_dir_all(run.join("heartbeat")).unwrap();
        let record = r#"{"version":1,"run_id":"12345678-90ab-4cde-8f01-234567890abc","repository":"/tmp/demo","branch":"tesselate/demo","phase":"coding","round":2,"spec":{"goal":"Make idle units return after combat"},"workers":{},"error":"foundation: Reviewer 1: reviewer hard execution budget exhausted; assessment is incomplete, not a pass.","recovery_failure":"reconciliation-blocked: active or ambiguous worker attempt"}"#;
        fs::write(run.join("record.json"), record).unwrap();
        let runs = snapshot(&temp.0, true, None);
        let next = runs[0].next.as_deref().expect("a stopped run names its next action");
        assert!(next.contains("a review attempt reached its hard time budget"), "{next}");
        assert!(next.contains("driver or person can act"), "{next}");
        assert!(next.contains("feature extend"), "{next}");
        assert!(next.contains("no automatic retry"), "{next}");
        assert!(next.contains("previous recovery attempt failed"), "{next}");
        let rendered = render(&runs, 0, 140);
        assert!(rendered.contains("error · foundation"), "{rendered}");
        assert!(rendered.contains("next · a review attempt reached its hard time budget"), "{rendered}");
        assert!(!rendered.contains("idle ·"), "a stopped run is not reported as idle: {rendered}");
    }

    #[test]
    fn active_filter_hides_stopped_and_paused_runs() {
        let temp = TempDir::new();
        let active = "12345678-90ab-4cde-8f01-234567890abc";
        let paused = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
        let stopped = "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff";
        for id in [active, paused, stopped] {
            fs::create_dir_all(temp.0.join("omp-runs").join(id)).unwrap();
        }
        write_record(&temp.0.join("omp-runs").join(active), "");
        fs::write(
            temp.0.join("omp-runs").join(paused).join("record.json"),
            format!(
                r#"{{"version":1,"run_id":"{paused}","repository":"/tmp/demo","phase":"comparing","spec":{{"goal":"paused"}},"workers":{{}},"comparison":{{"waiting":"paused · nothing integrated","lanes":[]}}}}"#
            ),
        )
        .unwrap();
        fs::write(
            temp.0.join("omp-runs").join(stopped).join("record.json"),
            format!(
                r#"{{"version":1,"run_id":"{stopped}","repository":"/tmp/demo","phase":"revision","spec":{{"goal":"stopped"}},"workers":{{}},"error":"task retry limit reached"}}"#
            ),
        )
        .unwrap();
        let connection = Connection::open(temp.0.join("coordinator.sqlite3")).unwrap();
        connection
            .execute_batch("CREATE TABLE runs(id TEXT PRIMARY KEY, payload_json TEXT NOT NULL);")
            .unwrap();
        for (id, status) in [(active, "active"), (paused, "active"), (stopped, "stopped")] {
            connection
                .execute(
                    "INSERT INTO runs(id,payload_json) VALUES (?1,?2)",
                    rusqlite::params![id, format!(r#"{{"id":"{id}","status":"{status}"}}"#)],
                )
                .unwrap();
        }

        let active_only = snapshot(&temp.0, false, None);
        assert_eq!(active_only.len(), 1);
        assert_eq!(active_only[0].short, "12345678");
        assert_eq!(snapshot(&temp.0, true, None).len(), 3);
    }

    #[test]
    fn no_active_run_falls_back_to_most_recent_run() {
        let temp = TempDir::new();
        let older = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
        let recent = "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff";
        for id in [older, recent] {
            fs::create_dir_all(temp.0.join("omp-runs").join(id)).unwrap();
        }
        let write = |id: &str, phase: &str| {
            fs::write(
                temp.0.join("omp-runs").join(id).join("record.json"),
                format!(
                    r#"{{"version":1,"run_id":"{id}","repository":"/tmp/demo","phase":"{phase}","spec":{{"goal":"ended"}},"workers":{{}},"error":"task retry limit reached"}}"#
                ),
            )
            .unwrap();
        };
        write(older, "revision");
        std::thread::sleep(Duration::from_millis(20));
        write(recent, "done");
        let connection = Connection::open(temp.0.join("coordinator.sqlite3")).unwrap();
        connection
            .execute_batch("CREATE TABLE runs(id TEXT PRIMARY KEY, payload_json TEXT NOT NULL);")
            .unwrap();
        for (id, status) in [(older, "stopped"), (recent, "completed")] {
            connection
                .execute(
                    "INSERT INTO runs(id,payload_json) VALUES (?1,?2)",
                    rusqlite::params![id, format!(r#"{{"id":"{id}","status":"{status}"}}"#)],
                )
                .unwrap();
        }

        let runs = snapshot(&temp.0, false, None);
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].short, "bbbbbbbb");
        assert!(runs[0].recent);
        assert!(render(&runs, 0, 120).contains("No active runs; showing the most recent run."));
        assert_eq!(snapshot(&temp.0, true, None).len(), 2);
    }

    #[test]
    fn watch_limit_shows_only_the_newest_runs() {
        let temp = TempDir::new();
        let ids = [
            "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
            "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff",
            "cccccccc-dddd-4eee-8fff-aaaaaaaaaaaa",
        ];
        for (index, id) in ids.iter().enumerate() {
            let dir = temp.0.join("omp-runs").join(id);
            fs::create_dir_all(&dir).unwrap();
            fs::write(
                dir.join("record.json"),
                format!(
                    r#"{{"version":1,"run_id":"{id}","repository":"/tmp/demo","phase":"coding","spec":{{"goal":"run {index}"}},"workers":{{}}}}"#
                ),
            )
            .unwrap();
            std::thread::sleep(Duration::from_millis(20));
        }
        let connection = Connection::open(temp.0.join("coordinator.sqlite3")).unwrap();
        connection
            .execute_batch("CREATE TABLE runs(id TEXT PRIMARY KEY, payload_json TEXT NOT NULL);")
            .unwrap();
        for id in ids {
            connection
                .execute(
                    "INSERT INTO runs(id,payload_json) VALUES (?1,?2)",
                    rusqlite::params![id, format!(r#"{{"id":"{id}","status":"active"}}"#)],
                )
                .unwrap();
        }

        let one = snapshot(&temp.0, true, Some(1));
        assert_eq!(one.len(), 1);
        assert_eq!(one[0].short, "cccccccc");
        assert!(!one[0].recent, "an explicit watch limit is not a fallback notice");

        let two = snapshot(&temp.0, true, Some(2));
        assert_eq!(two.iter().map(|run| run.short.as_str()).collect::<Vec<_>>(), ["cccccccc", "bbbbbbbb"]);

        // Zero still shows the most recent run rather than an empty view.
        assert_eq!(snapshot(&temp.0, true, Some(0)).len(), 1);
        assert_eq!(snapshot(&temp.0, true, Some(5)).len(), 3);
    }

    #[test]
    fn missing_state_is_empty() {
        let temp = TempDir::new();
        assert!(snapshot(&temp.0, true, None).is_empty());
        let rendered = render(&[], 3, 80);
        assert!(rendered.contains("No OMP runs"));
        assert!(rendered.contains("0 runs"));
    }
}

#[cfg(test)]
mod reasoning_gate_tests {
    use super::*;
    #[test]
    fn expected_human_gate_does_not_become_a_crash_after_heartbeat_expiry() {
        let record:RunRecord=serde_json::from_value(serde_json::json!({"run_id":"fixture","phase":"coding","supervisor_waiting":{"checkpoint_id":"pending-question"},"spec":{"goal":"approved goal"}})).unwrap();
        let view=build_run(Path::new("/nonexistent/tesselate-reasoning-status-fixture"),record);
        assert!(!view.supervisor_stale);assert_eq!(view.supervisor.status,"awaiting human decision");
    }
}
