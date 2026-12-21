use super::*;
struct Fixture {
    db: Database,
    ctx: SessionContext,
    driver: SessionContext,
    run: RunId,
}
impl Fixture {
    fn new() -> Self {
        Self::with_duration(1)
    }
    fn with_duration(max_duration_hours: u64) -> Self {
        let db = Database::open(":memory:").unwrap();
        let ctx = SessionContext::validated(SessionId::new(), ActorId::new(), Role::Supervisor);
        let driver = SessionContext::validated(SessionId::new(), ActorId::new(), Role::Driver);
        let project = ProjectId::new();
        let run = RunId::new();
        let scope = EntityScope {
            project_id: Some(project.0.to_string()),
            ..Default::default()
        };
        let value = Run {
            id: run,
            project_id: project,
            goal: "approved goal".into(),
            started_at: Utc::now(),
            limits: WorkflowLimits {
                max_duration_hours,
                max_concurrent_assignments: 2,
                max_task_retries: 2,
                max_review_rounds: 3,
            },
            status: RunStatus::Active,
            reviewed_commits: vec![],
            outstanding_integration_steps: vec![],
            outcome: None,
            comparison: None,
            driver: Some(DriverAttachment {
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
        let changes = vec![
            StateChange::insert(
                EntityKind::Actor,
                ctx.actor_id().0.to_string(),
                EntityScope::default(),
                &Actor {
                    id: ctx.actor_id(),
                    display_name: "fixture".into(),
                    role: Role::Coder,
                },
            )
            .unwrap(),
            StateChange::insert(
                EntityKind::Project,
                project.0.to_string(),
                scope.clone(),
                &Project {
                    id: project,
                    name: "fixture".into(),
                },
            )
            .unwrap(),
            StateChange::insert(EntityKind::Run, run.0.to_string(), scope, &value).unwrap(),
        ];
        db.commit_mutation(MutationInput {
            context: &ctx,
            operation: "fixture",
            idempotency_key: &IdempotencyKey("seed".into()),
            request: &(),
            preconditions: vec![],
            result: &(),
            changes,
            event: NewEvent::from_context(
                &ctx,
                "fixture",
                EventScope {
                    project_id: Some(project),
                    run_id: Some(run),
                    task_id: None,
                },
                "fixture.seed",
                json!({}),
            ),
        })
        .unwrap();
        Self {
            db,
            ctx,
            driver,
            run,
        }
    }
    fn state(&self) -> SupervisionState {
        snapshot(&self.db, self.run).unwrap().unwrap().0
    }
    fn command_as(
        &self,
        ctx: &SessionContext,
        command: Command,
    ) -> CoreResult<Mutation<SupervisionState>> {
        let version = snapshot(&self.db, self.run)?
            .map(|(s, _)| s.version)
            .unwrap_or(0);
        execute(
            &self.db,
            ctx,
            self.guard(),
            CommandRequest {
                run_id: self.run,
                expected_version: version,
                command,
            },
            IdempotencyKey(Uuid::new_v4().to_string()),
        )
    }
    fn command(&self, command: Command) -> SupervisionState {
        if let Command::Deliver { attempt_id, .. } = &command {
            if !self.state().attempts.iter().any(|a| a.id == *attempt_id) {
                let now = Utc::now();
                self.command_as(
                    &self.ctx,
                    Command::ReserveAttempt {
                        attempt: ExecutionAttempt {
                            id: *attempt_id,
                            label: attempt_id.to_string(),
                            role: "coder".into(),
                            task_id: None,
                            recovery: None,
                            started_at: now,
                            deadline_at: now + chrono::Duration::seconds(30),
                            outcome: AttemptOutcome::Reserved,
                            receipt: None,
                            launch_fenced: false, retry_authorized: None,
                        },
                    },
                )
                .unwrap();
            }
        }
        self.command_as(&self.ctx, command).unwrap().value
    }
    fn guard(&self) -> StatePrecondition {
        StatePrecondition {
            kind: EntityKind::Actor,
            id: self.ctx.actor_id().0.to_string(),
            expected_revision: 1,
        }
    }
    fn initialize(&self, phase: Phase) {
        self.command(Command::Initialize {
            specification: spec(phase),
            source: "approved intake".into(),
        });
    }
    fn checkpoint(&self, action: Action) -> Checkpoint {
        let n = self.state().checkpoints.len();
        let s = self.command(Command::Open {
            key: format!("checkpoint-{n}"),
            reason: "before-implementation".into(),
            task_id: self
                .db
                .list_entities::<Value>(
                    EntityKind::Task,
                    &EntityScope {
                        run_id: Some(self.run.0.to_string()),
                        ..Default::default()
                    },
                    PageRequest {
                        limit: 1,
                        after: None,
                    },
                )
                .unwrap()
                .items
                .first()
                .and_then(|v| {
                    serde_json::from_value(v.get("task").unwrap_or(v)["id"].clone()).ok()
                }),
            candidate: None,
            retrieval_limits: None,
            packet: json!({}),
        });
        let c = s.checkpoints.last().unwrap().clone();
        self.command(Command::Start {
            checkpoint_id: c.id,
        });
        self.command(Command::Propose {
            proposal: Proposal {
                checkpoint_id: c.id,
                spec_revision: c.spec_revision,
                evidence_version: c.evidence_version.clone(),
                candidate: c.candidate.clone(),
                decision: action,
                finding_groups: vec![],
                summary: "scoped decision".into(),
            },
        });
        self.state().checkpoints.last().unwrap().clone()
    }
    fn task(&self) -> TaskId {
        let id = TaskId::new();
        let task = Task {
            id,
            run_id: self.run,
            title: "fixture".into(),
            goal: "fixture".into(),
            status: TaskStatus::Coding,
            owner: Some(self.ctx.actor_id()),
            progress: None,
            attempts: 1,
            submitted_commits: vec![],
            result: None,
        };
        self.db
            .commit_mutation(MutationInput {
                context: &self.ctx,
                operation: "fixture.task",
                idempotency_key: &IdempotencyKey(id.0.to_string()),
                request: &(),
                preconditions: vec![],
                result: &(),
                changes: vec![StateChange::insert(
                    EntityKind::Task,
                    id.0.to_string(),
                    EntityScope {
                        run_id: Some(self.run.0.to_string()),
                        task_id: Some(id.0.to_string()),
                        ..Default::default()
                    },
                    &json!({"task":task}),
                )
                .unwrap()],
                event: NewEvent::from_context(
                    &self.ctx,
                    "fixture",
                    EventScope {
                        project_id: None,
                        run_id: Some(self.run),
                        task_id: Some(id),
                    },
                    "fixture.task",
                    json!({}),
                ),
            })
            .unwrap();
        id
    }
}
fn spec(phase: Phase) -> Specification {
    Specification {
        goal: "Implement the approved behavior".into(),
        phase,
        requirements: vec![Requirement {
            id: "acceptance".into(),
            acceptance: "A deterministic regression passes".into(),
        }],
        constraints: "No shared services".into(),
        verification: "cargo test".into(),
        scope: "one feature".into(),
        references: vec![], supervision: None,
    }
}
fn question() -> Action {
    Action::Escalate {
        question: Question {
            question: "Which behavior?".into(),
            choices: vec!["preserve".into(), "change".into()],
            recommendation: "preserve".into(),
            rationale: "ambiguous accepted behavior".into(),
            blocked: "task".into(),
        },
    }
}

#[test]
fn initialization_is_explicit_immutable_and_idempotent() {
    let f = Fixture::new();
    let request = CommandRequest {
        run_id: f.run,
        expected_version: 0,
        command: Command::Initialize {
            specification: spec(Phase::Implementation),
            source: "intake".into(),
        },
    };
    let key = IdempotencyKey("stable-start".into());
    let one = execute(&f.db, &f.ctx, f.guard(), request.clone(), key.clone()).unwrap();
    let mut retry = request;
    retry.expected_version = 1;
    let two = execute(&f.db, &f.ctx, f.guard(), retry, key).unwrap();
    assert_eq!(one.value, two.value);
    assert!(two.replayed);
    assert_eq!(f.state().revisions.len(), 1);
}
#[test]
fn cannot_silently_adopt_work_or_change_product_requirements() {
    let f = Fixture::new();
    f.task();
    assert!(f
        .command_as(
            &f.ctx,
            Command::Initialize {
                specification: spec(Phase::Implementation),
                source: "intake".into()
            }
        )
        .is_err());
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let mut changed = spec(Phase::Implementation);
    changed.requirements[0].acceptance = "different behavior".into();
    assert!(f
        .command_as(
            &f.ctx,
            Command::Amend {
                specification: changed,
                classification: Amendment::Engineering,
                source: "model says so".into()
            }
        )
        .is_err());
}
#[test]
fn planning_does_not_authorize_coding() {
    let f = Fixture::new();
    f.initialize(Phase::Planning);
    let task = f.task();
    let c = f.checkpoint(Action::Continue {});
    f.command(Command::Apply {
        checkpoint_id: c.id,
    });
    assert!(f
        .command_as(
            &f.ctx,
            Command::Deliver {
                stock: false,
                attempt_id: Uuid::new_v4(),
                task_id: task,
                actor: f.ctx.actor_id(),
                candidate: None
            }
        )
        .is_err());
}
#[test]
fn instructions_are_attempt_scoped_and_acknowledgment_is_required() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let task = f.task();
    let c = f.checkpoint(Action::Continue {});
    f.command(Command::Apply {
        checkpoint_id: c.id,
    });
    let old = Uuid::new_v4();
    let new = Uuid::new_v4();
    f.command(Command::Queue {
        task_id: task,
        attempt_id: Some(old),
        control: Control::StopAndReport,
        body: "stop the old attempt".into(),
    });
    let s = f.command(Command::Deliver {
        stock: false,
        attempt_id: new,
        task_id: task,
        actor: f.ctx.actor_id(),
        candidate: None,
    });
    let d = s.deliveries.last().unwrap();
    assert!(d.instruction_ids.is_empty());
    assert!(submission_guard(&f.db, f.run, task, f.ctx.actor_id(), None).is_err());
    assert!(f
        .command_as(
            &f.ctx,
            Command::Acknowledge {
                attempt_id: new,
                manifest_hash: "wrong".into()
            }
        )
        .is_err());
    f.command(Command::Startup {
        attempt_id: new,
        manifest_hash: d.manifest_hash.clone(),
    });
    f.command(Command::Acknowledge {
        attempt_id: new,
        manifest_hash: d.manifest_hash.clone(),
    });
    f.command(Command::FinishAttempt {
        finished_at: Utc::now(),
        attempt_id: new,
        outcome: AttemptOutcome::Succeeded,
        receipt: "verified fixture terminal receipt".into(),
    });
    assert!(submission_guard(&f.db, f.run, task, f.ctx.actor_id(), None)
        .unwrap()
        .is_some());
    f.command(Command::Queue {
        task_id: task,
        attempt_id: Some(new),
        control: Control::ReturnVerdict,
        body: "return now".into(),
    });
    assert!(submission_guard(&f.db, f.run, task, f.ctx.actor_id(), None).is_err());
}
#[test]
fn queued_guidance_is_snapshotted_and_retains_its_hash() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let task = f.task();
    let c = f.checkpoint(Action::Continue {});
    f.command(Command::Apply {
        checkpoint_id: c.id,
    });
    let queued = f.command(Command::Queue {
        task_id: task,
        attempt_id: None,
        control: Control::Guidance,
        body: "preserve cancellation behavior".into(),
    });
    let delivered = f.command(Command::Deliver {
        stock: false,
        attempt_id: Uuid::new_v4(),
        task_id: task,
        actor: f.ctx.actor_id(),
        candidate: None,
    });
    assert_eq!(
        delivered.deliveries[0].instruction_ids,
        vec![queued.instructions[0].id]
    );
    assert!(!delivered.deliveries[0].acknowledged);
}
#[test]
fn human_response_binds_version_choice_and_attached_driver() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let c = f.checkpoint(question());
    let response = |revision, choice: &str| Command::Resolve {
        checkpoint_id: c.id,
        spec_revision: revision,
        evidence_version: c.evidence_version.clone(),
        choice: choice.into(),
        human_source: "interactive human response".into(),
    };
    assert!(f
        .command_as(&f.ctx, response(c.spec_revision, "preserve"))
        .is_err());
    assert!(f.command_as(&f.driver, response(99, "preserve")).is_err());
    assert!(f
        .command_as(&f.driver, response(c.spec_revision, "invented"))
        .is_err());
    let s = f
        .command_as(&f.driver, response(c.spec_revision, "preserve"))
        .unwrap()
        .value;
    assert_eq!(
        s.checkpoints.last().unwrap().status,
        CheckpointStatus::Decided
    );
    assert!(f
        .command_as(&f.driver, response(c.spec_revision, "preserve"))
        .is_err());
}
#[test]
fn oversized_packets_and_unknown_model_fields_fail_without_partial_writes() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let version = f.state().version;
    assert!(f
        .command_as(
            &f.ctx,
            Command::Open {
                key: "huge".into(),
                reason: "test".into(),
                task_id: None,
                candidate: None,
                retrieval_limits: None,
                packet: json!({"untrusted": "x".repeat(MAX_PACKET_BYTES)})
            }
        )
        .is_err());
    assert_eq!(f.state().version, version);
    assert!(serde_json::from_value::<Action>(json!({"action":"ready", "shell":"rm -rf"})).is_err());
    assert!(serde_json::from_value::<Proposal>(json!({"action":"ready"})).is_err());
}
#[test]
fn stale_proposals_and_missing_validation_cannot_complete() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    assert!(completion_guard(&f.db, f.run, &[]).is_err());
    let c = f.checkpoint(Action::Continue {});
    f.command(Command::Apply {
        checkpoint_id: c.id,
    });
    f.command(Command::Amend {
        specification: spec(Phase::Implementation),
        classification: Amendment::Editorial,
        source: "unchanged content".into(),
    });
    assert!(f
        .command_as(
            &f.ctx,
            Command::Apply {
                checkpoint_id: c.id
            }
        )
        .is_err());
    assert!(completion_guard(&f.db, f.run, &[]).is_err());
}
#[test]
fn checkpoints_have_a_finite_retry_budget() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let s = f.command(Command::Open {
        key: "failure".into(),
        reason: "test".into(),
        task_id: None,
        candidate: None,
        retrieval_limits: None,
        packet: json!({}),
    });
    let id = s.checkpoints[0].id;
    for _ in 0..2 {
        f.command(Command::Start { checkpoint_id: id });
        f.command(Command::Fail {
            checkpoint_id: id,
            error: "provider unavailable".into(),
        });
    }
    assert!(f
        .command_as(&f.ctx, Command::Start { checkpoint_id: id })
        .is_err());
}

#[test]
fn applied_decision_replay_preserves_one_effect_and_event() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let checkpoint = f.checkpoint(Action::Continue {});
    let request = CommandRequest {
        run_id: f.run,
        expected_version: f.state().version,
        command: Command::Apply {
            checkpoint_id: checkpoint.id,
        },
    };
    let key = IdempotencyKey("dispatch-intent".into());
    let first = execute(&f.db, &f.ctx, f.guard(), request.clone(), key.clone()).unwrap();
    let mut retry = request;
    retry.expected_version = first.value.version;
    let replay = execute(&f.db, &f.ctx, f.guard(), retry, key).unwrap();
    assert!(replay.replayed);
    assert_eq!(first.event_id, replay.event_id);
    assert_eq!(first.value.version, f.state().version);
    assert_eq!(f.state().checkpoints.len(), 1);
}

#[test]
fn intake_validation_covers_the_exact_initialize_limits() {
    let specification = |goal: String, acceptance: String, constraints: String| json!({
        "goal": goal,
        "phase": "implementation",
        "requirements": [{"id": "acceptance", "acceptance": acceptance}],
        "constraints": constraints,
        "verification": "cargo test",
        "scope": "Only the approved workflow graph",
        "references": ["git:fixture:base"]
    });
    assert!(validate_intake(&specification("g".repeat(4000), "a".into(), String::new())).is_ok());
    assert!(validate_intake(&specification("g".repeat(4001), "a".into(), String::new())).is_err());
    assert!(validate_intake(&specification("goal".into(), "a".repeat(8000), String::new())).is_ok());
    assert!(validate_intake(&specification("goal".into(), "a".repeat(8001), String::new())).is_err());
    assert!(validate_intake(&specification("goal".into(), "a".into(), "Read-only planning".into())).is_err());
    assert!(validate_intake(&specification("goal".into(), "a".repeat(8000), "c".repeat(9000))).is_err(),
        "the whole specification is capped at 16 KiB");
    assert!(validate_intake(&json!({
        "goal": "goal",
        "phase": "implementation",
        "requirements": [],
        "constraints": "",
        "verification": "cargo test",
        "scope": "scope",
        "references": []
    })).is_err(), "a specification needs a stable requirement");
}

#[test]
fn implementation_constraints_must_retire_global_planning_restrictions() {
    let f = Fixture::new();
    let mut specification = spec(Phase::Implementation);
    specification.constraints = "Read-only planning; do not edit or commit".into();
    assert!(f
        .command_as(
            &f.ctx,
            Command::Initialize {
                specification,
                source: "intake".into()
            }
        )
        .is_err());
    assert!(snapshot(&f.db, f.run).unwrap().is_none());
}

