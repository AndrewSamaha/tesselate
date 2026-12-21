use super::*;
use std::{fs, path::PathBuf};

struct Fixture {
    dir: PathBuf,
    app: Application,
    supervisor: SessionContext,
    driver: SessionContext,
    project: ProjectId,
    run: RunId,
    detached_run: RunId,
}

impl Fixture {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("tesselate-timeline-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let db = Database::open(dir.join("coordinator.sqlite3")).unwrap();
        let supervisor = SessionContext::validated(SessionId::new(), ActorId::new(), Role::Supervisor);
        let driver = SessionContext::validated(SessionId::new(), ActorId::new(), Role::Driver);
        let project = ProjectId::new();
        let run = RunId::new();
        let detached_run = RunId::new();
        seed_project(&db, &supervisor, project);
        seed_run(&db, &supervisor, project, run, Some(&driver));
        seed_run(&db, &supervisor, project, detached_run, None);
        let app = Application::new(db, dir.join("worktrees")).unwrap();
        Self {
            dir,
            app,
            supervisor,
            driver,
            project,
            run,
            detached_run,
        }
    }

    fn record(&self, run: RunId, event_type: &str, task_id: Option<TaskId>) {
        record(&self.app.db, &self.supervisor, self.project, run, event_type, task_id);
    }

