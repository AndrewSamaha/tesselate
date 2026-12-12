use super::*;
struct Fixture {
    db: Database,
    ctx: SessionContext,
    driver: SessionContext,
    run: RunId,
}
impl Fixture {
    fn new() -> Self {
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
            driver: Some(DriverAttachment {
                actor_id: driver.actor_id(),
                session_id: driver.session_id(),
                attached_at: Utc::now(),
                detached_at: None,
            }),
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
            task_id: None,
            candidate: None,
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
        references: vec![],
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
    f.command(Command::Acknowledge {
        attempt_id: new,
        manifest_hash: d.manifest_hash.clone(),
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
    let implementation = spec(Phase::Implementation);
    let s = f.command(Command::Open {
        key: "implementation-authorization".into(), reason: "phase-transition".into(), task_id: None, candidate: None,
        packet: json!({"amendment":{"specification":implementation,"classification":Amendment::ImplementationAuthorization}}),
    });
    let checkpoint = s.checkpoints.last().unwrap();
    f.command(Command::Start {
        checkpoint_id: checkpoint.id,
    });
    f.command(Command::Propose {
        proposal: Proposal {
            checkpoint_id: checkpoint.id,
            spec_revision: checkpoint.spec_revision,
            evidence_version: checkpoint.evidence_version.clone(),
            candidate: None,
            decision: question(),
            finding_groups: vec![],
            summary: "Authorize the exact implementation preview".into(),
        },
    });
    f.command_as(
        &f.driver,
        Command::Resolve {
            checkpoint_id: checkpoint.id,
            spec_revision: checkpoint.spec_revision,
            evidence_version: checkpoint.evidence_version.clone(),
            choice: "change".into(),
            human_source: "Human approved the presented implementation scope and checks".into(),
        },
    )
    .unwrap();
    let mut different = implementation.clone();
    different.requirements[0].acceptance = "An unapproved behavior".into();
    assert!(f
        .command_as(
            &f.ctx,
            Command::Amend {
                specification: different,
                classification: Amendment::ImplementationAuthorization,
                source: "change".into()
            }
        )
        .is_err());
    let before: (Run, i64) =
        f.db.load(EntityKind::Run, &f.run.0.to_string())
            .unwrap()
            .unwrap();
    let amended = f.command(Command::Amend {
        specification: implementation,
        classification: Amendment::ImplementationAuthorization,
        source: "change".into(),
    });
    assert_eq!(amended.revisions.len(), 2);
    assert_eq!(amended.current().content.phase, Phase::Implementation);
    assert_eq!(amended.current().content.constraints, "No shared services");
    let after: (Run, i64) =
        f.db.load(EntityKind::Run, &f.run.0.to_string())
            .unwrap()
            .unwrap();
    assert_eq!(
        before, after,
        "spec authorization cannot reset or increase run budgets"
    );
}