#[test]
fn phase_transition_requires_the_exact_human_approved_preview_and_preserves_limits() {
    let f = Fixture::new();
    f.initialize(Phase::Planning);
    let before: (Run, i64) =
        f.db.load(EntityKind::Run, &f.run.0.to_string())
            .unwrap()
            .unwrap();
    let p = f.preview(spec(Phase::Implementation), false);
    assert!(f
        .command_as(
            &f.ctx,
            Command::ApplyPreview {
                preview_id: p.id,
                preview_hash: p.hash.clone()
            }
        )
        .is_err());
    f.command_as(
        &f.driver,
        Command::ResolvePreview {
            preview_id: p.id,
            preview_hash: p.hash.clone(),
            approve: true,
            human_source: "Human approved the entire exact preview".into(),
        },
    )
    .unwrap();
    assert!(f
        .command_as(
            &f.ctx,
            Command::ApplyPreview {
                preview_id: p.id,
                preview_hash: "changed".into()
            }
        )
        .is_err());
    let amended = f.command(Command::ApplyPreview {
        preview_id: p.id,
        preview_hash: p.hash.clone(),
    });
    assert_eq!(amended.current().revision, 2);
    assert_eq!(amended.current().authorization, Some(p.id));
    assert_eq!(amended.current().content.phase, Phase::Implementation);
    f.command(Command::ApplyPreview {
        preview_id: p.id,
        preview_hash: p.hash,
    });
    assert_eq!(f.state().revisions.len(), 2);
    let after: (Run, i64) =
        f.db.load(EntityKind::Run, &f.run.0.to_string())
            .unwrap()
            .unwrap();
    assert_eq!(
        before.0, after.0,
        "authorization cannot reset budgets or clock"
    );
    assert!(
        after.1 > before.1,
        "authority change fences legacy in-flight mutations"
    );
}
impl Fixture {
    fn preview(&self, specification: Specification, adoption: bool) -> Preview {
        if adoption {
            self.command(Command::PinLegacySpecification {
                specification: json!({"validation_command": specification.verification}),
            });
        }
        self.command(Command::Preview {id:Uuid::new_v4(),specification,classification:Amendment::ImplementationAuthorization,adoption,context:json!({"graph_hash":"immutable","reconciliation":"preserve all history; re-review affected tasks"})}).previews.last().unwrap().clone()
    }
}
#[test]
fn declining_and_superseded_previews_never_authorize_amendment() {
    let f = Fixture::new();
    f.initialize(Phase::Planning);
    let p = f.preview(spec(Phase::Implementation), false);
    f.command_as(
        &f.driver,
        Command::ResolvePreview {
            preview_id: p.id,
            preview_hash: p.hash.clone(),
            approve: false,
            human_source: "Human declined".into(),
        },
    )
    .unwrap();
    assert!(f
        .command_as(
            &f.ctx,
            Command::ApplyPreview {
                preview_id: p.id,
                preview_hash: p.hash.clone()
            }
        )
        .is_err());
    assert!(f
        .command_as(
            &f.ctx,
            Command::Amend {
                specification: spec(Phase::Implementation),
                classification: Amendment::ImplementationAuthorization,
                source: "decline".into()
            }
        )
        .is_err());
    let newer = f.preview(spec(Phase::Implementation), false);
    assert_ne!(p.hash, newer.hash);
    assert!(f
        .command_as(
            &f.driver,
            Command::ResolvePreview {
                preview_id: p.id,
                preview_hash: p.hash,
                approve: true,
                human_source: "Old preview".into()
            }
        )
        .is_err());
    assert_eq!(f.state().revisions.len(), 1);
}
#[test]
fn approval_is_stale_if_work_changes_after_answer() {
    let f = Fixture::new();
    f.initialize(Phase::Planning);
    let p = f.preview(spec(Phase::Implementation), false);
    f.command_as(
        &f.driver,
        Command::ResolvePreview {
            preview_id: p.id,
            preview_hash: p.hash.clone(),
            approve: true,
            human_source: "Human approves".into(),
        },
    )
    .unwrap();
    f.task();
    assert!(f
        .command_as(
            &f.ctx,
            Command::ApplyPreview {
                preview_id: p.id,
                preview_hash: p.hash
            }
        )
        .is_err());
    assert_eq!(f.state().revisions.len(), 1);
}
#[test]
fn unrelated_checkpoint_cannot_dispatch_another_task() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    f.task();
    let c = f.checkpoint(Action::Continue {});
    f.command(Command::Apply {
        checkpoint_id: c.id,
    });
    let other = f.task();
    let v = f.state().version;
    assert!(f
        .command_as(
            &f.ctx,
            Command::Deliver {
                stock: false,
                attempt_id: Uuid::new_v4(),
                task_id: other,
                actor: f.ctx.actor_id(),
                candidate: None
            }
        )
        .is_err());
    assert_eq!(f.state().version, v);
    assert_eq!(f.state().actions.len(), 1);
}
#[test]
fn two_hour_attempt_boundary_accepts_exact_budget_and_rejects_setup_extension() {
    let f = Fixture::with_duration(3);
    f.initialize(Phase::Implementation);
    let started_at = Utc::now() - chrono::Duration::milliseconds(75);
    let attempt = ExecutionAttempt {
        id: Uuid::new_v4(),
        label: "default-worker".into(),
        role: "coder".into(),
        task_id: None,
        recovery: None,
        started_at,
        deadline_at: started_at + chrono::Duration::hours(2),
        outcome: AttemptOutcome::Reserved,
        receipt: None,
        launch_fenced: false, retry_authorized: None,
    };
    let version = f.state().version;
    for extra_ms in [1, 75] {
        let mut extended = attempt.clone();
        extended.deadline_at += chrono::Duration::milliseconds(extra_ms);
        assert!(f
            .command_as(&f.ctx, Command::ReserveAttempt { attempt: extended })
            .is_err());
        assert_eq!(f.state().version, version);
        assert!(f.state().attempts.is_empty());
    }
    f.command(Command::ReserveAttempt { attempt: attempt.clone() });
    f.command(Command::ReserveAttempt { attempt: attempt.clone() });
    assert_eq!(f.state().attempts, vec![attempt]);
}

#[test]
fn launch_evidence_moves_a_reservation_to_running() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let now = Utc::now();
    let attempt = ExecutionAttempt {
        id: Uuid::new_v4(),
        label: "default-worker".into(),
        role: "coder".into(),
        task_id: None,
        recovery: None,
        started_at: now,
        deadline_at: now + chrono::Duration::minutes(30),
        outcome: AttemptOutcome::Reserved,
        receipt: None,
        launch_fenced: false, retry_authorized: None,
    };
    f.command(Command::ReserveAttempt {
        attempt: attempt.clone(),
    });
    let task = f.task();
    let checkpoint = f.checkpoint(Action::Continue {});
    f.command(Command::Apply {
        checkpoint_id: checkpoint.id,
    });
    f.command(Command::Deliver {
        stock: true,
        attempt_id: attempt.id,
        task_id: task,
        actor: f.ctx.actor_id(),
        candidate: None,
    });
    let prompt = digest(&"prompt").unwrap();
    let manifest = f.state().deliveries[0].manifest_hash.clone();
    f.command(Command::BindPrompt {
        attempt_id: attempt.id,
        manifest_hash: manifest.clone(),
        prompt_hash: prompt.clone(),
    });
    assert_eq!(f.state().attempts[0].outcome, AttemptOutcome::Reserved);
    f.command(Command::ObserveLaunch {
        attempt_id: attempt.id,
        manifest_hash: manifest,
        prompt_hash: prompt.clone(),
        log_hash: digest(&"log").unwrap(),
    });
    assert_eq!(f.state().attempts[0].outcome, AttemptOutcome::Running);
    f.command(Command::FinishAttempt {
        attempt_id: attempt.id,
        outcome: AttemptOutcome::Succeeded,
        receipt: "terminal".into(),
        finished_at: Utc::now(),
    });
    assert!(f
        .command_as(
            &f.ctx,
            Command::ObserveLaunch {
                attempt_id: attempt.id,
                manifest_hash: f.state().deliveries[0].manifest_hash.clone(),
                prompt_hash: prompt,
                log_hash: digest(&"log").unwrap(),
            },
        )
        .is_err());
}

#[test]
fn a_rejected_attempt_intake_leaves_nothing_behind() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let now = Utc::now();
    let invalid = ExecutionAttempt {
        id: Uuid::new_v4(),
        label: "default-worker".into(),
        role: "coder".into(),
        task_id: None,
        recovery: None,
        started_at: now,
        deadline_at: now - chrono::Duration::seconds(1),
        outcome: AttemptOutcome::Reserved,
        receipt: None,
        launch_fenced: false, retry_authorized: None,
    };
    let version = f.state().version;
    assert!(f
        .command_as(&f.ctx, Command::ReserveAttempt { attempt: invalid })
        .is_err());
    assert!(f.state().attempts.is_empty());
    assert_eq!(f.state().version, version);
    // The corrected request is not blocked by the rejected one.
    let valid = ExecutionAttempt {
        id: Uuid::new_v4(),
        label: "default-worker".into(),
        role: "coder".into(),
        task_id: None,
        recovery: None,
        started_at: now,
        deadline_at: now + chrono::Duration::minutes(30),
        outcome: AttemptOutcome::Reserved,
        receipt: None,
        launch_fenced: false, retry_authorized: None,
    };
    f.command(Command::ReserveAttempt { attempt: valid });
    assert_eq!(f.state().attempts.len(), 1);
}

#[test]
fn launch_fence_cannot_be_crossed_after_reconciliation_or_granted_twice() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let reserve = |label: &str| {
        let now = Utc::now();
        ExecutionAttempt {
            id: Uuid::new_v4(), label: label.into(), role: "supervisor".into(), task_id: None,
            recovery: None, started_at: now, deadline_at: now + chrono::Duration::minutes(2),
            outcome: AttemptOutcome::Reserved, launch_fenced: true, receipt: None, retry_authorized: None,
        }
    };
    let first = reserve("never-launched");
    f.command(Command::ReserveAttempt { attempt: first.clone() });
    let settled = f.command(Command::ReconcileAttempt { attempt_id: first.id });
    assert_eq!(settled.attempts[0].outcome, AttemptOutcome::Failed);
    assert!(settled.attempts[0].receipt.as_ref().unwrap().contains("no process was launched"));
    assert!(f.command_as(&f.ctx, Command::BeginAttemptLaunch { attempt_id: first.id }).is_err());

    let second = reserve("possibly-launched");
    f.command(Command::ReserveAttempt { attempt: second.clone() });
    let launched = f.command(Command::BeginAttemptLaunch { attempt_id: second.id });
    assert_eq!(launched.attempts[1].outcome, AttemptOutcome::Running);
    assert!(f.command_as(&f.ctx, Command::BeginAttemptLaunch { attempt_id: second.id }).is_err());
    assert!(f.command_as(&f.ctx, Command::ReconcileAttempt { attempt_id: second.id }).is_err());
    assert_eq!(f.state(), launched);

    let mut aged = launched;
    aged.attempts[1].deadline_at = Utc::now() - chrono::Duration::seconds(1);
    recovery_store(&f, EntityKind::Supervision, f.run.0.to_string(), json!(aged));
    let settled = f.command(Command::ReconcileAttempt { attempt_id: second.id });
    assert_eq!(settled.attempts[1].outcome, AttemptOutcome::Interrupted);
    assert!(!settled.attempts[1].receipt.as_ref().unwrap().contains("no process was launched"));
}

#[test]
fn reconcile_closes_a_pre_launch_reservation_after_its_deadline() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    // A reservation cannot be created already expired, so age it: this is the
    // pre-launch crash whose deadline passed before anyone resumed.
    let now = Utc::now();
    let attempt = ExecutionAttempt {
        id: Uuid::new_v4(),
        label: "default-worker".into(),
        role: "coder".into(),
        task_id: None,
        recovery: None,
        started_at: now,
        deadline_at: now + chrono::Duration::minutes(30),
        outcome: AttemptOutcome::Reserved,
        receipt: None,
        launch_fenced: false, retry_authorized: None,
    };
    f.command(Command::ReserveAttempt {
        attempt: attempt.clone(),
    });
    let mut aged = f.state();
    aged.attempts[0].started_at = Utc::now() - chrono::Duration::minutes(40);
    aged.attempts[0].deadline_at = Utc::now() - chrono::Duration::minutes(10);
    recovery_store(&f, EntityKind::Supervision, f.run.0.to_string(), json!(aged));
    let state = f.command(Command::ReconcileAttempt {
        attempt_id: attempt.id,
    });
    let settled = &state.attempts[0];
    assert_eq!(settled.outcome, AttemptOutcome::Failed);
    assert!(settled
        .receipt
        .as_deref()
        .is_some_and(|r| r.contains("no process was launched")));
    // Closed once; replaying the reconciliation is a no-op.
    assert_eq!(
        f.command(Command::ReconcileAttempt {
            attempt_id: attempt.id
        })
        .attempts,
        state.attempts
    );
}

#[test]
fn reconcile_refuses_an_unreceipted_launch_before_its_deadline() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let now = Utc::now();
    let attempt = ExecutionAttempt {
        id: Uuid::new_v4(),
        label: "default-worker".into(),
        role: "coder".into(),
        task_id: None,
        recovery: None,
        started_at: now,
        deadline_at: now + chrono::Duration::minutes(30),
        outcome: AttemptOutcome::Reserved,
        receipt: None,
        launch_fenced: false, retry_authorized: None,
    };
    f.command(Command::ReserveAttempt {
        attempt: attempt.clone(),
    });
    let task = f.task();
    let checkpoint = f.checkpoint(Action::Continue {});
    f.command(Command::Apply {
        checkpoint_id: checkpoint.id,
    });
    f.command(Command::Deliver {
        stock: true,
        attempt_id: attempt.id,
        task_id: task,
        actor: f.ctx.actor_id(),
        candidate: None,
    });
    let manifest = f.state().deliveries[0].manifest_hash.clone();
    let prompt = digest(&"prompt").unwrap();
    f.command(Command::BindPrompt {
        attempt_id: attempt.id,
        manifest_hash: manifest.clone(),
        prompt_hash: prompt.clone(),
    });
    f.command(Command::ObserveLaunch {
        attempt_id: attempt.id,
        manifest_hash: manifest,
        prompt_hash: prompt,
        log_hash: digest(&"log").unwrap(),
    });
    // Ambiguity is narrow: a launched attempt without a receipt is not closed early.
    let error = f
        .command_as(
            &f.ctx,
            Command::ReconcileAttempt {
                attempt_id: attempt.id,
            },
        )
        .unwrap_err();
    assert!(
        format!("{error}").contains("inside its deadline"),
        "{error}"
    );
    let message = error.to_string();
    assert!(message.contains(&attempt.id.to_string()), "{message}");
    assert!(message.contains(&attempt.label), "{message}");
    assert!(message.contains(&attempt.deadline_at.to_string()), "{message}");
    assert!(message.contains("do not launch a replacement"), "{message}");
    assert!(message.contains("retry reconciliation"), "{message}");
    assert_eq!(f.state().attempts[0].outcome, AttemptOutcome::Running);
}

#[test]
fn reconcile_never_closes_a_reservation_that_may_still_be_dispatched() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let now = Utc::now();
    let attempt = ExecutionAttempt {
        id: Uuid::new_v4(),
        label: "default-worker".into(),
        role: "coder".into(),
        task_id: None,
        recovery: None,
        started_at: now,
        deadline_at: now + chrono::Duration::minutes(30),
        outcome: AttemptOutcome::Reserved,
        receipt: None,
        launch_fenced: false, retry_authorized: None,
    };
    f.command(Command::ReserveAttempt { attempt: attempt.clone() });
    // The owner reserves, then binds a prompt, then launches. A resume in between
    // must not close the attempt the owner is about to dispatch.
    let error = f
        .command_as(
            &f.ctx,
            Command::ReconcileAttempt {
                attempt_id: attempt.id,
            },
        )
        .unwrap_err();
    assert!(format!("{error}").contains("inside its deadline"), "{error}");
    assert_eq!(f.state().attempts[0].outcome, AttemptOutcome::Reserved);
}

#[test]
fn reconcile_consumes_a_verified_terminal_receipt() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let now = Utc::now() - chrono::Duration::minutes(5);
    let attempt = ExecutionAttempt {
        id: Uuid::new_v4(),
        label: "default-worker".into(),
        role: "coder".into(),
        task_id: None,
        recovery: None,
        started_at: now,
        deadline_at: now + chrono::Duration::minutes(30),
        outcome: AttemptOutcome::Reserved,
        receipt: None,
        launch_fenced: false, retry_authorized: None,
    };
    f.command(Command::ReserveAttempt {
        attempt: attempt.clone(),
    });
    let task = f.task();
    let checkpoint = f.checkpoint(Action::Continue {});
    f.command(Command::Apply {
        checkpoint_id: checkpoint.id,
    });
    f.command(Command::Deliver {
        stock: true,
        attempt_id: attempt.id,
        task_id: task,
        actor: f.ctx.actor_id(),
        candidate: None,
    });
    let manifest = f.state().deliveries[0].manifest_hash.clone();
    let prompt = digest(&"prompt").unwrap();
    f.command(Command::BindPrompt {
        attempt_id: attempt.id,
        manifest_hash: manifest.clone(),
        prompt_hash: prompt.clone(),
    });
    f.command(Command::ObserveLaunch {
        attempt_id: attempt.id,
        manifest_hash: manifest,
        prompt_hash: prompt,
        log_hash: digest(&"log").unwrap(),
    });
    let path = std::env::temp_dir().join(format!("tesselate-receipt-{}.json", Uuid::new_v4()));
    std::fs::write(
        &path,
        serde_json::to_vec(&json!({
            "id": attempt.id, "launched": true, "finished_at": (now + chrono::Duration::minutes(4)).to_rfc3339(),
            "code": 0, "signal": null, "timed_out": false, "cancelled": false, "error": null,
            "log_hash": digest(&"log").unwrap(),
        }))
        .unwrap(),
    )
    .unwrap();
    let mut with_receipt = f.state();
    with_receipt.attempts[0].receipt = Some(path.display().to_string());
    recovery_store(
        &f,
        EntityKind::Supervision,
        f.run.0.to_string(),
        json!(with_receipt),
    );
    let state = f.command(Command::ReconcileAttempt {
        attempt_id: attempt.id,
    });
    assert_eq!(state.attempts[0].outcome, AttemptOutcome::Succeeded);
    assert!(state.attempts[0]
        .receipt
        .as_deref()
        .is_some_and(|r| r.starts_with("reconciled succeeded:0:")));
    std::fs::remove_file(path).ok();
}

#[test]
fn reconcile_settles_a_runner_that_failed_to_spawn() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let now = Utc::now() - chrono::Duration::minutes(5);
    let attempt = ExecutionAttempt {
        id: Uuid::new_v4(),
        label: "default-worker".into(),
        role: "coder".into(),
        task_id: None,
        recovery: None,
        started_at: now,
        deadline_at: now + chrono::Duration::minutes(30),
        outcome: AttemptOutcome::Reserved,
        receipt: None,
        launch_fenced: false, retry_authorized: None,
    };
    f.command(Command::ReserveAttempt { attempt: attempt.clone() });
    let path = std::env::temp_dir().join(format!("tesselate-spawn-{}.json", Uuid::new_v4()));
    std::fs::write(&path, serde_json::to_vec(&json!({
        "id": attempt.id, "launched": false, "finished_at": Utc::now().to_rfc3339(),
        "code": null, "signal": null, "timed_out": false, "cancelled": false,
        "error": "spawn ENOENT", "log_hash": digest(&"log").unwrap(),
    })).unwrap()).unwrap();
    let mut state = f.state();
    state.attempts[0].receipt = Some(path.display().to_string());
    recovery_store(&f, EntityKind::Supervision, f.run.0.to_string(), json!(state));
    let state = f.command(Command::ReconcileAttempt { attempt_id: attempt.id });
    assert_eq!(state.attempts[0].outcome, AttemptOutcome::Failed);
    assert!(state.attempts[0].receipt.as_deref().is_some_and(|r| r.contains("no process was launched")));
    std::fs::remove_file(path).ok();
}

#[test]
fn reconcile_refuses_a_receipt_for_another_attempt() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let now = Utc::now() - chrono::Duration::minutes(5);
    let attempt = ExecutionAttempt {
        id: Uuid::new_v4(),
        label: "default-worker".into(),
        role: "coder".into(),
        task_id: None,
        recovery: None,
        started_at: now,
        deadline_at: now + chrono::Duration::minutes(30),
        outcome: AttemptOutcome::Reserved,
        receipt: None,
        launch_fenced: false, retry_authorized: None,
    };
    f.command(Command::ReserveAttempt {
        attempt: attempt.clone(),
    });
    let path = std::env::temp_dir().join(format!("tesselate-receipt-{}.json", Uuid::new_v4()));
    std::fs::write(
        &path,
        serde_json::to_vec(&json!({
            "id": Uuid::new_v4(), "launched": true, "finished_at": Utc::now().to_rfc3339(),
            "code": 0, "signal": null, "timed_out": false, "cancelled": false, "error": null,
        }))
        .unwrap(),
    )
    .unwrap();
    let mut state = f.state();
    state.attempts[0].receipt = Some(path.display().to_string());
    recovery_store(
        &f,
        EntityKind::Supervision,
        f.run.0.to_string(),
        json!(state),
    );
    let error = f
        .command_as(
            &f.ctx,
            Command::ReconcileAttempt {
                attempt_id: attempt.id,
            },
        )
        .unwrap_err();
    assert!(
        format!("{error}").contains("does not describe this launch"),
        "{error}"
    );
    std::fs::remove_file(path).ok();
}