    fn scope(&self, run: RunId) -> EventScope {
        EventScope {
            project_id: Some(self.project),
            run_id: Some(run),
            task_id: None,
        }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

fn seed_project(db: &Database, ctx: &SessionContext, project: ProjectId) {
    let scope = EntityScope {
        project_id: Some(project.0.to_string()),
        ..Default::default()
    };
    db.commit_mutation(MutationInput {
        context: ctx,
        operation: "timeline.fixture_project",
        idempotency_key: &IdempotencyKey(format!("seed-project-{}", project.0)),
        request: &(),
        preconditions: vec![],
        result: &(),
        changes: vec![StateChange::insert(
            EntityKind::Project,
            project.0.to_string(),
            scope,
            &Project {
                id: project,
                name: "timeline fixture".into(),
            },
        )
        .unwrap()],
        event: NewEvent::from_context(
            ctx,
            "fixture",
            EventScope {
                project_id: Some(project),
                run_id: None,
                task_id: None,
            },
            "project.created",
            json!({"name":"timeline fixture"}),
        ),
    })
    .unwrap();
}

fn seed_run(
    db: &Database,
    ctx: &SessionContext,
    project: ProjectId,
    run: RunId,
    driver: Option<&SessionContext>,
) {
    let scope = EntityScope {
        project_id: Some(project.0.to_string()),
        ..Default::default()
    };
    let value = Run {
        id: run,
        project_id: project,
        goal: "timeline fixture".into(),
        started_at: Utc::now(),
        limits: WorkflowLimits {
            max_duration_hours: 1,
            max_concurrent_assignments: 2,
            max_task_retries: 2,
            max_review_rounds: 3,
        },
        status: RunStatus::Active,
        reviewed_commits: vec![],
        outstanding_integration_steps: vec![],
        outcome: None,
        comparison: None,
        driver: driver.map(|driver| DriverAttachment {
            actor_id: driver.actor_id(),
            session_id: driver.session_id(),
            attached_at: Utc::now(),
            detached_at: None,
        }),
        deadline_extensions: vec![],
        review_seconds: None,
        worker_seconds: None,
        policy: None,
    };
    db.commit_mutation(MutationInput {
        context: ctx,
        operation: "timeline.fixture_run",
        idempotency_key: &IdempotencyKey(format!("seed-run-{}", run.0)),
        request: &(),
        preconditions: vec![],
        result: &(),
        changes: vec![StateChange::insert(EntityKind::Run, run.0.to_string(), scope, &value).unwrap()],
        event: NewEvent::from_context(
            ctx,
            "fixture",
            EventScope {
                project_id: Some(project),
                run_id: Some(run),
                task_id: None,
            },
            "run.created",
            json!({"goal":"timeline fixture"}),
        ),
    })
    .unwrap();
}

fn record(
    db: &Database,
    ctx: &SessionContext,
    project: ProjectId,
    run: RunId,
    event_type: &str,
    task_id: Option<TaskId>,
) {
    db.record_observation(
        ctx,
        "timeline.test_event",
        &IdempotencyKey(Uuid::new_v4().to_string()),
        &json!({}),
        NewEvent::from_context(
            ctx,
            "fixture",
            EventScope {
                project_id: Some(project),
                run_id: Some(run),
                task_id,
            },
            event_type,
            json!({}),
        ),
    )
    .unwrap();
}

fn events(app: &Application, ctx: &SessionContext, scope: EventScope, after: Option<&str>) -> Vec<Event> {
    app.timeline(
        ctx,
        scope,
        PageRequest {
            limit: 100,
            after: after.map(|cursor| EventCursor(cursor.to_owned())),
        },
    )
    .unwrap()
    .items
}

// The snapshot cursor is taken before the state read. Any event that arrives
// while the snapshot is assembled is then replayed instead of lost; replaying
// the same cursor is safe because every event keeps its identity.
#[test]
fn head_cursor_closes_the_snapshot_gap_and_replay_is_duplicate_safe() {
    let fixture = Fixture::new();
    let scope = fixture.scope(fixture.run);
    let task = TaskId::new();

    fixture.record(fixture.run, "task.created", Some(task));
    let head = fixture.app.timeline_head(&fixture.supervisor, scope.clone()).unwrap();
    fixture.record(fixture.run, "task.submitted", Some(task));

    let first = events(&fixture.app, &fixture.supervisor, scope.clone(), Some(&head.cursor));
    assert_eq!(first.len(), 1);
    assert_eq!(first[0].event_type, "task.submitted");
    assert!(first[0].sequence > head.sequence);

    let replay = events(&fixture.app, &fixture.supervisor, scope.clone(), Some(&head.cursor));
    assert_eq!(
        replay.iter().map(|event| &event.event_id).collect::<Vec<_>>(),
        first.iter().map(|event| &event.event_id).collect::<Vec<_>>(),
        "an unchanged cursor replays the same transition by identity"
    );
    assert_eq!(
        events(&fixture.app, &fixture.supervisor, scope, Some(&head.cursor)).len(),
        1,
        "replay never appends new work or triggers the transition"
    );
}

#[test]
fn durable_cursor_survives_restart_and_a_second_run_does_not_leak() {
    let fixture = Fixture::new();
    let cursor = fixture
        .app
        .timeline_head(&fixture.supervisor, fixture.scope(fixture.run))
        .unwrap()
        .cursor;
    let cursor_b = fixture
        .app
        .timeline_head(&fixture.supervisor, fixture.scope(fixture.detached_run))
        .unwrap()
        .cursor;
    let task = TaskId::new();
    fixture.record(fixture.run, "task.created", Some(task));
    fixture.record(fixture.detached_run, "task.created", Some(task));

    // A second coordinator process opens the same durable database. The cursor
    // is a committed row, not process-local state.
    let db = Database::open(fixture.dir.join("coordinator.sqlite3")).unwrap();
    let app = Application::new(db, fixture.dir.join("worktrees")).unwrap();

    let run_a = events(&app, &fixture.supervisor, fixture.scope(fixture.run), Some(&cursor));
    let run_b = events(&app, &fixture.supervisor, fixture.scope(fixture.detached_run), Some(&cursor_b));
    assert_eq!(run_a.len(), 1);
    assert_eq!(run_b.len(), 1);
    assert_eq!(run_a[0].run_id, Some(fixture.run));
    assert_eq!(run_b[0].run_id, Some(fixture.detached_run));

    let unknown = app
        .timeline(
            &fixture.supervisor,
            fixture.scope(fixture.run),
            PageRequest {
                limit: 10,
                after: Some(EventCursor("not-a-recorded-cursor".into())),
            },
        )
        .unwrap_err();
    assert!(
        matches!(unknown, CoreError::Invalid(ref message) if message.contains("unknown event cursor")),
        "an unknown cursor fails explicitly instead of silently resynchronizing"
    );
}

#[test]
fn wait_returns_the_next_relevant_transition_and_times_out_without_one() {
    let fixture = Fixture::new();
    let scope = fixture.scope(fixture.run);
    let head = fixture.app.timeline_head(&fixture.supervisor, scope.clone()).unwrap();
    fixture.record(fixture.run, "task.progress", None);
    fixture.record(fixture.run, "worker.attempt_finished", None);

    let timeout = fixture
        .app
        .timeline_wait(
            &fixture.supervisor,
            TimelineWait {
                scope: scope.clone(),
                after: Some(EventCursor(head.cursor.clone())),
                limit: 10,
                timeout_ms: 50,
                event_types: vec!["human.requested".into()],
            },
        )
        .unwrap();
    assert!(timeout.items.is_empty(), "unrelated progress does not wake the subscriber");
    assert!(timeout.next_cursor.is_none());

    let recorder = fixture.app.db.clone();
    let supervisor = fixture.supervisor.clone();
    let project = fixture.project;
    let run = fixture.run;
    let handle = std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(150));
        record(&recorder, &supervisor, project, run, "human.requested", None);
    });
    let page = fixture
        .app
        .timeline_wait(
            &fixture.supervisor,
            TimelineWait {
                scope,
                after: Some(EventCursor(head.cursor)),
                limit: 10,
                timeout_ms: 2_000,
                event_types: vec!["human.requested".into()],
            },
        )
        .unwrap();
    handle.join().unwrap();
    assert_eq!(page.items.len(), 1);
    assert_eq!(page.items[0].event_type, "human.requested");
    let cursor = page.next_cursor.expect("a delivered transition carries a durable cursor");
    assert!(events(&fixture.app, &fixture.supervisor, fixture.scope(fixture.run), Some(&cursor)).is_empty());
}