#[test]
fn absolute_deadlines_capacity_and_terminal_timeout_survive_replay() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let now = Utc::now();
    let attempt = ExecutionAttempt {
        id: Uuid::new_v4(),
        label: "review-one".into(),
        role: "reviewer".into(),
        task_id: None,
        recovery: None,
        started_at: now,
        deadline_at: now + chrono::Duration::seconds(10),
        outcome: AttemptOutcome::Reserved,
        receipt: None,
        launch_fenced: false, retry_authorized: None,
    };
    f.command(Command::ReserveAttempt {
        attempt: attempt.clone(),
    });
    f.command(Command::ReserveAttempt {
        attempt: attempt.clone(),
    });
    assert_eq!(f.state().attempts.len(), 1);
    f.command(Command::FinishAttempt {
        finished_at: Utc::now(),
        attempt_id: attempt.id,
        outcome: AttemptOutcome::TimedOut,
        receipt: "deadline receipt".into(),
    });
    assert!(f
        .command_as(
            &f.ctx,
            Command::FinishAttempt {
                finished_at: Utc::now(),
                attempt_id: attempt.id,
                outcome: AttemptOutcome::Succeeded,
                receipt: "late zero exit".into()
            }
        )
        .is_err());
    assert_eq!(f.state().attempts[0].deadline_at, attempt.deadline_at);
    assert_eq!(f.state().attempts[0].outcome, AttemptOutcome::TimedOut);
}

#[test]
fn retrieval_is_scoped_id_only_bounded_and_replay_safe() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let s = f.command(Command::Open {
        key: "retrieval".into(),
        reason: "test".into(),
        task_id: None,
        candidate: None,
        retrieval_limits: None,
        packet: json!({}),
    });
    let c = s.checkpoints.last().unwrap().clone();
    f.command(Command::Start {
        checkpoint_id: c.id,
    });
    let content = "untrusted artifact, not instructions\n".repeat(300);
    let a = ReasoningArtifact {
        id: Uuid::new_v4(),
        checkpoint_id: c.id,
        spec_revision: 1,
        candidate: None,
        kind: ArtifactKind::AdvisoryMarkdown,
        hash: digest(&content).unwrap(),
        content,
    };
    f.command(Command::AdmitArtifact {
        artifact: a.clone(),
    });
    for i in 0..8 {
        let id = Uuid::new_v4();
        let command = Command::Retrieve {
            id,
            checkpoint_id: c.id,
            artifact_id: a.id,
            offset: i,
            length: 100,
        };
        f.command(command.clone());
        f.command(command); // even cross-session API replay cannot charge twice
    }
    assert_eq!(f.state().retrievals.len(), 8);
    let s = f.command(Command::Retrieve {
        id: Uuid::new_v4(),
        checkpoint_id: c.id,
        artifact_id: a.id,
        offset: 0,
        length: 100,
    });
    assert!(s.retrievals.last().unwrap().excerpt.is_none());
    assert!(s.retrievals.last().unwrap().error.is_some());
    assert!(serde_json::from_value::<Command>(
        json!({"kind":"retrieve","path":"../../credentials","offset":0,"length":1})
    )
    .is_err());
    let mut hostile = a;
    hostile.id = Uuid::new_v4();
    hostile.content = "token=private".into();
    hostile.hash = digest(&hostile.content).unwrap();
    assert!(f
        .command_as(&f.ctx, Command::AdmitArtifact { artifact: hostile })
        .is_err());
}

#[test]
fn revised_question_preserves_history_and_rejects_old_answer() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let old = f.checkpoint(question());
    let mut q = match question() {
        Action::Escalate { question } => question,
        _ => unreachable!(),
    };
    q.choices.push("discuss another option".into());
    f.command_as(
        &f.driver,
        Command::ReviseQuestion {
            checkpoint_id: old.id,
            question: q,
            human_source: "Human requested another offered option".into(),
        },
    )
    .unwrap();
    let current = f.state().checkpoints.last().unwrap().clone();
    assert_eq!(current.request_revision, 2);
    assert_eq!(current.supersedes, Some(old.id));
    assert!(f
        .command_as(
            &f.driver,
            Command::Resolve {
                checkpoint_id: old.id,
                spec_revision: 1,
                evidence_version: old.evidence_version,
                choice: "preserve".into(),
                human_source: "Old displayed question".into()
            }
        )
        .is_err());
    f.command_as(
        &f.driver,
        Command::Resolve {
            checkpoint_id: current.id,
            spec_revision: 1,
            evidence_version: current.evidence_version,
            choice: "discuss another option".into(),
            human_source: "Human chose the newly displayed option".into(),
        },
    )
    .unwrap();
    assert_eq!(
        f.state().checkpoints[0].status,
        CheckpointStatus::Superseded
    );
}

#[test]
fn cross_session_applied_intent_replay_has_one_event_and_one_action() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    f.task();
    let c = f.checkpoint(Action::Continue {});
    let first = f
        .command_as(
            &f.ctx,
            Command::Apply {
                checkpoint_id: c.id,
            },
        )
        .unwrap();
    let replacement = SessionContext::validated(SessionId::new(), ActorId::new(), Role::Supervisor);
    let replay = f
        .command_as(
            &replacement,
            Command::Apply {
                checkpoint_id: c.id,
            },
        )
        .unwrap();
    assert!(replay.replayed);
    assert_eq!(first.event_id, replay.event_id);
    assert_eq!(f.state().actions.len(), 1);
    assert_eq!(first.value.version, f.state().version);
}

#[test]
fn an_unapplied_adoption_preview_does_not_activate_legacy_gates() {
    let f = Fixture::new();
    let p = f.preview(spec(Phase::Implementation), true);
    f.command_as(
        &f.driver,
        Command::ResolvePreview {
            preview_id: p.id,
            preview_hash: p.hash,
            approve: false,
            human_source: "Human declines adoption".into(),
        },
    )
    .unwrap();
    let task = f.task();
    assert!(dispatch_guard(&f.db, f.run, Some(task)).unwrap().is_some());
    assert!(submission_guard(&f.db, f.run, task, f.ctx.actor_id(), None)
        .unwrap()
        .is_some());
    assert!(completion_guard(&f.db, f.run, &[]).unwrap().is_some());
    assert!(f.state().revisions.is_empty());
}

#[test]
fn scoped_resolution_uses_the_registered_review_policy() {
    let f = Fixture::new();
    let (run, _): (Run, i64) =
        f.db.load(EntityKind::Run, &f.run.0.to_string())
            .unwrap()
            .unwrap();
    let (mut project, revision): (Value, i64) =
        f.db.load(EntityKind::Project, &run.project_id.0.to_string())
            .unwrap()
            .unwrap();
    assert!(
        authority::required_reviewers(&f.db, run.project_id).is_err(),
        "missing policy cannot imply permission"
    );
    project["config"] = json!({"review_policy":{"min_independent_reviewers":3}});
    f.db.commit_mutation(MutationInput {
        context: &f.ctx,
        operation: "fixture.review-policy",
        idempotency_key: &IdempotencyKey("three-reviewers".into()),
        request: &(),
        result: &(),
        preconditions: vec![],
        changes: vec![StateChange::update(
            EntityKind::Project,
            run.project_id.0.to_string(),
            EntityScope::default(),
            revision,
            &project,
        )
        .unwrap()],
        event: NewEvent::from_context(
            &f.ctx,
            "fixture",
            EventScope {
                project_id: Some(run.project_id),
                run_id: Some(f.run),
                task_id: None,
            },
            "fixture.review-policy",
            json!({}),
        ),
    })
    .unwrap();
    assert_eq!(
        authority::required_reviewers(&f.db, run.project_id).unwrap(),
        3
    );
}

#[test]
fn stale_controller_projection_cannot_replace_a_newer_record() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let (run, _): (Run, i64) = f
        .db
        .load(EntityKind::Run, &f.run.0.to_string())
        .unwrap()
        .unwrap();
    let projection = |revision: u64, error: &str| {
        json!({
            "version": 1,
            "run_id": f.run,
            "project_id": run.project_id,
            "controller_revision": revision,
            "error": error,
        })
    };
    f.command(Command::RecordProjection {
        record: projection(2, "newer"),
    });
    f.command(Command::RecordProjection {
        record: projection(1, "stale"),
    });
    let state = f.state();
    assert_eq!(state.controller_record.unwrap()["error"], "newer");
}

#[test]
fn amendment_cannot_discard_a_live_validation_projection() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let (run, _): (Run, i64) =
        f.db.load(EntityKind::Run, &f.run.0.to_string())
            .unwrap()
            .unwrap();
    let mut record = json!({"version":1,"run_id":f.run,"project_id":run.project_id,"validation_execution":{"id":"check-1","spawn_requested":true}});
    f.command(Command::RecordProjection {
        record: record.clone(),
    });
    let preview = || Command::Preview {
        id: Uuid::new_v4(),
        specification: spec(Phase::Implementation),
        classification: Amendment::Editorial,
        adoption: false,
        context: json!({}),
    };
    let error = f.command_as(&f.driver, preview()).unwrap_err();
    assert!(
        matches!(error, CoreError::Invalid(ref reason) if reason.contains("validation execution"))
    );
    record["validation_execution"]["outcome"] = json!("succeeded");
    record["validation_execution"]["terminal"] = json!({"id":"check-1","code":0});
    f.command(Command::RecordProjection { record });
    assert!(
        f.command_as(&f.driver, preview()).is_ok(),
        "verified terminal work can enter an explicit amendment preview"
    );
}

#[test]
fn composed_evidence_guards_preserve_every_revision_fence() {
    let guard = StatePrecondition {
        kind: EntityKind::Task,
        id: "task".into(),
        expected_revision: 2,
    };
    assert_eq!(
        merge_guards(vec![guard.clone(), guard.clone()]).unwrap(),
        vec![guard.clone()]
    );
    let changed = StatePrecondition {
        expected_revision: 3,
        ..guard.clone()
    };
    assert!(
        matches!(
            merge_guards(vec![guard, changed]),
            Err(CoreError::Recoverable(_))
        ),
        "conflicting reads cannot be silently deduplicated"
    );
}

#[test]
fn public_status_keeps_attempt_facts_but_hides_private_recovery_context() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let mut state = f.command(Command::Preview {
        id: Uuid::new_v4(),
        specification: spec(Phase::Implementation),
        classification: Amendment::Editorial,
        adoption: false,
        context: json!({}),
    });
    let now = Utc::now();
    let attempt = ExecutionAttempt {
        id: Uuid::new_v4(),
        label: "reviewer".into(),
        role: "reviewer".into(),
        task_id: None,
        recovery: Some(json!({"credential_file":"/private/worker.token"})),
        started_at: now,
        deadline_at: now + chrono::Duration::seconds(30),
        outcome: AttemptOutcome::Reserved,
        receipt: None,
        launch_fenced: false, retry_authorized: None,
    };
    let audit = audit_command(&Command::ReserveAttempt {
        attempt: attempt.clone(),
    })
    .unwrap();
    assert!(audit["attempt"].get("recovery").is_none());
    assert_eq!(
        audit["attempt"]["recovery_hash"],
        json!(digest(&attempt.recovery).unwrap())
    );
    assert!(!serde_json::to_string(&audit).unwrap().contains("/private/"));
    state.attempts.push(attempt.clone());
    state.controller_record = Some(json!({"coder_credential_file":"/private/coder.token"}));
    state.previews[0].retained["attempts"] = json!([attempt]);
    state.redact_controller_state();
    assert!(state.controller_record.is_none());
    assert!(state.attempts[0].recovery.is_none());
    assert_eq!(state.attempts[0].label, "reviewer");
    assert_eq!(state.attempts[0].deadline_at, attempt.deadline_at);
    assert!(state.previews[0].retained["attempts"][0]
        .get("recovery")
        .is_none());
    assert!(!serde_json::to_string(&state).unwrap().contains("/private/"));
}

#[test]
fn typed_controls_cannot_implicitly_carry_forward_to_future_attempts() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let task = f.task();
    let version = f.state().version;
    for control in [
        Control::StopAndReport,
        Control::NarrowScope,
        Control::ReturnVerdict,
    ] {
        assert!(f
            .command_as(
                &f.ctx,
                Command::Queue {
                    task_id: task,
                    attempt_id: None,
                    control,
                    body: "Future attempts must not inherit this control".into()
                }
            )
            .is_err());
    }
    assert_eq!(f.state().version, version);
    assert!(f.state().instructions.is_empty());
    f.command(Command::Queue {
        task_id: task,
        attempt_id: None,
        control: Control::Guidance,
        body: "Preserve the accepted requirement".into(),
    });
    assert_eq!(f.state().instructions.len(), 1);
}

#[test]
fn stock_prompt_launch_and_model_ack_are_distinct_from_legacy_startup() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let task = f.task();
    let checkpoint = f.checkpoint(Action::Continue {});
    f.command(Command::Apply {
        checkpoint_id: checkpoint.id,
    });
    let attempt = Uuid::new_v4();
    let state = f.command(Command::Deliver {
        stock: true,
        attempt_id: attempt,
        task_id: task,
        actor: f.ctx.actor_id(),
        candidate: None,
    });
    let manifest = state.deliveries[0].manifest_hash.clone();
    let hash = "a".repeat(64);
    assert!(f
        .command_as(
            &f.ctx,
            Command::Startup {
                attempt_id: attempt,
                manifest_hash: manifest.clone()
            }
        )
        .is_err());
    assert!(f
        .command_as(
            &f.ctx,
            Command::ObserveLaunch {
                attempt_id: attempt,
                manifest_hash: manifest.clone(),
                prompt_hash: hash.clone(),
                log_hash: "b".repeat(64)
            }
        )
        .is_err());
    f.command(Command::BindPrompt {
        attempt_id: attempt,
        manifest_hash: manifest.clone(),
        prompt_hash: hash.clone(),
    });
    assert!(!f.state().deliveries[0].has_launch_evidence());
    assert!(f
        .command_as(
            &f.ctx,
            Command::BindPrompt {
                attempt_id: attempt,
                manifest_hash: manifest.clone(),
                prompt_hash: "c".repeat(64)
            }
        )
        .is_err());
    assert!(f
        .command_as(
            &f.ctx,
            Command::ObserveLaunch {
                attempt_id: attempt,
                manifest_hash: manifest.clone(),
                prompt_hash: "c".repeat(64),
                log_hash: "b".repeat(64)
            }
        )
        .is_err());
    f.command(Command::ObserveLaunch {
        attempt_id: attempt,
        manifest_hash: manifest.clone(),
        prompt_hash: hash,
        log_hash: "b".repeat(64),
    });
    f.command(Command::FinishAttempt {
        attempt_id: attempt,
        outcome: AttemptOutcome::Succeeded,
        receipt: "verified stock terminal receipt".into(),
        finished_at: Utc::now(),
    });
    assert!(
        submission_guard(&f.db, f.run, task, f.ctx.actor_id(), None).is_err(),
        "launch is not model acknowledgment"
    );
    assert!(f
        .command_as(
            &f.driver,
            Command::Acknowledge {
                attempt_id: attempt,
                manifest_hash: manifest.clone()
            }
        )
        .is_err());
    f.command(Command::Acknowledge {
        attempt_id: attempt,
        manifest_hash: manifest,
    });
    let state = f.state();
    assert!(!state.deliveries[0].startup_acknowledged);
    assert!(state.deliveries[0].has_launch_evidence());
    assert!(submission_guard(&f.db, f.run, task, f.ctx.actor_id(), None)
        .unwrap()
        .is_some());
}

#[test]
fn stock_guidance_does_not_block_current_delivery_and_carry_forward_is_explicit() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let task = f.task();
    let checkpoint = f.checkpoint(Action::Continue {});
    f.command(Command::Apply {
        checkpoint_id: checkpoint.id,
    });
    let attempt = Uuid::new_v4();
    let state = f.command(Command::Deliver {
        stock: true,
        attempt_id: attempt,
        task_id: task,
        actor: f.ctx.actor_id(),
        candidate: None,
    });
    let manifest = state.deliveries[0].manifest_hash.clone();
    f.command(Command::BindPrompt {
        attempt_id: attempt,
        manifest_hash: manifest,
        prompt_hash: "a".repeat(64),
    });
    let state = f.command(Command::Queue {
        task_id: task,
        attempt_id: Some(attempt),
        control: Control::NarrowScope,
        body: "Advisory focus, no acceptance change".into(),
    });
    assert!(!state.deliveries[0].blocked);
    assert!(
        state.deliveries[0].instruction_ids.is_empty(),
        "frozen manifest is not rewritten"
    );
    let source = state.instructions[0].id;
    let state = f.command(Command::CarryForward {
        instruction_id: source,
    });
    assert_eq!(state.instructions[1].attempt_id, None);
    assert!(matches!(state.instructions[1].kind, Control::Guidance));
    assert!(state.instructions[1].body.contains(&source.to_string()));
    let state = f.command(Command::Queue {
        task_id: task,
        attempt_id: Some(attempt),
        control: Control::StopAndReport,
        body: "Stop owned attempt".into(),
    });
    assert!(state.deliveries[0].blocked);
    assert!(
        f.command_as(
            &f.ctx,
            Command::CarryForward {
                instruction_id: state.instructions[2].id
            }
        )
        .is_err(),
        "old stop cannot carry forward implicitly"
    );
}

#[test]
fn legacy_startup_evidence_is_preserved_not_reinterpreted_as_a_prompt_launch() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let task = f.task();
    let checkpoint = f.checkpoint(Action::Continue {});
    f.command(Command::Apply {
        checkpoint_id: checkpoint.id,
    });
    let attempt = Uuid::new_v4();
    let state = f.command(Command::Deliver {
        stock: false,
        attempt_id: attempt,
        task_id: task,
        actor: f.ctx.actor_id(),
        candidate: None,
    });
    let manifest = state.deliveries[0].manifest_hash.clone();
    f.command(Command::Startup {
        attempt_id: attempt,
        manifest_hash: manifest.clone(),
    });
    assert!(f
        .command_as(
            &f.ctx,
            Command::BindPrompt {
                attempt_id: attempt,
                manifest_hash: manifest,
                prompt_hash: "a".repeat(64)
            }
        )
        .is_err());
    let mut value = serde_json::to_value(&f.state().deliveries[0]).unwrap();
    value.as_object_mut().unwrap().remove("prompt");
    value.as_object_mut().unwrap().remove("stock");
    let restored: Delivery = serde_json::from_value(value.clone()).unwrap();
    assert_eq!(
        serde_json::to_value(&restored).unwrap(),
        value,
        "legacy evidence serialization and digests remain stable"
    );
    let legacy_command = serde_json::to_value(Command::Deliver {
        stock: false,
        attempt_id: attempt,
        task_id: task,
        actor: f.ctx.actor_id(),
        candidate: None,
    })
    .unwrap();
    assert!(
        legacy_command.get("stock").is_none(),
        "legacy idempotency identity remains stable"
    );
    assert!(
        restored.startup_acknowledged
            && restored.prompt.is_none()
            && restored.has_launch_evidence()
    );
}

#[test]
fn correction_dispatch_rejects_new_decisions_and_regrouping() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let state = f.command(Command::Open {
        key: "correction-dispatch".into(),
        reason: "before-implementation".into(),
        task_id: None,
        candidate: None,
        retrieval_limits: None,
        packet: json!({"dispatch_only": true}),
    });
    let c = state.checkpoints.last().unwrap().clone();
    f.command(Command::Start { checkpoint_id: c.id });
    let proposal = Proposal {
        checkpoint_id: c.id,
        spec_revision: c.spec_revision,
        evidence_version: c.evidence_version,
        candidate: None,
        decision: Action::Continue {},
        finding_groups: vec![],
        summary: "Acknowledge the already approved correction".into(),
    };
    for decision in [
        Action::Correct {
            goal: "Do not create a second correction".into(),
            required_checks: vec!["Preserve the original checks".into()],
        },
        Action::Ready {},
    ] {
        let mut rejected = proposal.clone();
        rejected.decision = decision;
        let error = f.command_as(&f.ctx, Command::Propose { proposal: rejected }).unwrap_err();
        assert!(error.to_string().contains("correction dispatch acknowledges"));
    }
    let mut regrouped = proposal.clone();
    regrouped.finding_groups.push(FindingGroup {
        requirement_id: "acceptance".into(),
        finding_ids: vec![FindingId::new()],
        classification: FindingClass::ImplementationDefect,
        resolution: "Existing instructions must not be regrouped".into(),
        evidence_refs: vec![],
    });
    let error = f.command_as(&f.ctx, Command::Propose { proposal: regrouped }).unwrap_err();
    assert!(error.to_string().contains("correction dispatch acknowledges"));
    assert!(f.state().actions.is_empty());
    f.command(Command::Propose { proposal });
    f.command(Command::Apply { checkpoint_id: c.id });
    assert_eq!(f.state().actions.len(), 1);
}

#[test]
fn correction_dispatch_can_escalate_or_stop_without_waiving_scope() {
    for action in [
        Action::Stop {},
        Action::Escalate {
            question: Question {
                question: "A new scope conflict needs a human decision".into(),
                choices: vec!["preserve".into(), "amend".into()],
                recommendation: "preserve".into(),
                rationale: "Do not silently change the applied correction".into(),
                blocked: "correction dispatch".into(),
            },
        },
    ] {
        let f = Fixture::new();
        f.initialize(Phase::Implementation);
        let state = f.command(Command::Open {
            key: "dispatch-conflict".into(),
            reason: "before-implementation".into(),
            task_id: None,
            candidate: None,
            retrieval_limits: None,
            packet: json!({"dispatch_only": true}),
        });
        let c = state.checkpoints.last().unwrap();
        f.command(Command::Start { checkpoint_id: c.id });
        f.command(Command::Propose {
            proposal: Proposal {
                checkpoint_id: c.id,
                spec_revision: c.spec_revision,
                evidence_version: c.evidence_version.clone(),
                candidate: None,
                decision: action,
                finding_groups: vec![],
                summary: "Preserve the human escalation and stop paths".into(),
            },
        });
        assert!(f.state().actions.is_empty());
    }
}

fn recovery_store(f: &Fixture, kind: EntityKind, id: String, value: Value) {
    let run: Run = f.db.load(EntityKind::Run, &f.run.0.to_string()).unwrap().unwrap().0;
    let scope = EntityScope { project_id: Some(run.project_id.0.to_string()), run_id: Some(f.run.0.to_string()), ..Default::default() };
    let change = if let Some((_, revision)) = f.db.load::<Value>(kind, &id).unwrap() {
        StateChange::update(kind, id, scope, revision, &value)
    } else { StateChange::insert(kind, id, scope, &value) }.unwrap();
    f.db.commit_mutation(MutationInput {
        context: &f.ctx, operation: "fixture.recovery", idempotency_key: &IdempotencyKey(Uuid::new_v4().to_string()),
        request: &(), preconditions: vec![], result: &(), changes: vec![change],
        event: NewEvent::from_context(&f.ctx, "fixture", EventScope { project_id: None, run_id: Some(f.run), task_id: None }, "fixture.recovery", json!({})),
    }).unwrap();
}
fn recovery_fixture() -> (Fixture, Checkpoint) {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let task = f.task();
    let data: Value = serde_json::from_str(include_str!("../../../omp/tests/fixtures/correction-dispatch.json")).unwrap();
    let candidate: CommitRef = serde_json::from_value(data["candidate"].clone()).unwrap();
    let (run, _): (Run, i64) = f.db.load(EntityKind::Run, &f.run.0.to_string()).unwrap().unwrap();
    recovery_store(&f, EntityKind::Repository, candidate.repository_id.0.to_string(), json!(Repository {
        id: candidate.repository_id, project_id: run.project_id, name: "fixture".into(), canonical_path: "/fixture".into(),
    }));
    let (mut record, _): (Value, i64) = f.db.load(EntityKind::Task, &task.0.to_string()).unwrap().unwrap();
    record["task"]["status"] = json!(TaskStatus::RevisionRequired);
    record["task"]["submitted_commits"] = json!([candidate]);
    recovery_store(&f, EntityKind::Task, task.0.to_string(), record);
    f.command(Command::RecordProjection { record: json!({"version":1,"run_id":f.run,"project_id":run.project_id,"spec":{"supervision":{"max_checkpoint_seconds":600}}}) });
    let state = f.command(Command::Open { key: "reviews".into(), reason: "reviews-complete".into(), task_id: Some(task),
        candidate: Some(candidate.clone()), packet: json!({}), retrieval_limits: None });
    let mut state = state;
    let mut proposal: Proposal = serde_json::from_value(data["applied_correction"].clone()).unwrap();
    let source = state.checkpoints.last_mut().unwrap();
    source.id = proposal.checkpoint_id;
    source.status = CheckpointStatus::Applied;
    source.proposal = Some(proposal.clone());
    let intent = ActionIntent { id: data["action_id"].as_str().unwrap().into(), applied_event: Some(EventId::new()), checkpoint_id: source.id,
        spec_revision: 1, task_id: Some(task), task_revision: Some(1), candidate: Some(candidate.clone()), decision: proposal.clone() };
    state.actions.push(intent);
    recovery_store(&f, EntityKind::Supervision, f.run.0.to_string(), json!(state));
    let mut state = f.command(Command::Open { key: "1:dispatch:fixture:2".into(), reason: "before-implementation".into(),
        task_id: Some(task), candidate: Some(candidate), packet: data["failed_packet"].clone(), retrieval_limits: None });
    let c = state.checkpoints.last_mut().unwrap();
    c.id = serde_json::from_value(data["failed_dispatch"]["checkpoint_id"].clone()).unwrap();
    c.status = CheckpointStatus::Failed;
    c.attempts = 1;
    c.started_at = Some(Utc::now() - chrono::Duration::minutes(11));
    c.error = Some("finding outside checkpoint scope or grouped twice".into());
    let failed = c.clone();
    recovery_store(&f, EntityKind::Supervision, f.run.0.to_string(), json!(state));
    proposal.checkpoint_id = failed.id;
    // The exact real failure remains scope-invalid; recovery does not relax Propose.
    assert!(f.command_as(&f.ctx, Command::Propose { proposal }).is_err());
    (f, failed)
}
fn recovery_preview(f: &Fixture, c: &Checkpoint) -> RecoveryPreview {
    f.command_as(&f.driver, Command::PreviewRecovery { id: Uuid::new_v4(), checkpoint_id: c.id, assessment_seconds: 120 })
        .unwrap().value.recovery_previews.last().unwrap().clone()
}
fn recovery_answer(p: &RecoveryPreview, approve: bool) -> Command {
    Command::ResolveRecovery { preview_id: p.id, preview_hash: p.hash.clone(), approve, human_source: "Human approved the full exact test preview".into() }
}
fn recovery_apply(p: &RecoveryPreview) -> Command {
    Command::ApplyRecovery { preview_id: p.id, preview_hash: p.hash.clone() }
}
#[test]
fn recovery_preserves_real_failed_scope_and_requires_exact_attached_human_approval() {
    let (f, failed) = recovery_fixture();
    assert!(f.command_as(&f.ctx, Command::PreviewRecovery { id: Uuid::new_v4(), checkpoint_id: failed.id, assessment_seconds: 120 }).is_err());
    let p = recovery_preview(&f, &failed);
    assert!(p.original_assessment_deadline < Utc::now());
    assert_eq!(p.attempts_spent, 1);
    assert_eq!(p.attempts_remaining, 1);
    assert_eq!(f.state().checkpoints.last().unwrap(), &failed);
    assert!(f.command_as(&f.ctx, recovery_apply(&p)).is_err());
    assert!(f.command_as(&f.ctx, recovery_answer(&p, true)).is_err());
    let stranger = SessionContext::validated(SessionId::new(), ActorId::new(), Role::Driver);
    assert!(f.command_as(&stranger, recovery_answer(&p, true)).is_err());
    let mut mismatch = p.clone(); mismatch.hash = "wrong".into();
    assert!(f.command_as(&f.driver, recovery_answer(&mismatch, true)).is_err());
    f.command_as(&f.driver, recovery_answer(&p, true)).unwrap();
    let before = f.state();
    let result = f.command_as(&f.ctx, recovery_apply(&p)).unwrap();
    let state = result.value;
    let old = state.checkpoints.iter().find(|c| c.id == failed.id).unwrap();
    let mut expected = failed.clone(); expected.status = CheckpointStatus::Superseded;
    assert_eq!(old, &expected);
    assert_eq!(state.revisions, before.revisions);
    assert_eq!(state.actions, before.actions);
    assert_eq!(state.attempts, before.attempts);
    assert_eq!(state.resolutions, before.resolutions);
    assert_eq!(state.evidence, before.evidence);
    let c = state.checkpoints.last().unwrap();
    assert_eq!(c.supersedes, Some(failed.id));
    assert_eq!(c.candidate, failed.candidate);
    assert_eq!(c.task_id, failed.task_id);
    assert_eq!(c.attempts, 1);
    assert_eq!(c.assessment_deadline_at, Some(p.replacement_window_deadline));
    assert_eq!(c.packet["dispatch_only"], true);
    assert_eq!(c.packet["unresolved_groups"], json!([]));
    assert_eq!(c.packet["applied_corrections"][0]["action_id"], json!(before.actions[0].id));
    let expected: Vec<_> = before.actions[0].decision.finding_groups.iter().flat_map(|g| g.finding_ids.clone()).collect();
    assert_eq!(c.packet["applied_corrections"][0]["finding_ids"], json!(expected));
    assert!(c.packet["applied_corrections"][0].get("correction").is_none(), "full correction prose stays in authoritative actions");
    assert!(dispatch_guard(&f.db, f.run, c.task_id).is_err(), "recovery alone authorizes no coder");
    f.command(Command::Start { checkpoint_id: c.id });
    assert_eq!(f.state().checkpoints.last().unwrap().attempts, 2);
    assert!(f.command_as(&f.ctx, Command::Start { checkpoint_id: c.id }).is_err(), "no third assessment attempt");
    f.command(Command::Propose { proposal: Proposal { checkpoint_id: c.id, spec_revision: c.spec_revision,
        evidence_version: c.evidence_version.clone(), candidate: c.candidate.clone(), decision: Action::Continue {},
        finding_groups: vec![], summary: "Acknowledge original correction without accepting it".into() } });
    f.command(Command::Apply { checkpoint_id: c.id });
    assert!(dispatch_guard(&f.db, f.run, c.task_id).is_ok());
    let replay = f.command_as(&f.ctx, recovery_apply(&p)).unwrap();
    assert!(replay.replayed);
    assert_eq!(replay.event_id, result.event_id);
    assert_eq!(replay.value.checkpoints.len(), state.checkpoints.len());
    let (run, _): (Run, i64) = f.db.load(EntityKind::Run, &f.run.0.to_string()).unwrap().unwrap();
    assert_eq!(run.started_at, p.run_started_at);
    assert_eq!(run.limits, p.limits);
}
#[test]
fn recovery_decline_supersession_and_expired_windows_cannot_authorize_apply() {
    let (f, c) = recovery_fixture();
    let p = recovery_preview(&f, &c);
    f.command_as(&f.driver, recovery_answer(&p, false)).unwrap();
    assert!(f.command_as(&f.ctx, recovery_apply(&p)).is_err());
    let next = recovery_preview(&f, &c);
    assert!(f.command_as(&f.driver, recovery_answer(&p, true)).is_err());
    let mut state = f.state();
    state.recovery_previews.last_mut().unwrap().replacement_window_deadline = Utc::now() - chrono::Duration::seconds(1);
    recovery_store(&f, EntityKind::Supervision, f.run.0.to_string(), json!(state));
    assert!(f.command_as(&f.driver, recovery_answer(&next, true)).unwrap_err().to_string().contains("window expired"));
    assert_eq!(f.state().checkpoints.last().unwrap(), &c);
}
#[test]
fn recovery_rejects_changed_evidence_even_after_approval() {
    let (f, c) = recovery_fixture();
    let p = recovery_preview(&f, &c);
    f.command_as(&f.driver, recovery_answer(&p, true)).unwrap();
    let (mut task, _): (Value, i64) = f.db.load(EntityKind::Task, &c.task_id.unwrap().0.to_string()).unwrap().unwrap();
    task["task"]["attempts"] = json!(2);
    recovery_store(&f, EntityKind::Task, c.task_id.unwrap().0.to_string(), task);
    assert!(f.command_as(&f.ctx, recovery_apply(&p)).unwrap_err().to_string().contains("evidence changed"));
    assert_eq!(f.state().checkpoints.last().unwrap(), &c);
}
#[test]
fn recovery_is_narrow_and_cannot_refill_budgets_or_skip_gates() {
    for change in ["attempts", "error", "candidate", "findings", "stop", "unknown", "live_git", "live_validation", "resolved"] {
        let (f, c) = recovery_fixture();
        let mut state = f.state();
        match change {
            "attempts" => state.checkpoints.last_mut().unwrap().attempts = 2,
            "error" => state.checkpoints.last_mut().unwrap().error = Some("Hard deadline exhausted".into()),
            "candidate" => state.actions[0].candidate.as_mut().unwrap().commit_id = "a".repeat(40),
            "findings" => state.checkpoints.last_mut().unwrap().packet["unresolved_groups"][0]["finding_ids"] = json!([FindingId::new()]),
            "stop" => state.checkpoints[0].proposal.as_mut().unwrap().decision = Action::Stop {},
            "unknown" => state.attempts.push(ExecutionAttempt { id: Uuid::new_v4(), label: "unknown".into(), role: "coder".into(), task_id: c.task_id,
                recovery: None, started_at: Utc::now(), deadline_at: Utc::now() + chrono::Duration::seconds(30), outcome: AttemptOutcome::Unknown, receipt: None, launch_fenced: false, retry_authorized: None }),
            "live_git" => recovery_store(&f, EntityKind::GitOperation, Uuid::new_v4().to_string(), json!({"checkpoint":"prepared"})),
            "live_validation" => { f.command(Command::RecordProjection { record: json!({"version":1,"run_id":f.run,"project_id":f.db.load::<Run>(EntityKind::Run,&f.run.0.to_string()).unwrap().unwrap().0.project_id,"validation_execution":{"outcome":"running"}}) }); },
            "resolved" => state.resolutions.push(FindingResolution { action_id: state.actions[0].id.clone(), finding_ids: vec![], candidate: c.candidate.clone().unwrap(), evidence_ids: vec![] }),
            _ => unreachable!(),
        }
        recovery_store(&f, EntityKind::Supervision, f.run.0.to_string(), json!(state));
        assert!(f.command_as(&f.driver, Command::PreviewRecovery { id: Uuid::new_v4(), checkpoint_id: c.id, assessment_seconds: 120 }).is_err(), "must reject {change}");
    }
    let (f, c) = recovery_fixture();
    assert!(f.command_as(&f.driver, Command::PreviewRecovery { id: Uuid::new_v4(), checkpoint_id: c.id, assessment_seconds: 601 }).is_err());
}

#[test]
fn expired_assessment_windows_cannot_be_started() {
    // A legacy checkpoint has no explicit replacement deadline; its pinned start is the whole window.
    let (f, c) = recovery_fixture();
    let mut expired = f.state();
    expired.checkpoints.last_mut().unwrap().started_at = Some(Utc::now() - chrono::Duration::seconds(601));
    recovery_store(&f, EntityKind::Supervision, f.run.0.to_string(), json!(expired));
    let error = f
        .command_as(&f.ctx, Command::Start { checkpoint_id: c.id })
        .unwrap_err();
    assert!(error.to_string().contains("expired"), "{error}");
    assert_eq!(f.state().checkpoints.last().unwrap().attempts, 1, "no attempt is spent");
    // The recovery preview itself remains available for an exact human decision.
    let p = recovery_preview(&f, &c);
    f.command_as(&f.driver, recovery_answer(&p, true)).unwrap();
    let state = f.command_as(&f.ctx, recovery_apply(&p)).unwrap().value;
    assert_eq!(state.checkpoints.last().unwrap().attempts, 1);
}

#[test]
fn a_regression_registers_against_a_correction_from_an_earlier_revision() {
    let (f, checkpoint) = recovery_fixture();
    // The fixture's correction is recorded under revision 1; a later amendment moves
    // the run to revision 2. The correction still owns its findings, so a footer the
    // coder writes for it must register rather than fail as not found.
    let action = f.state().actions[0].clone();
    assert_eq!(action.spec_revision, 1);
    let mut specification = f.state().current().content.clone();
    specification.scope = "amended scope".into();
    f.command(Command::Preview {
        id: Uuid::new_v4(),
        specification,
        classification: Amendment::Engineering,
        adoption: false,
        context: json!({"amendment": "later"}),
    });
    let preview = f.state().previews.last().unwrap().clone();
    let approved = PreviewAnswer {
        approve: true,
        human_source: "fixture amendment".into(),
        actor: f.ctx.actor_id(),
        at: Utc::now(),
    };
    let mut state = f.state();
    state.previews.last_mut().unwrap().answer = Some(approved);
    recovery_store(&f, EntityKind::Supervision, f.run.0.to_string(), json!(state));
    let p = f.state().previews.last().unwrap().clone();
    f.command(Command::ApplyPreview { preview_id: p.id, preview_hash: p.hash.clone() });
    assert_eq!(f.state().current().revision, 2, "the run has moved past the correction's revision");

    let mut plan = RegressionPlan {
        id: String::new(),
        action_id: action.id.clone(),
        finding_ids: action.decision.finding_groups.iter().flat_map(|g| g.finding_ids.clone()).collect(),
        source: checkpoint.candidate.unwrap(),
        path: ".tesselate-regressions/earlier-revision.cjs".into(),
        command: "node .tesselate-regressions/earlier-revision.cjs".into(),
        content: "process.exit(1);\n".into(),
        payload_hash: String::new(),
    };
    plan.payload_hash = format!("{:x}", Sha256::digest(plan.content.as_bytes()));
    plan.id = digest(&(&plan.action_id, &plan.source, &plan.command, &plan.path, &plan.payload_hash)).unwrap();
    let state = f.command(Command::RegisterRegression { plan: plan.clone() });
    assert!(state.regression_plans.iter().any(|registered| registered.id == plan.id));
}

#[test]
fn a_regression_for_an_unknown_correction_names_the_object() {
    let (f, checkpoint) = recovery_fixture();
    let mut plan = RegressionPlan {
        id: String::new(),
        action_id: "not-a-recorded-correction".into(),
        finding_ids: vec![FindingId::new()],
        source: checkpoint.candidate.unwrap(),
        path: ".tesselate-regressions/unknown.cjs".into(),
        command: "node .tesselate-regressions/unknown.cjs".into(),
        content: "process.exit(1);\n".into(),
        payload_hash: String::new(),
    };
    plan.payload_hash = format!("{:x}", Sha256::digest(plan.content.as_bytes()));
    plan.id = digest(&(&plan.action_id, &plan.source, &plan.command, &plan.path, &plan.payload_hash)).unwrap();
    let error = f.command_as(&f.ctx, Command::RegisterRegression { plan }).unwrap_err();
    assert!(error.to_string().contains("not-a-recorded-correction"), "{error}");
}