#[test]
fn timeline_access_is_scoped_and_bounded() {
    let fixture = Fixture::new();
    let own = fixture.scope(fixture.run);
    assert!(fixture.app.timeline(&fixture.driver, own.clone(), PageRequest { limit: 10, after: None }).is_ok());

    let other = fixture.scope(fixture.detached_run);
    assert!(matches!(
        fixture.app.timeline(&fixture.driver, other, PageRequest { limit: 10, after: None }),
        Err(CoreError::Forbidden)
    ));
    assert!(matches!(
        fixture.app.timeline(
            &fixture.driver,
            EventScope { project_id: None, run_id: None, task_id: None },
            PageRequest { limit: 10, after: None },
        ),
        Err(CoreError::Forbidden)
    ), "a driver cannot read an unscoped history");
    assert!(fixture.app.timeline(&fixture.supervisor, own.clone(), PageRequest { limit: 10, after: None }).is_ok());

    assert!(matches!(
        fixture.app.timeline_wait(
            &fixture.supervisor,
            TimelineWait {
                scope: own.clone(),
                after: None,
                limit: 0,
                timeout_ms: 10,
                event_types: vec![],
            },
        ),
        Err(CoreError::Invalid(_))
    ));
    assert!(matches!(
        fixture.app.timeline_wait(
            &fixture.supervisor,
            TimelineWait {
                scope: own.clone(),
                after: None,
                limit: 10,
                timeout_ms: 600_001,
                event_types: vec![],
            },
        ),
        Err(CoreError::Invalid(_))
    ));
    assert!(matches!(
        fixture.app.timeline_wait(
            &fixture.supervisor,
            TimelineWait {
                scope: own,
                after: None,
                limit: 10,
                timeout_ms: 10,
                event_types: (0..65).map(|index| format!("event.{index}")).collect(),
            },
        ),
        Err(CoreError::Invalid(_))
    ));
}