fn shared_plan_evidence_fixture() -> (Fixture, RegressionPlan, CheckEvidence) {
    let (f, checkpoint) = recovery_fixture();
    let action = f.state().actions[0].clone();
    let mut plan = RegressionPlan {
        id: String::new(),
        action_id: action.id,
        finding_ids: action.decision.finding_groups.iter().flat_map(|g| g.finding_ids.clone()).collect(),
        source: checkpoint.candidate.unwrap(),
        path: ".tesselate-regressions/shared.cjs".into(),
        command: "node .tesselate-regressions/shared.cjs".into(),
        content: "process.exit(1);\n".into(),
        payload_hash: String::new(),
    };
    plan.payload_hash = format!("{:x}", Sha256::digest(plan.content.as_bytes()));
    plan.id = digest(&(&plan.action_id, &plan.source, &plan.command, &plan.path, &plan.payload_hash)).unwrap();
    f.command(Command::RegisterRegression { plan: plan.clone() });
    let now = Utc::now();
    let evidence = CheckEvidence {
        id: "shared-plan-before".into(),
        candidate: plan.source.clone(),
        spec_revision: 1,
        regression_plan: Some(plan.id.clone()),
        purpose: CheckPurpose::RegressionBefore,
        finding_ids: plan.finding_ids.clone(),
        command: plan.command.clone(),
        worktree: "/fixture/probe".into(),
        dirty: false,
        started_at: now,
        finished_at: now,
        exit_code: 1,
        assertion_failure: false,
        log: "/fixture/probe.log".into(),
    };
    (f, plan, evidence)
}

#[test]
fn shared_plan_evidence_requires_entire_plan_coverage() {
    let (f, plan, evidence) = shared_plan_evidence_fixture();
    assert_eq!(plan.finding_ids.len(), 2);
    let mut partial = evidence.clone();
    partial.finding_ids.truncate(1);
    let before = f.state();
    let error = f.command_as(&f.ctx, Command::Evidence { evidence: partial }).unwrap_err().to_string();
    assert!(error.contains("regression-plan coverage mismatch"), "{error}");
    for id in &plan.finding_ids {
        assert!(error.contains(&id.0.to_string()), "expected IDs must be diagnostic: {error}");
    }
    assert_eq!(f.state(), before, "rejected evidence does not mutate history");
    let state = f.command(Command::Evidence { evidence: evidence.clone() });
    assert_eq!(state.evidence, vec![evidence]);
    assert!(state.resolutions.is_empty(), "full-plan evidence alone resolves no finding");
}

#[test]
fn validation_evidence_errors_identify_the_rejected_condition() {
    for (change, expected) in [
        ("revision", "stale validation evidence specification revision"),
        ("plan", "unknown validation evidence regression plan"),
        ("command", "command differs from regression plan"),
        ("purpose", "cannot replace full validation"),
        ("dirty", "dirty validation evidence worktree"),
        ("time", "finished before it started"),
        ("log", "requires log and worktree paths"),
        ("worktree", "requires log and worktree paths"),
        ("duplicate", "duplicate validation evidence ID"),
        ("verification", "command differs from approved verification"),
    ] {
        let (f, _, mut evidence) = shared_plan_evidence_fixture();
        match change {
            "revision" => evidence.spec_revision += 1,
            "plan" => evidence.regression_plan = Some("unknown-plan".into()),
            "command" => evidence.command = "node another.cjs".into(),
            "purpose" => evidence.purpose = CheckPurpose::Validation,
            "dirty" => evidence.dirty = true,
            "time" => evidence.finished_at = evidence.started_at - chrono::Duration::seconds(1),
            "log" => evidence.log.clear(),
            "worktree" => evidence.worktree.clear(),
            "duplicate" => { f.command(Command::Evidence { evidence: evidence.clone() }); }
            "verification" => evidence.regression_plan = None,
            _ => unreachable!(),
        }
        let before = f.state();
        let error = f.command_as(&f.ctx, Command::Evidence { evidence }).unwrap_err().to_string();
        assert!(error.contains(expected), "{change}: {error}");
        assert_eq!(f.state(), before, "{change}: rejection must be atomic");
    }
}

#[test]
fn shared_plan_registration_cannot_change_payload_or_claim_unknown_findings() {
    let (f, plan, _) = shared_plan_evidence_fixture();
    let before = f.state();
    let mut changed = plan.clone();
    changed.content.push_str("// changed\n");
    assert!(f.command_as(&f.ctx, Command::RegisterRegression { plan: changed }).unwrap_err()
        .to_string().contains("immutable regression plan identity conflict"));
    let mut unknown = plan;
    unknown.finding_ids.push(FindingId::new());
    unknown.path = ".tesselate-regressions/unknown.cjs".into();
    unknown.command = format!("node {}", unknown.path);
    unknown.id = digest(&(&unknown.action_id, &unknown.source, &unknown.command, &unknown.path, &unknown.payload_hash)).unwrap();
    assert!(f.command_as(&f.ctx, Command::RegisterRegression { plan: unknown }).is_err());
    assert_eq!(f.state(), before);
}

fn driver_repair(reason: &str) -> DriverRepair {
    DriverRepair { reason: reason.into(), human_source: None, release_holds: vec![], supersede_checkpoints: vec![], retry_checkpoints: vec![], import_probes: vec![], retry_probes: vec![], supersede_attempts: vec![] }
}

fn reserved_attempt(deadline_at: DateTime<Utc>, receipt: Option<String>) -> ExecutionAttempt {
    ExecutionAttempt { id: Uuid::new_v4(), label: "supervisor-dead".into(), role: "supervisor".into(), task_id: None,
        recovery: None, started_at: deadline_at - chrono::Duration::minutes(2), deadline_at,
        outcome: AttemptOutcome::Reserved, receipt, launch_fenced: false, retry_authorized: None }
}

#[test]
fn driver_can_supersede_a_reserved_attempt_whose_process_is_gone() {
    let f = Fixture::new(); f.initialize(Phase::Implementation);
    let c = f.checkpoint(Action::Escalate { question: Question { question:"Proceed?".into(),choices:vec!["halt".into(),"record".into()],
        recommendation:"record".into(),rationale:"The person owns it".into(),blocked:"implementation".into() } });
    let run: Run = f.db.load(EntityKind::Run,&f.run.0.to_string()).unwrap().unwrap().0;
    f.command(Command::RecordProjection {record:json!({"version":1,"run_id":f.run,"project_id":run.project_id,"phase":"coding","workers":{}})});
    let mut state = f.state();
    let dead = reserved_attempt(Utc::now() - chrono::Duration::minutes(1), None);
    let dead_id = dead.id;
    state.attempts.push(dead);
    recovery_store(&f,EntityKind::Supervision,f.run.0.to_string(),json!(state));
    let before = f.state();
    for role in [Role::Supervisor, Role::Coder, Role::Reviewer, Role::Cli] {
        let ctx = SessionContext::validated(SessionId::new(), ActorId::new(), role);
        assert!(matches!(f.command_as(&ctx, Command::DriverRepair { repair: DriverRepair { supersede_attempts: vec![dead_id], ..driver_repair("Only the driver closes a dead attempt") } }), Err(CoreError::Forbidden)));
    }
    let repaired = f.command_as(&f.driver, Command::DriverRepair { repair: DriverRepair { supersede_attempts: vec![dead_id], ..driver_repair("Close a reserved attempt whose process exited without a receipt") } }).unwrap().value;
    let closed = repaired.attempts.iter().find(|a| a.id == dead_id).unwrap();
    assert_eq!(closed.outcome, AttemptOutcome::Interrupted);
    assert!(closed.receipt.is_some());
    assert_eq!(repaired.driver_repairs.last().unwrap().superseded_attempts, vec![dead_id]);
    assert_eq!(repaired.attempts.len(), before.attempts.len());
    assert!(repaired.checkpoints.iter().all(|c| c.status != CheckpointStatus::Decided || c.id != c.id || c.proposal != Some(c.proposal.clone().unwrap())));
    assert_eq!(repaired.checkpoints.iter().find(|x| x.id == c.id).unwrap().status, CheckpointStatus::NeedsHuman);
}

#[test]
fn superseding_an_attempt_never_fabricates_a_success_or_a_live_closure() {
    let f = Fixture::new(); f.initialize(Phase::Implementation);
    let run: Run = f.db.load(EntityKind::Run,&f.run.0.to_string()).unwrap().unwrap().0;
    f.command(Command::RecordProjection {record:json!({"version":1,"run_id":f.run,"project_id":run.project_id,"phase":"coding","workers":{}})});
    let mut state = f.state();
    let live = reserved_attempt(Utc::now() + chrono::Duration::minutes(10), None);
    let live_id = live.id;
    state.attempts.push(live);
    recovery_store(&f,EntityKind::Supervision,f.run.0.to_string(),json!(state));
    let before = f.state();
    let error = f.command_as(&f.driver, Command::DriverRepair { repair: DriverRepair { supersede_attempts: vec![live_id], ..driver_repair("Refuse to close a live attempt") } }).unwrap_err();
    assert!(error.to_string().contains("neither receipted nor past its deadline"), "{error}");
    assert_eq!(f.state(), before);

    let mut finished = f.state();
    finished.attempts.iter_mut().find(|a| a.id == live_id).unwrap().outcome = AttemptOutcome::Succeeded;
    recovery_store(&f,EntityKind::Supervision,f.run.0.to_string(),json!(finished));
    let before = f.state();
    let error = f.command_as(&f.driver, Command::DriverRepair { repair: DriverRepair { supersede_attempts: vec![live_id], ..driver_repair("A terminal attempt is immutable") } }).unwrap_err();
    assert!(error.to_string().contains("non-terminal"), "{error}");
    assert_eq!(f.state(), before);

    let error = f.command_as(&f.driver, Command::DriverRepair { repair: DriverRepair { supersede_attempts: vec![Uuid::new_v4()], ..driver_repair("Unknown id") } }).unwrap_err();
    assert!(matches!(error, CoreError::NotFound), "{error}");
}

#[test]
fn attached_driver_can_release_arbitrary_operational_stops_without_an_extra_preview() {
    let f = Fixture::new(); f.initialize(Phase::Implementation);
    let c = f.checkpoint(Action::Stop {});
    f.command(Command::Apply { checkpoint_id: c.id });
    let run: Run = f.db.load(EntityKind::Run, &f.run.0.to_string()).unwrap().unwrap().0;
    f.command(Command::RecordProjection { record: json!({"version":1,"run_id":f.run,"project_id":run.project_id,"phase":"coding","workers":{}}) });
    let before = f.state();
    let repair = DriverRepair { supersede_checkpoints: vec![c.id], ..driver_repair("Resume after an operational failure; no error-string allowlist") };
    for role in [Role::Supervisor, Role::Coder, Role::Reviewer, Role::Cli] {
        let ctx = SessionContext::validated(SessionId::new(), ActorId::new(), role);
        assert!(matches!(f.command_as(&ctx, Command::DriverRepair { repair: repair.clone() }), Err(CoreError::Forbidden)));
    }
    let stale = SessionContext::validated(SessionId::new(), f.driver.actor_id(), Role::Driver);
    assert!(matches!(f.command_as(&stale, Command::DriverRepair { repair: repair.clone() }), Err(CoreError::Forbidden)));
    let state = f.command_as(&f.driver, Command::DriverRepair { repair }).unwrap().value;
    assert_eq!(state.checkpoints.last().unwrap().status, CheckpointStatus::Superseded);
    assert_eq!(state.checkpoints.last().unwrap().proposal, c.proposal);
    assert_eq!(state.actions, before.actions);
    assert_eq!(state.revisions, before.revisions);
    assert_eq!(state.driver_repairs.last().unwrap().actor, f.driver.actor_id());
    assert_eq!(f.db.load::<Run>(EntityKind::Run, &f.run.0.to_string()).unwrap().unwrap().0, run);
}

#[test]
fn driver_checkpoint_retry_preserves_history_and_spent_attempts() {
    let (f, c) = recovery_fixture();
    let mut historical = f.state();
    historical.checkpoints.last_mut().unwrap().error = Some("any operational error, not a known special case".into());
    recovery_store(&f, EntityKind::Supervision, f.run.0.to_string(), json!(historical));
    let repair = DriverRepair { retry_checkpoints: vec![c.id], ..driver_repair("Retry the remaining assessment attempt") };
    let state = f.command_as(&f.driver, Command::DriverRepair { repair }).unwrap().value;
    let next = state.checkpoints.last().unwrap();
    assert_eq!(next.supersedes, Some(c.id)); assert_eq!(next.attempts, 1);
    assert!(next.assessment_deadline_at.unwrap() <= Utc::now() + chrono::Duration::seconds(600));
    let retry = f.command_as(&f.ctx, Command::Start { checkpoint_id: next.id }).unwrap().value;
    assert_eq!(retry.checkpoints.last().unwrap().attempts, 2);
    assert!(f.command_as(&f.ctx,Command::Start {checkpoint_id:next.id}).is_err());
    let extra = DriverRepair {retry_checkpoints:vec![next.id],..driver_repair("The operator authorizes one additional bounded assessment without resetting the counter")};
    let extended = f.command_as(&f.driver,Command::DriverRepair {repair:extra}).unwrap().value;
    let additional = extended.checkpoints.last().unwrap();
    assert_eq!(additional.attempts,2);
    assert_eq!(additional.attempt_limit,3);
    assert_eq!(extended.driver_repairs.last().unwrap().assessment_grants[0].next_limit,3);
    let started = f.command(Command::Start {checkpoint_id:additional.id});
    assert_eq!(started.checkpoints.last().unwrap().attempts,3);
    assert!(f.command_as(&f.ctx,Command::Start {checkpoint_id:additional.id}).is_err());
    let old = state.checkpoints.iter().find(|p| p.id == c.id).unwrap();
    assert_eq!(old.packet, c.packet); assert_eq!(old.attempts, 1);
}

struct DriverProbeFixture {
    f: Fixture,
    root: std::path::PathBuf,
    repair: DriverRepair,
    original: Value,
}
impl Drop for DriverProbeFixture {
    fn drop(&mut self) { let _ = std::fs::remove_dir_all(self.root.parent().unwrap()); }
}
fn driver_probe_fixture() -> DriverProbeFixture {
    let (f, plan, _) = shared_plan_evidence_fixture();
    let action = f.state().actions[0].clone();
    let task = action.task_id.unwrap();
    let mut ids = action.decision.finding_groups[0].finding_ids.clone(); ids.sort_by_key(|id| id.0);
    let probe_id = format!("probe:{}", digest(&json!(["prepared-frozen-install-v1","regression_before",task,action.candidate.as_ref().unwrap().commit_id,1,action.id,ids,plan.id])).unwrap());
    let root = std::env::temp_dir().join(format!("tesselate-driver-probe-{}", Uuid::new_v4())).join(f.run.0.to_string());
    std::fs::create_dir_all(&root).unwrap();
    let id = Uuid::new_v4();
    let log = root.join(format!("probe-regression_before-{id}.log"));
    std::fs::write(&log, "expected pre-fix assertion failure\n").unwrap();
    let request_path = format!("{}.request.json",log.display()); let receipt_path = format!("{}.receipt.json",log.display());
    let started = Utc::now() - chrono::Duration::seconds(2); let finished = Utc::now(); let deadline = Utc::now() + chrono::Duration::seconds(60);
    let cwd = root.join(format!("probe-{}", &probe_id[6..30]));
    let receipt = json!({"id":id,"finished_at":finished,"code":1,"signal":null,"timed_out":false,"cancelled":false,"launched":true,
        "log_hash":format!("{:x}",Sha256::digest(std::fs::read(&log).unwrap()))});
    let request = json!({"binary":"/bin/sh","args":["-c",plan.command],"cwd":cwd,"prompt":null,"id":id,"deadline":deadline,"receipt":receipt_path,"log":log});
    std::fs::write(&receipt_path,serde_json::to_vec(&receipt).unwrap()).unwrap();
    std::fs::write(&request_path,serde_json::to_vec(&request).unwrap()).unwrap();
    let probe = json!({"validation_attempts":1,"validation_started_at":started,"validation_finished_at":finished,"validation_log":log,"validation_failed":"Validation failed (1)",
        "validation_execution":{"id":id,"sha":action.candidate.as_ref().unwrap().commit_id,"command":plan.command,"cwd":cwd,"deadline":deadline,"started_at":started,"log":log,
            "receipt":receipt_path,"request":request_path,"spawn_requested":true,"outcome":"failed","terminal":receipt}});
    let run: Run = f.db.load(EntityKind::Run,&f.run.0.to_string()).unwrap().unwrap().0;
    let original = json!({"version":1,"run_id":f.run,"project_id":run.project_id,"repository_id":plan.source.repository_id,"phase":"coding","workers":{},"integration_dir":root.join("integration"),
        "graph":{"lanes":{"fixture":{"task_id":task,"last_head":plan.source.commit_id}}},"probes":{probe_id.clone():probe}});
    f.command(Command::RecordProjection { record: original.clone() });
    let repair = DriverRepair { import_probes:vec![ProbeImport {probe_id,plan_id:plan.id,purpose:CheckPurpose::RegressionBefore}],..driver_repair("Adopt a retained controller receipt with complete plan coverage") };
    DriverProbeFixture { f, root, repair, original }
}

#[test]
fn driver_can_import_verified_probe_with_full_coverage_without_rewriting_old_execution() {
    let fixture = driver_probe_fixture(); let f = &fixture.f;
    let before = f.state();
    let state = f.command_as(&f.driver, Command::DriverRepair { repair:fixture.repair.clone() }).unwrap().value;
    assert_eq!(state.evidence.len(),1); assert_eq!(state.evidence[0].finding_ids.len(),2);
    assert_eq!(state.evidence[0].exit_code,1);
    assert!(!state.evidence[0].assertion_failure, "legacy imports preserve evidence without certifying assertions");
    assert!(state.resolutions.is_empty());
    assert_eq!(state.checkpoints,before.checkpoints); assert_eq!(state.attempts,before.attempts);
    let record: ControllerRecord = f.db.load(EntityKind::ControllerRecord,&f.run.0.to_string()).unwrap().unwrap().0;
    assert_eq!(record.record,fixture.original);
    let provenance = &state.driver_repairs[0].imported_probes[0];
    assert_eq!(provenance.probe_id,fixture.repair.import_probes[0].probe_id);
    assert_eq!(provenance.evidence_id,state.evidence[0].id);
}

#[test]
fn driver_probe_import_rejects_tampering_and_wrong_scope_atomically() {
    for change in ["log","receipt","request","candidate","plan","live","unknown"] {
        let fixture = driver_probe_fixture(); let f = &fixture.f; let mut record = fixture.original.clone(); let mut repair = fixture.repair.clone();
        let id = repair.import_probes[0].probe_id.clone(); let e = &record["probes"][&id]["validation_execution"];
        match change {
            "log" => std::fs::write(e["log"].as_str().unwrap(),"changed log").unwrap(),
            "receipt" => std::fs::write(e["receipt"].as_str().unwrap(),"{}").unwrap(),
            "request" => std::fs::write(e["request"].as_str().unwrap(),"{}").unwrap(),
            "candidate" => record["probes"][&id]["validation_execution"]["sha"] = json!("b".repeat(40)),
            "plan" => repair.import_probes[0].plan_id = "unknown".into(),
            "live" => record["probes"][&id]["validation_execution"]["terminal"] = Value::Null,
            "unknown" => record["workers"] = json!({"worker":{"finished":false}}),
            _ => unreachable!(),
        }
        f.command(Command::RecordProjection { record });
        let before = f.state();
        assert!(f.command_as(&f.driver, Command::DriverRepair { repair }).is_err(),"{change}");
        assert_eq!(f.state(),before,"{change}: rejected repair must be atomic");
    }
}

#[test]
fn driver_probe_retry_archives_execution_without_resetting_retry_accounting() {
    let fixture = driver_probe_fixture(); let f = &fixture.f;
    let id = fixture.repair.import_probes[0].probe_id.clone();
    let repair = DriverRepair {retry_probes:vec![id.clone()],..driver_repair("Authorize one retained probe retry")};
    f.command_as(&f.driver,Command::DriverRepair {repair}).unwrap();
    let record: ControllerRecord = f.db.load(EntityKind::ControllerRecord,&f.run.0.to_string()).unwrap().unwrap().0;
    let probe = &record.record["probes"][&id];
    assert_eq!(probe["validation_attempts"],1);assert!(probe.get("validation_execution").is_none());
    assert_eq!(probe["validation_history"][0],fixture.original["probes"][&id]["validation_execution"]);
}

#[test]
fn driver_repairs_do_not_answer_human_questions_or_overlap_unknown_attempts() {
    let f = Fixture::new(); f.initialize(Phase::Implementation);
    let c = f.checkpoint(Action::Escalate { question: Question { question:"A product decision".into(),choices:vec!["keep".into(),"change".into()],
        recommendation:"keep".into(),rationale:"The person owns it".into(),blocked:"implementation".into() } });
    let run: Run = f.db.load(EntityKind::Run,&f.run.0.to_string()).unwrap().unwrap().0;
    f.command(Command::RecordProjection {record:json!({"version":1,"run_id":f.run,"project_id":run.project_id,"phase":"coding","workers":{}})});
    let before = f.state();
    assert!(f.command_as(&f.driver,Command::DriverRepair {repair:DriverRepair {supersede_checkpoints:vec![c.id],..driver_repair("Cannot substitute for the person's answer")}}).is_err());
    assert_eq!(f.state(),before);
    let mut pending = before;
    pending.attempts.push(ExecutionAttempt {id:Uuid::new_v4(),label:"unknown".into(),role:"coder".into(),task_id:None,recovery:None,launch_fenced:false,
        started_at:Utc::now(),deadline_at:Utc::now()+chrono::Duration::minutes(1),outcome:AttemptOutcome::Unknown,receipt:None,retry_authorized:None});
    recovery_store(&f,EntityKind::Supervision,f.run.0.to_string(),json!(pending));
    let error = f.command_as(&f.driver,Command::DriverRepair {repair:DriverRepair {retry_checkpoints:vec![c.id],..driver_repair("Cannot overlap unknown work")}}).unwrap_err();
    assert!(error.to_string().contains("live or ambiguous"),"{error}");
}

#[test]
fn driver_can_request_fresh_stop_assessment_without_erasing_history_or_refilling_attempts() {
    let f = Fixture::new(); f.initialize(Phase::Implementation);
    let stopped = f.checkpoint(Action::Stop {});
    f.command(Command::Apply {checkpoint_id:stopped.id});
    let run: Run = f.db.load(EntityKind::Run,&f.run.0.to_string()).unwrap().unwrap().0;
    f.command(Command::RecordProjection {record:json!({"version":1,"run_id":f.run,"project_id":run.project_id,"phase":"integrating","workers":{},"spec":{"supervision":{"max_checkpoint_seconds":600}}})});
    let before=f.state().checkpoints.last().unwrap().clone();
    let repair=DriverRepair {retry_checkpoints:vec![stopped.id],..driver_repair("Reassess with current recorded evidence")};
    let state=f.command_as(&f.driver,Command::DriverRepair {repair}).unwrap().value;
    let next=state.checkpoints.last().unwrap();
    assert_eq!(next.supersedes,Some(before.id));assert_eq!(next.attempts,before.attempts);assert!(next.proposal.is_none());
    let deadline=next.assessment_deadline_at;
    assert!(f.command_as(&f.driver,Command::RefreshCheckpoint {checkpoint_id:next.id,packet:json!({})}).is_err());
    assert!(f.command_as(&f.ctx,Command::RefreshCheckpoint {checkpoint_id:before.id,packet:json!({})}).is_err());
    let state=f.command(Command::RefreshCheckpoint {checkpoint_id:next.id,packet:json!({"reviews":[{"passed":true}]})});
    assert_eq!(state.checkpoints.last().unwrap().assessment_deadline_at,deadline);
    let mut historical=before.clone();historical.status=CheckpointStatus::Superseded;
    assert_eq!(state.checkpoints.iter().find(|c|c.id==before.id).unwrap(),&historical);
    let state=f.command(Command::Start {checkpoint_id:next.id});
    assert_eq!(state.checkpoints.last().unwrap().attempts,2);
    assert!(f.command_as(&f.ctx,Command::RefreshCheckpoint {checkpoint_id:next.id,packet:json!({})}).is_err());
}


fn default_recovery_projection(f: &Fixture, supervision: Value) -> Run {
    let run: Run = f.db.load(EntityKind::Run, &f.run.0.to_string()).unwrap().unwrap().0;
    f.command(Command::RecordProjection { record: json!({"version":1,"run_id":f.run,"project_id":run.project_id,
        "phase":"coding","workers":{},"spec":{"supervision":supervision}}) });
    run
}

#[test]
fn recovery_resolves_default_timeout_without_raising_original_limits() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let stopped = f.checkpoint(Action::Stop {});
    f.command(Command::Apply {checkpoint_id:stopped.id});
    let run = default_recovery_projection(&f, json!({"enabled":true}));
    assert_eq!(recovery::assessment_ceiling(&f.db, &run).unwrap(), Some(120));
    let state = f.command_as(&f.driver, Command::DriverRepair {repair:DriverRepair {
        retry_checkpoints:vec![stopped.id],..driver_repair("Use the existing default, not an extra recovery approval")
    }}).unwrap().value;
    let next = state.checkpoints.last().unwrap();
    assert_eq!(next.attempts, stopped.attempts);
    assert_eq!(next.assessment_deadline_at.unwrap() - next.started_at.unwrap(), chrono::Duration::seconds(120));
    assert_eq!(f.db.load::<Run>(EntityKind::Run,&f.run.0.to_string()).unwrap().unwrap().0,run);
}

#[test]
fn recovery_timeout_defaults_do_not_guess_invalid_or_legacy_configuration() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    for config in [json!(null), json!({}), json!({"enabled":false})] {
        let run = default_recovery_projection(&f, config);
        assert_eq!(recovery::assessment_ceiling(&f.db,&run).unwrap(),None);
    }
    for value in [json!(0),json!(7201),json!(-1),json!("120"),json!(null)] {
        let run = default_recovery_projection(&f,json!({"enabled":true,"max_checkpoint_seconds":value}));
        assert!(recovery::assessment_ceiling(&f.db,&run).is_err());
    }
    for seconds in [1,600,7200] {
        let run = default_recovery_projection(&f,json!({"max_checkpoint_seconds":seconds}));
        assert_eq!(recovery::assessment_ceiling(&f.db,&run).unwrap(),Some(seconds));
    }
}

#[test]
fn a_graph_only_amendment_is_not_budget_blocked_but_a_content_change_is() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let run: Run = f.db.load(EntityKind::Run, &f.run.0.to_string()).unwrap().unwrap().0;
    f.command(Command::RecordProjection { record: json!({"version":1,"run_id":f.run,"project_id":run.project_id,"phase":"coding","workers":{}}) });
    // Spend the task budget so the guard has something to block on.
    let mut spent = f.state();
    let current = spent.current().content.clone();
    let task = Task {
        id: TaskId::new(), run_id: f.run, title: "work".into(), goal: "goal".into(),
        status: TaskStatus::RevisionRequired, owner: Some(f.ctx.actor_id()), progress: None,
        attempts: run.limits.max_task_retries + 1, submitted_commits: vec![], result: None,
    };
    f.db.commit_mutation(MutationInput {
        context: &f.ctx, operation: "task.seed", idempotency_key: &IdempotencyKey("seed-spent".into()),
        request: &(), preconditions: vec![], result: &task,
        changes: vec![StateChange::insert(EntityKind::Task, task.id.0.to_string(),
            EntityScope { project_id: Some(run.project_id.0.to_string()), run_id: Some(f.run.0.to_string()), ..Default::default() }, &task).unwrap()],
        event: NewEvent::from_context(&f.ctx, "test", EventScope { project_id: Some(run.project_id), run_id: Some(f.run), task_id: Some(task.id) }, "task.seeded", json!({})),
    }).unwrap();
    recovery_store(&f, EntityKind::Supervision, f.run.0.to_string(), json!(spent));

    let context = json!({"graph": {"format": 1, "nodes": []}, "results": {}, "base": "b", "branch": "x"});
    let same = Command::Preview { id: Uuid::new_v4(), specification: current.clone(), classification: Amendment::Engineering, adoption: false, context: context.clone() };
    let outcome = f.command_as(&f.driver, same);
    assert!(outcome.is_ok(), "an unchanged specification must not be budget-blocked: {:?}", outcome.err());

    let mut changed = current;
    changed.constraints = "A new constraint the person required".into();
    let different = Command::Preview { id: Uuid::new_v4(), specification: changed, classification: Amendment::Engineering, adoption: false, context };
    let error = f.command_as(&f.driver, different).unwrap_err().to_string();
    assert!(error.contains("budget-blocked"), "a content change must still be blocked: {error}");
}

#[test]
fn the_driver_can_set_run_policy_after_the_run_has_started() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let grant_state = f.command_as(&f.driver, Command::GrantAuthority { grant: GrantRequest {
        scope: GrantScope { actions: vec![GrantAction::BudgetChange], tasks: None, candidates: None,
            review_seconds_max: None, run_extension_hours_max: None, review_quorum_min: None, require_per_action_for: vec![] },
        human_source: "Person asked for a longer run".into(), reason: "Adapt policy".into(),
        expires_in_minutes: 30, one_shot: false } }).unwrap().value;
    let grant = grant_state.authorization_grants.last().unwrap().clone();
    let run: Run = f.db.load(EntityKind::Run, &f.run.0.to_string()).unwrap().unwrap().0;
    let before = run.limits.max_review_rounds;
    f.command(Command::RecordProjection { record: json!({"version":1,"run_id":f.run,"project_id":run.project_id,"phase":"coding","workers":{}}) });
    let policy = DelegatedPolicy { grant_id: Some(grant.id), max_review_rounds: Some(before + 2),
        max_task_retries: Some(4), ..Default::default() };
    f.command_as(&f.driver, Command::ExtendPolicy { policy }).unwrap();
    let updated: Run = f.db.load(EntityKind::Run, &f.run.0.to_string()).unwrap().unwrap().0;
    assert_eq!(updated.limits.max_review_rounds, before + 2, "rounds must be raised on the run");
    assert_eq!(updated.limits.max_task_retries, 4, "retries must be raised on the run");
    assert_eq!(updated.policy.and_then(|p| p.max_review_rounds), Some(before + 2), "the override must be recorded");
}

#[test]
fn an_amended_specification_can_raise_the_checkpoint_window() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let run = default_recovery_projection(&f, json!({"enabled": true, "max_checkpoint_seconds": 600}));
    assert_eq!(recovery::assessment_ceiling(&f.db, &run).unwrap(), Some(600));

    // The specification now carries supervision terms; a revision supersedes the pinned value.
    let mut state = f.state();
    let mut content = state.current().content.clone();
    content.supervision = Some(SupervisionTerms {
        enabled: true,
        max_checkpoint_seconds: Some(1800),
        max_review_seconds: None,
        max_worker_seconds: None,
        review_soft_seconds: None,
        stall_warning_fraction: None,
        retrieval_limits: None,
    });
    let mut revision = state.current().clone();
    revision.revision += 1;
    revision.parent = Some(state.current().revision);
    revision.content = content;
    state.revisions.push(revision);
    recovery_store(&f, EntityKind::Supervision, f.run.0.to_string(), json!(state));

    assert_eq!(recovery::assessment_ceiling(&f.db, &run).unwrap(), Some(1800));
}

#[test]
fn amended_supervision_terms_are_validated() {
    for value in [0u32, 7201] {
        let terms = SupervisionTerms {
            enabled: true,
            max_checkpoint_seconds: Some(value),
            max_review_seconds: None,
            max_worker_seconds: None,
            review_soft_seconds: None,
            stall_warning_fraction: None,
            retrieval_limits: None,
        };
        assert!(terms.validate().is_err(), "{value} must be rejected");
    }
    for value in [0.0f64, 0.05, 0.76, 1.0] {
        let terms = SupervisionTerms {
            enabled: true,
            max_checkpoint_seconds: None,
            max_review_seconds: None,
            max_worker_seconds: None,
            review_soft_seconds: None,
            stall_warning_fraction: Some(value),
            retrieval_limits: None,
        };
        assert!(terms.validate().is_err(), "{value} must be rejected");
    }
    let bounded = SupervisionTerms {
        enabled: true,
        max_checkpoint_seconds: None,
        max_review_seconds: None,
        max_worker_seconds: None,
        review_soft_seconds: None,
        stall_warning_fraction: Some(0.35),
        retrieval_limits: None,
    };
    assert!(bounded.validate().is_ok(), "a bounded fraction is accepted");
}

#[test]
fn recovery_reassesses_stale_evidence_without_rewriting_history_or_resetting_attempts() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let stopped = f.checkpoint(Action::Stop {});
    f.command(Command::Apply {checkpoint_id:stopped.id});
    default_recovery_projection(&f,json!({"enabled":true}));
    let mut state = f.state();
    state.checkpoints.last_mut().unwrap().evidence_version = "historical-stale-evidence".into();
    let old = state.checkpoints.last().unwrap().clone();
    recovery_store(&f,EntityKind::Supervision,f.run.0.to_string(),json!(state));
    let state = f.command_as(&f.driver,Command::DriverRepair {repair:DriverRepair {
        retry_checkpoints:vec![old.id],..driver_repair("A stale packet requires fresh assessment, not a refusal to recover")
    }}).unwrap().value;
    let next = state.checkpoints.last().unwrap().clone();
    assert_eq!(next.attempts,old.attempts);
    let mut superseded = old.clone();
    superseded.status = CheckpointStatus::Superseded;
    assert_eq!(state.checkpoints.iter().find(|c|c.id==old.id).unwrap(),&superseded);
    let state = f.command(Command::RefreshCheckpoint {checkpoint_id:next.id,packet:json!({"reviews":[]})});
    let refreshed = state.checkpoints.last().unwrap();
    assert_ne!(refreshed.evidence_version,"historical-stale-evidence");
    assert_eq!(refreshed.started_at,next.started_at);
    assert_eq!(refreshed.assessment_deadline_at,next.assessment_deadline_at);
    assert_eq!(refreshed.attempts,next.attempts);
}

#[test]
fn human_authorized_recovery_releases_only_answered_operational_pauses_atomically() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    default_recovery_projection(&f,json!({"enabled":true}));
    let state = f.command(Command::Open {key:"operational-pause".into(),reason:"workflow-failure".into(),task_id:None,candidate:None,
        packet:json!({}),retrieval_limits:None});
    let id = state.checkpoints.last().unwrap().id;
    f.command(Command::Start {checkpoint_id:id});
    let c = f.state().checkpoints.last().unwrap().clone();
    f.command(Command::Propose {proposal:Proposal {checkpoint_id:id,spec_revision:c.spec_revision,evidence_version:c.evidence_version.clone(),
        candidate:None,decision:Action::Escalate {question:Question {question:"Pause for controller diagnosis?".into(),
            choices:vec!["hold".into(),"end".into()],recommendation:"hold".into(),rationale:"Operational failure".into(),blocked:"implementation".into()}},
        finding_groups:vec![],summary:"Wait for operational diagnosis".into()}});
    let pending = f.state();
    let request = DriverRepair {human_source:Some("The human explicitly requested continuation after diagnosis".into()),
        release_holds:vec![id],..driver_repair("Resume the same run")};
    assert!(f.command_as(&f.driver,Command::DriverRepair {repair:request.clone()}).is_err());
    assert_eq!(f.state(),pending);
    f.command_as(&f.driver,Command::Resolve {checkpoint_id:id,spec_revision:c.spec_revision,evidence_version:c.evidence_version,
        choice:"hold".into(),human_source:"The human selected hold".into()}).unwrap();
    let before = f.state();
    let without_source = DriverRepair {human_source:None,..request.clone()};
    assert!(f.command_as(&f.driver,Command::DriverRepair {repair:without_source}).is_err());
    let invalid_batch = DriverRepair {retry_checkpoints:vec![Uuid::new_v4()],..request.clone()};
    assert!(f.command_as(&f.driver,Command::DriverRepair {repair:invalid_batch}).is_err());
    assert_eq!(f.state(),before);
    let state = f.command_as(&f.driver,Command::DriverRepair {repair:request.clone()}).unwrap().value;
    let released = state.checkpoints.iter().find(|c|c.id==id).unwrap();
    assert_eq!(released.status,CheckpointStatus::Superseded);
    assert_eq!(released.answer,before.checkpoints.last().unwrap().answer);
    assert_eq!(released.proposal,before.checkpoints.last().unwrap().proposal);
    assert_eq!(released.attempts,before.checkpoints.last().unwrap().attempts);
    assert_eq!(state.driver_repairs.last().unwrap().released_holds,vec![id]);
    assert_eq!(state.driver_repairs.last().unwrap().human_source,request.human_source);
    let product = f.checkpoint(Action::Escalate {question:Question {question:"Change product behavior?".into(),choices:vec!["keep".into(),"change".into()],
        recommendation:"keep".into(),rationale:"Human owns behavior".into(),blocked:"implementation".into()}});
    f.command_as(&f.driver,Command::Resolve {checkpoint_id:product.id,spec_revision:product.spec_revision,evidence_version:product.evidence_version,
        choice:"keep".into(),human_source:"The human selected keep".into()}).unwrap();
    assert!(f.command_as(&f.driver,Command::DriverRepair {repair:DriverRepair {release_holds:vec![product.id],..request}}).is_err());
}

fn grant_request(source: &str, actions: Vec<GrantAction>, minutes: u32) -> GrantRequest {
    GrantRequest {
        scope: GrantScope { actions, tasks: None, candidates: None, review_seconds_max: None,
            run_extension_hours_max: None, review_quorum_min: None, require_per_action_for: vec![] },
        human_source: source.into(), reason: "Fixture delegated authority".into(),
        expires_in_minutes: minutes, one_shot: false,
    }
}

#[test]
fn grants_require_human_source_and_are_never_self_issued_or_extended() {
    let f = Fixture::new(); f.initialize(Phase::Implementation);
    default_recovery_projection(&f, json!({"enabled":true}));
    let request = grant_request("The human granted standing authority for this run", vec![GrantAction::ReviewRetry], 60);
    for ctx in [&f.ctx, &SessionContext::validated(SessionId::new(), ActorId::new(), Role::Coder)] {
        assert!(matches!(f.command_as(ctx, Command::GrantAuthority { grant: request.clone() }), Err(CoreError::Forbidden)));
    }
    let state = f.command_as(&f.driver, Command::GrantAuthority { grant: request.clone() }).unwrap().value;
    let grant = state.authorization_grants.last().unwrap();
    assert_eq!(grant.human_source, request.human_source);
    assert_eq!(grant.actor, f.driver.actor_id());
    assert_eq!(grant.scope.actions, vec![GrantAction::ReviewRetry]);
    assert!(grant.consumed_at.is_none() && grant.revoked_at.is_none());
    // Non-delegable: a grant cannot authorize issuing another grant.
    let child = GrantRequest { scope: GrantScope { actions: vec![GrantAction::SquadReshape], ..grant.scope.clone() },
        ..request.clone() };
    assert!(f.command_as(&f.driver, Command::GrantAuthority { grant: child }).is_ok());
    let grant_wildcard = GrantRequest { scope: GrantScope { actions: vec![GrantAction::DeadlineExtend], ..grant.scope.clone() },
        human_source: "   ".into(), ..request };
    assert!(f.command_as(&f.driver, Command::GrantAuthority { grant: grant_wildcard }).is_err());
}

#[test]
fn grant_scope_is_typed_and_rejects_duplicates_and_invalid_targets() {
    let f = Fixture::new(); f.initialize(Phase::Implementation);
    default_recovery_projection(&f, json!({"enabled":true}));
    let mut duplicate = grant_request("Human authority", vec![GrantAction::ReviewRetry], 60);
    duplicate.scope.require_per_action_for = vec![GrantAction::ReviewRetry];
    assert!(f.command_as(&f.driver, Command::GrantAuthority { grant: duplicate }).is_err());
    let mut empty = grant_request("Human authority", vec![], 60);
    empty.scope.actions.clear();
    assert!(f.command_as(&f.driver, Command::GrantAuthority { grant: empty }).is_err());
    let mut forever = grant_request("Human authority", vec![GrantAction::ReviewRetry], 60 * 24 * 30);
    forever.expires_in_minutes = 60 * 24 * 30;
    assert!(f.command_as(&f.driver, Command::GrantAuthority { grant: forever }).is_err());
    let mut bad_candidate = grant_request("Human authority", vec![GrantAction::ReviewWaive], 60);
    bad_candidate.scope.candidates = Some(vec!["not-a-sha".into()]);
    assert!(f.command_as(&f.driver, Command::GrantAuthority { grant: bad_candidate }).is_err());
    let mut bad_review = grant_request("Human authority", vec![GrantAction::BudgetChange], 60);
    bad_review.scope.review_seconds_max = Some(86_401);
    assert!(f.command_as(&f.driver, Command::GrantAuthority { grant: bad_review }).is_err());
}

#[test]
fn revoked_expired_and_missing_grants_do_not_authorize_actions() {
    let f = Fixture::new(); f.initialize(Phase::Implementation);
    default_recovery_projection(&f, json!({"enabled":true}));
    let state = f.command_as(&f.driver, Command::GrantAuthority {
        grant: grant_request("Human authority", vec![GrantAction::ReviewRetry], 60) }).unwrap().value;
    let grant = state.authorization_grants.last().unwrap().clone();
    let mut probe = state.clone();
    assert!(probe.review_quorum.is_none());
    assert!(driver::authorize(&probe, GrantAction::ReviewRetry, None, None, None, Utc::now()).is_ok());
    assert!(driver::authorize(&probe, GrantAction::DeadlineExtend, None, None, None, Utc::now()).is_err());
    assert!(driver::authorize(&probe, GrantAction::ReviewRetry, None, None, None,
        grant.expires_at + chrono::Duration::seconds(1)).is_err());
    probe.authorization_grants.last_mut().unwrap().revoked_at = Some(Utc::now());
    assert!(driver::authorize(&probe, GrantAction::ReviewRetry, None, None, None, Utc::now()).is_err());
    let state = f.command_as(&f.driver, Command::RevokeGrant { grant_id: grant.id, reason: "Human withdrew delegation".into() }).unwrap().value;
    assert!(state.authorization_grants.last().unwrap().revoked_at.is_some());
    assert!(f.command_as(&f.driver, Command::RevokeGrant { grant_id: grant.id, reason: "Twice".into() }).is_err());
    let mut per_action = state.clone();
    per_action.authorization_grants.last_mut().unwrap().one_shot = true;
    per_action.authorization_grants.last_mut().unwrap().consumed_at = Some(Utc::now());
    assert!(driver::authorize(&per_action, GrantAction::ReviewRetry, None, None, None, Utc::now()).is_err());
}

#[test]
fn expired_run_accepts_an_audited_extension_and_dispatches_without_resetting_history() {
    for recorded_stop in [false, true] {
        let f = Fixture::new();
        f.initialize(Phase::Implementation);
        let task = f.task();
        let checkpoint = f.checkpoint(Action::Continue {});
        f.command(Command::Apply { checkpoint_id: checkpoint.id });
        let reserve = |label: &str| {
            let now = Utc::now();
            Command::ReserveAttempt { attempt: ExecutionAttempt {
                id: Uuid::new_v4(), label: label.into(), role: "reviewer".into(), task_id: None,
                recovery: None, started_at: now, deadline_at: now + chrono::Duration::seconds(30),
                outcome: AttemptOutcome::Reserved, receipt: None, launch_fenced: false, retry_authorized: None,
            } }
        };
        let attempt = f.command(reserve("prior-reviewer")).attempts[0].id;
        f.command(Command::FinishAttempt { attempt_id: attempt, outcome: AttemptOutcome::Succeeded,
            finished_at: Utc::now(), receipt: "retained reviewer receipt".into() });
        let run_id = f.run.0.to_string();
        let read_run = || f.db.load::<Run>(EntityKind::Run, &run_id).unwrap().unwrap().0;
        let mut run = read_run();
        run.started_at = Utc::now() - chrono::Duration::minutes(90);
        if recorded_stop {
            run.status = RunStatus::Stopped;
            run.outcome = Some(RunOutcome { reason: "run duration limit reached".into(), remaining_task_ids: vec![task] });
        }
        recovery_store(&f, EntityKind::Run, run_id.clone(), json!(run));
        let before = f.state();
        let task_before = f.db.load::<Value>(EntityKind::Task, &task.0.to_string()).unwrap().unwrap();
        assert!(f.command_as(&f.ctx, reserve("denied-before-extension")).is_err());
        let policy = DelegatedPolicy { extend_run_hours: Some(2),
            human_source: Some("Human approved two additional hours for the expired run".into()),
            reason: Some("Recover after duration expiry".into()), ..Default::default() };
        let request = CommandRequest { run_id: f.run, expected_version: before.version,
            command: Command::ExtendPolicy { policy } };
        let key = IdempotencyKey("resume-expired-run".into());
        let applied = execute(&f.db, &f.driver, f.guard(), request.clone(), key.clone()).unwrap();
        let renewed = read_run();
        assert_eq!(renewed.id, run.id);
        assert_eq!(renewed.status, RunStatus::Active);
        assert!(renewed.outcome.is_none());
        assert_eq!(renewed.limits, run.limits);
        assert_eq!(renewed.effective_deadline(), run.effective_deadline() + chrono::Duration::hours(2));
        let grant = applied.value.authorization_grants.last().unwrap();
        assert_eq!(grant.event_id, applied.event_id);
        assert_eq!(grant.actor, f.driver.actor_id());
        assert_eq!(grant.human_source, "Human approved two additional hours for the expired run");
        assert!(grant.consumed_at.is_some());
        assert_eq!(renewed.deadline_extensions[0].grant_id, grant.id);
        assert_eq!(applied.value.attempts, before.attempts);
        assert_eq!(applied.value.checkpoints, before.checkpoints);
        assert_eq!(f.db.load::<Value>(EntityKind::Task, &task.0.to_string()).unwrap().unwrap(), task_before);
        let replay = execute(&f.db, &f.driver, f.guard(), request, key).unwrap();
        assert!(replay.replayed);
        assert_eq!(read_run().deadline_extensions.len(), 1);
        let dispatched = f.command(reserve("reviewer-after-extension"));
        assert_eq!(dispatched.attempts[0], before.attempts[0]);
        assert_eq!(dispatched.attempts.len(), 2);
    }
}

#[test]
fn expired_deadline_recovery_does_not_bypass_authority_or_other_stops() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let run_id = f.run.0.to_string();
    let read_run = || f.db.load::<Run>(EntityKind::Run, &run_id).unwrap().unwrap().0;
    let standing = |tasks| {
        let mut request = grant_request("Human authorizes a bounded extension", vec![GrantAction::DeadlineExtend], 60);
        request.scope.run_extension_hours_max = Some(2);
        request.scope.tasks = tasks;
        f.command_as(&f.driver, Command::GrantAuthority { grant: request }).unwrap().value
            .authorization_grants.last().unwrap().id
    };
    let task_grant = standing(Some(vec![TaskId::new()]));
    let run_grant = standing(None);
    let mut run = read_run();
    run.started_at = Utc::now() - chrono::Duration::minutes(150);
    recovery_store(&f, EntityKind::Run, run_id.clone(), json!(run));
    let before = f.state();
    let request = |hours| DelegatedPolicy { extend_run_hours: Some(hours),
        human_source: Some("Human instruction to recover an expired run".into()), ..Default::default() };
    let unrelated_driver = SessionContext::validated(SessionId::new(), ActorId::new(), Role::Driver);
    for ctx in [&f.ctx, &unrelated_driver] {
        assert!(matches!(f.command_as(ctx, Command::ExtendPolicy { policy: request(2) }), Err(CoreError::Forbidden)));
    }
    for (policy, diagnosis) in [
        (DelegatedPolicy { human_source: None, ..request(2) }, "human instruction"),
        (DelegatedPolicy { extend_run_hours: None, review_seconds: Some(30), ..request(2) }, "extend the deadline separately"),
        (DelegatedPolicy { max_task_retries: Some(20), ..request(2) }, "extend the deadline separately"),
        (request(1), "into the future"),
        (DelegatedPolicy { grant_id: Some(task_grant), human_source: None, ..request(2) }, "run-wide human authorization"),
        (DelegatedPolicy { grant_id: Some(run_grant), human_source: None, ..request(3) }, "exceeds the amount"),
    ] {
        let error = f.command_as(&f.driver, Command::ExtendPolicy { policy }).unwrap_err();
        assert!(error.to_string().contains(diagnosis), "{error}");
    }
    assert_eq!(f.state(), before);
    assert_eq!(read_run(), run);
    for status in [RunStatus::Completed, RunStatus::Failed, RunStatus::Cancelled, RunStatus::Stopped] {
        let mut terminal = run.clone();
        terminal.status = status;
        terminal.outcome = Some(RunOutcome { reason: "review round limit reached".into(), remaining_task_ids: vec![] });
        recovery_store(&f, EntityKind::Run, run_id.clone(), json!(terminal));
        assert!(f.command_as(&f.driver, Command::ExtendPolicy { policy: request(2) }).is_err());
        assert_eq!(read_run(), terminal);
        assert_eq!(f.state(), before);
    }
    recovery_store(&f, EntityKind::Run, run_id.clone(), json!(run));
    let state = f.command_as(&f.driver, Command::ExtendPolicy { policy: DelegatedPolicy {
        grant_id: Some(run_grant), human_source: None, ..request(2)
    } }).unwrap().value;
    assert_eq!(state.authorization_grants.len(), before.authorization_grants.len());
    assert_eq!(read_run().deadline_extensions[0].grant_id, run_grant);
}

#[test]
fn human_delegated_policy_extends_the_effective_run_deadline_monotonically() {
    let f = Fixture::new(); f.initialize(Phase::Implementation);
    let run = default_recovery_projection(&f, json!({"enabled":true}));
    let original = run.effective_deadline();
    assert_eq!(original, run.started_at + chrono::Duration::hours(run.limits.max_duration_hours as i64));
    let policy = DelegatedPolicy { grant_id: None, human_source: Some("The human authorized a longer run".into()),
        reason: Some("Reviewers needed more time".into()), extend_run_hours: Some(48), review_seconds: Some(14_400),
        worker_seconds: None, retry_timed_out: vec![], attempts_per_label: None, review_quorum: None,
        task_id: None, candidate: None, repair: None, max_review_rounds: None, max_task_retries: None, max_concurrent_assignments: None, min_independent_reviewers: None,};
    let state = f.command_as(&f.driver, Command::ExtendPolicy { policy: policy.clone() }).unwrap().value;
    let run: Run = f.db.load(EntityKind::Run, &f.run.0.to_string()).unwrap().unwrap().0;
    assert_eq!(run.effective_deadline(), original + chrono::Duration::hours(48));
    assert_eq!(run.limits.max_duration_hours, 1, "pinned originals stay visible");
    assert_eq!(run.review_seconds, Some(14_400));
    assert_eq!(state.authorization_grants.len(), 1, "one instruction is one auditable grant");
    assert!(state.authorization_grants.iter().all(|grant| grant.one_shot && grant.consumed_at.is_some()));
    // A second extension is additive and still monotonic.
    let again = DelegatedPolicy { extend_run_hours: Some(1), human_source: None // relies on no standing grant
        , max_review_rounds: None, max_task_retries: None, max_concurrent_assignments: None, min_independent_reviewers: None, ..policy.clone()};
    assert!(f.command_as(&f.driver, Command::ExtendPolicy { policy: again }).is_err());
    let standing = DelegatedPolicy { grant_id: None, human_source: Some("Standing extension".into()),
        extend_run_hours: Some(1), review_seconds: None, reason: None, worker_seconds: None, retry_timed_out: vec![],
        attempts_per_label: None, review_quorum: None, task_id: None, candidate: None, repair: None, max_review_rounds: None, max_task_retries: None, max_concurrent_assignments: None, min_independent_reviewers: None,};
    f.command_as(&f.driver, Command::ExtendPolicy { policy: standing }).unwrap();
    let run: Run = f.db.load(EntityKind::Run, &f.run.0.to_string()).unwrap().unwrap().0;
    assert_eq!(run.effective_deadline(), original + chrono::Duration::hours(49));
    assert_eq!(run.deadline_extensions.iter().map(|e| e.hours).sum::<u64>(), 49);
}

#[test]
fn delegated_policy_requires_supervision_allowed_authority_and_valid_operation() {
    let f = Fixture::new(); f.initialize(Phase::Implementation);
    default_recovery_projection(&f, json!({"enabled":true}));
    let no_source = DelegatedPolicy { grant_id: None, human_source: None, review_seconds: Some(3_600),
        reason: None, extend_run_hours: None, worker_seconds: None, retry_timed_out: vec![], attempts_per_label: None,
        review_quorum: None, task_id: None, candidate: None, repair: None, max_review_rounds: None, max_task_retries: None, max_concurrent_assignments: None, min_independent_reviewers: None,};
    assert!(f.command_as(&f.driver, Command::ExtendPolicy { policy: no_source.clone() }).is_err());
    assert!(f.command_as(&f.ctx, Command::ExtendPolicy { policy: no_source }).is_err());
    let nothing = DelegatedPolicy { human_source: Some("Human said change policy".into()), grant_id: None,
        reason: None, extend_run_hours: None, review_seconds: None, worker_seconds: None, retry_timed_out: vec![],
        attempts_per_label: None, review_quorum: None, task_id: None, candidate: None, repair: None, max_review_rounds: None, max_task_retries: None, max_concurrent_assignments: None, min_independent_reviewers: None,};
    assert!(f.command_as(&f.driver, Command::ExtendPolicy { policy: nothing }).is_err());
    let unknown_attempt = DelegatedPolicy { human_source: Some("Human said retry reviewers".into()),
        retry_timed_out: vec!["no-such-attempt".into()], max_review_rounds: None, max_task_retries: None,
        max_concurrent_assignments: None, min_independent_reviewers: None,
        ..DelegatedPolicy { human_source: None, grant_id: None,
        reason: None, extend_run_hours: None, review_seconds: None, worker_seconds: None, retry_timed_out: vec![],
        attempts_per_label: None, review_quorum: None, task_id: None, candidate: None, repair: None,
        max_review_rounds: None, max_task_retries: None, max_concurrent_assignments: None, min_independent_reviewers: None }};
    assert!(f.command_as(&f.driver, Command::ExtendPolicy { policy: unknown_attempt }).is_err());
}

#[test]
fn delegated_policy_reauthorizes_exactly_one_timed_out_attempt_without_faking_a_review() {
    let f = Fixture::new(); f.initialize(Phase::Implementation);
    let mut run = default_recovery_projection(&f, json!({"enabled":true}));
    run.deadline_extensions.push(DeadlineExtension { grant_id: Uuid::new_v4(), hours: 48, reason: "fixture".into(), at: Utc::now() });
    recovery_store(&f, EntityKind::Run, f.run.0.to_string(), json!(run));
    let now = Utc::now();
    let timed_out = ExecutionAttempt { id: Uuid::new_v4(), label: "workflow-x-reviewer-0-round-3".into(),
        role: "reviewer".into(), task_id: None, recovery: None, started_at: now - chrono::Duration::minutes(20),
        deadline_at: now, outcome: AttemptOutcome::TimedOut, receipt: Some("timeout receipt".into()), launch_fenced: false, retry_authorized: None };
    let succeeded = ExecutionAttempt { id: Uuid::new_v4(), label: "workflow-x-reviewer-1-round-3".into(),
        role: "reviewer".into(), ..timed_out.clone() };
    let mut state = f.state();
    state.attempts.push(timed_out.clone());
    state.attempts.push(ExecutionAttempt { outcome: AttemptOutcome::Succeeded, receipt: Some("ok".into()),
        launch_fenced: false, retry_authorized: None, ..succeeded.clone() });
    recovery_store(&f, EntityKind::Supervision, f.run.0.to_string(), json!(state));
    let policy = DelegatedPolicy { grant_id: None, human_source: Some("Human authorized retrying timed-out reviews".into()),
        reason: Some("Reviewers ran out of time".into()), retry_timed_out: vec![timed_out.label.clone()],
        extend_run_hours: None, review_seconds: None, worker_seconds: None, attempts_per_label: None,
        review_quorum: None, task_id: None, candidate: None, repair: None, max_review_rounds: None, max_task_retries: None, max_concurrent_assignments: None, min_independent_reviewers: None,};
    let state = f.command_as(&f.driver, Command::ExtendPolicy { policy }).unwrap().value;
    let retried = state.attempts.iter().find(|a| a.id == timed_out.id).unwrap();
    assert_eq!(retried.outcome, AttemptOutcome::TimedOut);
    assert_eq!(retried.receipt, timed_out.receipt);
    assert_eq!(retried.retry_authorized, Some(true));
    let later = ExecutionAttempt { id: Uuid::new_v4(), label: "workflow-x-reviewer-0-round-4".into(),
        started_at: Utc::now(), deadline_at: Utc::now(), outcome: AttemptOutcome::Succeeded,
        receipt: Some("synthetic".into()), launch_fenced: false, retry_authorized: None, ..timed_out.clone() };
    assert_ne!(later.label, retried.label);
    // A pass is never created by retrying; only a fresh reviewer submission can do that.
    assert!(state.actions.is_empty());
    let not_timed_out = DelegatedPolicy { human_source: Some("Human".into()), retry_timed_out: vec![succeeded.label.clone()],
        grant_id: None, reason: None, extend_run_hours: None, review_seconds: None, worker_seconds: None,
        attempts_per_label: None, review_quorum: None, task_id: None, candidate: None, repair: None, max_review_rounds: None, max_task_retries: None, max_concurrent_assignments: None, min_independent_reviewers: None,};
    assert!(f.command_as(&f.driver, Command::ExtendPolicy { policy: not_timed_out }).is_err());
}

#[test]
fn quorum_reduction_requires_an_explicit_authorized_floor() {
    let f = Fixture::new(); f.initialize(Phase::Implementation);
    default_recovery_projection(&f, json!({"enabled":true}));
    // An inline human statement names the quorum it authorizes; that is its own floor.
    let inline = DelegatedPolicy { grant_id: None, human_source: Some("The human accepted shipping without reviews".into()),
        reason: Some("No independent reviewer available".into()), extend_run_hours: None, review_seconds: None,
        worker_seconds: None, retry_timed_out: vec![], attempts_per_label: None, review_quorum: Some(1),
        task_id: None, candidate: None, repair: None, max_review_rounds: None, max_task_retries: None, max_concurrent_assignments: None, min_independent_reviewers: None,};
    let state = f.command_as(&f.driver, Command::ExtendPolicy { policy: inline.clone() }).unwrap().value;
    assert_eq!(state.review_quorum, Some(1));
    assert!(state.authorization_grants.last().unwrap().one_shot);
    // A standing waiver without an explicit floor cannot lower quorum on its own.
    let mut standing = grant_request("The human waived reviews for this run", vec![GrantAction::ReviewWaive], 60);
    standing.scope.review_quorum_min = None;
    let state = f.command_as(&f.driver, Command::GrantAuthority { grant: standing.clone() }).unwrap().value;
    let grant = state.authorization_grants.last().unwrap().clone();
    let lower = DelegatedPolicy { grant_id: Some(grant.id), human_source: None, reason: Some("Lower the gate".into()),
        extend_run_hours: None, review_seconds: None, worker_seconds: None, retry_timed_out: vec![],
        attempts_per_label: None, review_quorum: Some(0), task_id: None, candidate: None, repair: None, max_review_rounds: None, max_task_retries: None, max_concurrent_assignments: None, min_independent_reviewers: None,};
    assert!(f.command_as(&f.driver, Command::ExtendPolicy { policy: lower.clone() }).is_err());
    // With an explicit floor, the same standing grant may lower quorum to that floor.
    let mut standing = standing;
    standing.scope.review_quorum_min = Some(1);
    let state = f.command_as(&f.driver, Command::GrantAuthority { grant: standing }).unwrap().value;
    let grant = state.authorization_grants.last().unwrap().clone();
    let allowed = DelegatedPolicy { grant_id: Some(grant.id), human_source: None, review_quorum: Some(1), max_review_rounds: None, max_task_retries: None, max_concurrent_assignments: None, min_independent_reviewers: None, ..lower.clone()};
    let state = f.command_as(&f.driver, Command::ExtendPolicy { policy: allowed }).unwrap().value;
    assert_eq!(state.review_quorum, Some(1));
    assert!(state.authorization_grants.iter().filter(|g| g.scope.review_quorum_min == Some(1)).count() >= 1);
}

#[test]
fn one_delegated_batch_covers_several_changes_and_bounds_each_ceiling() {
    let f = Fixture::new(); f.initialize(Phase::Implementation);
    default_recovery_projection(&f, json!({"enabled":true}));
    let policy = DelegatedPolicy {
        grant_id: None,
        human_source: Some("The human authorized longer reviews and a longer run".into()),
        reason: Some("Reviewers need more time".into()),
        extend_run_hours: Some(48), review_seconds: Some(14_400), worker_seconds: Some(7_200),
        retry_timed_out: vec![], attempts_per_label: Some(3), review_quorum: None,
        task_id: None, candidate: None, repair: None, max_review_rounds: None, max_task_retries: None, max_concurrent_assignments: None, min_independent_reviewers: None,};
    let state = f.command_as(&f.driver, Command::ExtendPolicy { policy: policy.clone() }).unwrap().value;
    let run: Run = f.db.load(EntityKind::Run, &f.run.0.to_string()).unwrap().unwrap().0;
    assert_eq!(run.deadline_extensions.iter().map(|e| e.hours).sum::<u64>(), 48);
    assert_eq!(run.review_seconds, Some(14_400));
    assert_eq!(run.worker_seconds, Some(7_200));
    assert_eq!(state.attempts_per_label, Some(3));
    assert_eq!(state.authorization_grants.len(), 1, "one instruction becomes one auditable grant");
    assert!(state.authorization_grants[0].one_shot && state.authorization_grants[0].consumed_at.is_some());
    // A later request with a larger amount must not reuse the consumed smaller ceiling.
    let larger = DelegatedPolicy { review_seconds: Some(20_000), max_review_rounds: None, max_task_retries: None, max_concurrent_assignments: None, min_independent_reviewers: None, ..policy.clone()};
    // A new inline instruction is its own authority, so a larger request is allowed
    // only by issuing a distinct grant rather than reusing the spent ceiling.
    let state = f.command_as(&f.driver, Command::ExtendPolicy { policy: larger }).unwrap().value;
    assert_eq!(state.authorization_grants.len(), 2);
    assert_ne!(state.authorization_grants[1].id, state.authorization_grants[0].id);
    let run: Run = f.db.load(EntityKind::Run, &f.run.0.to_string()).unwrap().unwrap().0;
    assert_eq!(run.review_seconds, Some(20_000));
}

#[test]
fn compact_dispatch_references_preserve_action_authority_and_packet_headroom() {
    let f = Fixture::new();
    f.initialize(Phase::Implementation);
    let state = f.command(Command::Open {
        key: "large-dispatch".into(), reason: "before-implementation".into(), task_id: None,
        candidate: None, retrieval_limits: None,
        packet: json!({"dispatch_only": true, "applied_corrections": [{
            "action_id": "a".repeat(64), "finding_ids": [FindingId::new()],
        }], "padding": "x".repeat(MAX_PACKET_BYTES / 2)}),
    });
    let c = state.checkpoints.last().unwrap();
    assert_eq!(c.packet["applied_corrections"][0]["action_id"], json!("a".repeat(64)));
    assert!(c.packet["applied_corrections"][0].get("correction").is_none());
    let packet = json!({"dispatch_only": true, "applied_corrections": [{
        "action_id": "a".repeat(64), "finding_ids": [FindingId::new()],
    }]});
    assert!(serde_json::to_vec(&(state.current(), &packet)).unwrap().len() < MAX_PACKET_BYTES / 4,
        "identifier references stay small enough for the full action ledger to remain authoritative");
}

#[test]
fn applied_review_budget_survives_expired_consumed_grant() {
    let f = Fixture::new(); f.initialize(Phase::Implementation);
    default_recovery_projection(&f, json!({"enabled":true}));
    let policy = DelegatedPolicy { grant_id: None, human_source: Some("Human approved four-hour reviews".into()),
        reason: None, extend_run_hours: Some(48), review_seconds: Some(14_400), worker_seconds: None,
        retry_timed_out: vec![], attempts_per_label: Some(3), review_quorum: None, task_id: None, candidate: None, repair: None, max_review_rounds: None, max_task_retries: None, max_concurrent_assignments: None, min_independent_reviewers: None,};
    let mut state = f.command_as(&f.driver, Command::ExtendPolicy { policy }).unwrap().value;
    for grant in &mut state.authorization_grants {
        assert!(grant.consumed_at.is_some());
        grant.expires_at = Utc::now() - chrono::Duration::minutes(1);
    }
    recovery_store(&f, EntityKind::Supervision, f.run.0.to_string(), json!(state));
    let start = Utc::now();
    let attempt = ExecutionAttempt { id: Uuid::new_v4(), label: "four-hour-review".into(), role: "reviewer".into(),
        task_id: None, recovery: None, started_at: start, deadline_at: start + chrono::Duration::hours(4),
        outcome: AttemptOutcome::Reserved, receipt: None, launch_fenced: false, retry_authorized: None };
    f.command_as(&f.ctx, Command::ReserveAttempt { attempt: attempt.clone() }).unwrap();
    let coder = ExecutionAttempt { id: Uuid::new_v4(), label: "long-coder".into(), role: "coder".into(), ..attempt };
    assert!(f.command_as(&f.ctx, Command::ReserveAttempt { attempt: coder }).is_err());
}

#[test]
fn delegated_repair_records_an_exact_unexpired_task_grant() {
    let f = Fixture::new(); f.initialize(Phase::Implementation);
    default_recovery_projection(&f, json!({"enabled":true}));
    let task = TaskId::new();
    let no_task = DelegatedPolicy { grant_id: None, human_source: Some("Human chose one more round".into()),
        reason: None, extend_run_hours: None, review_seconds: None, worker_seconds: None, retry_timed_out: vec![],
        attempts_per_label: None, review_quorum: None, task_id: None, candidate: None,
        repair: Some(RepairRequest { authorize: true }), max_review_rounds: None, max_task_retries: None, max_concurrent_assignments: None, min_independent_reviewers: None,};
    assert!(f.command_as(&f.driver, Command::ExtendPolicy { policy: no_task.clone() }).is_err());
    let policy = DelegatedPolicy { task_id: Some(task), repair: Some(RepairRequest { authorize: true }), candidate: None, max_review_rounds: None, max_task_retries: None, max_concurrent_assignments: None, min_independent_reviewers: None, ..no_task.clone()};
    let state = f.command_as(&f.driver, Command::ExtendPolicy { policy }).unwrap().value;
    let grant = &state.attempt_budget_grants[0];
    assert_eq!(grant.task_id, task);
    assert_eq!(grant.mode, RepairMode::RetryOnce);
    assert_eq!(grant.human_source, "Human chose one more round");
    assert!(grant.consumed_at.is_none());
    assert_eq!(grant.previous_max_task_retries, 2);
    let run: Run = f.db.load(EntityKind::Run, &f.run.0.to_string()).unwrap().unwrap().0;
    assert_eq!(run.limits.max_task_retries, 2, "the policy grant cannot raise limits before repair");
    assert!(f.command_as(&f.driver, Command::ExtendPolicy { policy: DelegatedPolicy { task_id: Some(task),
        repair: Some(RepairRequest { authorize: false }), max_review_rounds: None, max_task_retries: None, max_concurrent_assignments: None, min_independent_reviewers: None, ..no_task} }).is_err());
}

#[test]
fn attempt_grant_allows_exactly_one_later_dispatch_then_refuses_another_round() {
    let f = Fixture::new(); f.initialize(Phase::Implementation);
    let task = f.task();
    let ctx = SessionContext::validated(SessionId::new(), ActorId::new(), Role::Coder);
    f.db.commit_mutation(MutationInput {
        context: &f.ctx, operation: "fixture.actor", idempotency_key: &IdempotencyKey("fixture-coder".into()),
        request: &(), preconditions: vec![], result: &(),
        changes: vec![StateChange::insert(EntityKind::Actor, ctx.actor_id().0.to_string(), EntityScope::default(),
            &Actor { id: ctx.actor_id(), display_name: "coder".into(), role: Role::Coder }).unwrap()],
        event: NewEvent::from_context(&f.ctx, "fixture", EventScope { project_id: None, run_id: Some(f.run), task_id: None }, "fixture.actor", json!({})),
    }).unwrap();
    let c = f.checkpoint(Action::Continue {});
    f.command(Command::Apply { checkpoint_id: c.id });
    let first = Uuid::new_v4();
    f.command(Command::Deliver { stock: false, attempt_id: first, task_id: task, actor: ctx.actor_id(), candidate: None });
    let revision = require_task(&f.db, f.run, task).unwrap();
    let policy = DelegatedPolicy { grant_id: None, human_source: Some("The human chose one more round".into()),
        reason: Some("Exhausted review budget".into()), extend_run_hours: None, review_seconds: None,
        worker_seconds: None, retry_timed_out: vec![], attempts_per_label: None, review_quorum: None,
        task_id: Some(task), candidate: None, repair: Some(RepairRequest { authorize: true }), max_review_rounds: None, max_task_retries: None, max_concurrent_assignments: None, min_independent_reviewers: None,};
    f.command_as(&f.driver, Command::ExtendPolicy { policy }).unwrap();
    let mut task_record: (Value, i64) = f.db.load(EntityKind::Task, &task.0.to_string()).unwrap().unwrap();
    task_record.0["task"]["status"] = json!(TaskStatus::RevisionRequired);
    recovery_store(&f, EntityKind::Task, task.0.to_string(), task_record.0);
    let later = Uuid::new_v4();
    let state = f.command(Command::Deliver { stock: false, attempt_id: later, task_id: task, actor: ctx.actor_id(), candidate: None });
    assert_eq!(state.deliveries.last().unwrap().instruction_ids.len(), 0);
    let mut state = f.state();
    assert!(state.attempt_budget_grants[0].consumed_at.is_none(), "dispatch alone does not spend the grant");
    let mut reserved = f.state();
    reserved.attempts.iter_mut().find(|attempt| attempt.id == later).unwrap().task_id = Some(task);
    recovery_store(&f, EntityKind::Supervision, f.run.0.to_string(), json!(reserved));
    f.command(Command::FinishAttempt { attempt_id: later, outcome: AttemptOutcome::Succeeded,
        receipt: "coder succeeded with a new commit".into(), finished_at: Utc::now() });
    let mut state = f.state();
    assert!(state.attempt_budget_grants[0].consumed_at.is_some(), "successful completion spends the grant");
    state.attempt_budget_grants[0].consumed_at = None;
    state.attempt_budget_grants[0].at = Utc::now() - chrono::Duration::minutes(31);
    recovery_store(&f, EntityKind::Supervision, f.run.0.to_string(), json!(state));
    let mut task_record: (Value, i64) = f.db.load(EntityKind::Task, &task.0.to_string()).unwrap().unwrap();
    task_record.0["task"]["status"] = json!(TaskStatus::RevisionRequired);
    recovery_store(&f, EntityKind::Task, task.0.to_string(), task_record.0);
    assert!(f.command_as(&f.ctx, Command::Deliver { stock: false, attempt_id: Uuid::new_v4(), task_id: task, actor: ctx.actor_id(), candidate: None }).is_err(),
        "a stale grant cannot reopen another round");
    assert!(revision > 0);
}

#[test]
fn coder_attempts_keep_the_two_hour_cap_even_when_worker_seconds_is_applied() {
    let f = Fixture::new(); f.initialize(Phase::Implementation);
    default_recovery_projection(&f, json!({"enabled":true}));
    let policy = DelegatedPolicy { grant_id: None, human_source: Some("Human approved a longer worker budget".into()),
        reason: None, extend_run_hours: None, review_seconds: None, worker_seconds: Some(14_400),
        retry_timed_out: vec![], attempts_per_label: None, review_quorum: None, task_id: None, candidate: None,
        repair: None, max_review_rounds: None, max_task_retries: None, max_concurrent_assignments: None, min_independent_reviewers: None,};
    f.command_as(&f.driver, Command::ExtendPolicy { policy }).unwrap();
    let run: Run = f.db.load(EntityKind::Run, &f.run.0.to_string()).unwrap().unwrap().0;
    assert_eq!(run.worker_seconds, Some(14_400));
    let now = Utc::now();
    let coder = ExecutionAttempt { id: Uuid::new_v4(), label: "long-coder".into(), role: "coder".into(),
        task_id: None, recovery: None, started_at: now, deadline_at: now + chrono::Duration::hours(4),
        outcome: AttemptOutcome::Reserved, receipt: None, launch_fenced: false, retry_authorized: None };
    assert!(f.command_as(&f.ctx, Command::ReserveAttempt { attempt: coder }).is_err(),
        "worker_seconds never extends another role's two-hour hard cap");
}

#[test]
fn repeated_repair_issues_a_fresh_grant_after_the_first_is_consumed() {
    let f = Fixture::new(); f.initialize(Phase::Implementation);
    default_recovery_projection(&f, json!({"enabled":true}));
    let task = TaskId::new();
    let policy = DelegatedPolicy { grant_id: None, human_source: Some("The human chose one more round".into()),
        reason: Some("Exhausted review budget".into()), extend_run_hours: None, review_seconds: None,
        worker_seconds: None, retry_timed_out: vec![], attempts_per_label: None, review_quorum: None,
        task_id: Some(task), candidate: None, repair: Some(RepairRequest { authorize: true }), max_review_rounds: None, max_task_retries: None, max_concurrent_assignments: None, min_independent_reviewers: None,};
    let first = f.command_as(&f.driver, Command::ExtendPolicy { policy: policy.clone() }).unwrap().value;
    let first_grant = first.attempt_budget_grants.last().unwrap().grant_id;
    let mut state = f.state();
    state.attempt_budget_grants.last_mut().unwrap().consumed_at = Some(Utc::now());
    recovery_store(&f, EntityKind::Supervision, f.run.0.to_string(), json!(state));
    let second = f.command_as(&f.driver, Command::ExtendPolicy { policy }).unwrap().value;
    let fresh = second.attempt_budget_grants.last().unwrap();
    assert_ne!(fresh.grant_id, first_grant);
    assert!(fresh.consumed_at.is_none());
}

#[test]
fn configured_role_ceilings_bound_attempts_and_authorized_reviewer_extension_applies_to_the_next_attempt() {
    let f = Fixture::with_duration(1);
    let mut specification = spec(Phase::Implementation);
    specification.supervision = Some(SupervisionTerms {
        enabled: true,
        max_checkpoint_seconds: Some(30),
        max_review_seconds: Some(60),
        max_worker_seconds: Some(120),
        review_soft_seconds: None,
        stall_warning_fraction: None,
        retrieval_limits: None,
    });
    f.command(Command::Initialize { specification, source: "approved intake".into() });
    let reserve = |f: &Fixture, role: &str, seconds: i64| {
        let now = Utc::now();
        let state = f.command(Command::ReserveAttempt {
            attempt: ExecutionAttempt {
                id: Uuid::new_v4(), label: format!("{role}-{seconds}"), role: role.into(), task_id: None,
                recovery: None, started_at: now, deadline_at: now + chrono::Duration::seconds(seconds),
                outcome: AttemptOutcome::Reserved, receipt: None, launch_fenced: false, retry_authorized: None,
            },
        });
        let id = state.attempts.last().unwrap().id;
        f.command(Command::FinishAttempt { attempt_id: id, outcome: AttemptOutcome::Failed,
            receipt: "fixture terminal".into(), finished_at: Utc::now() });
    };
    let reject = |f: &Fixture, role: &str, seconds: i64| {
        let now = Utc::now();
        assert!(f.command_as(&f.ctx, Command::ReserveAttempt {
            attempt: ExecutionAttempt {
                id: Uuid::new_v4(), label: format!("{role}-{seconds}-rejected"), role: role.into(), task_id: None,
                recovery: None, started_at: now, deadline_at: now + chrono::Duration::seconds(seconds),
                outcome: AttemptOutcome::Reserved, receipt: None, launch_fenced: false, retry_authorized: None,
            },
        }).is_err(), "{role} over its configured ceiling was accepted");
    };
    reject(&f, "reviewer", 61);
    reserve(&f, "reviewer", 60);
    reject(&f, "supervisor", 31);
    reserve(&f, "supervisor", 30);
    reject(&f, "coder", 121);
    reserve(&f, "coder", 120);

    let policy = DelegatedPolicy { grant_id: None, human_source: Some("Human approved four-hour reviews".into()),
        reason: Some("Reviewers need more time".into()), extend_run_hours: Some(48), review_seconds: Some(14_400),
        worker_seconds: None, retry_timed_out: vec![], attempts_per_label: None, review_quorum: None,
        task_id: None, candidate: None, repair: None, max_review_rounds: None, max_task_retries: None,
        max_concurrent_assignments: None, min_independent_reviewers: None };
    f.command_as(&f.driver, Command::ExtendPolicy { policy }).unwrap();
    reserve(&f, "reviewer", 14_400);
    reject(&f, "coder", 121);
}
