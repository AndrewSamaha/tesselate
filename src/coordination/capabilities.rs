//! Role capability ceiling. Resource ownership and assignment checks still apply.
use crate::core::{CoreError, CoreResult, Role, SessionContext};

pub fn allows(role: Role, operation: &str) -> bool {
    use Role::*;
    let roles: &[Role] = match operation {
        "workflow.repair" => &[Driver],
        "supervision.snapshot" => &[Supervisor, Driver, Cli],
        "supervision.command" => &[Supervisor, Driver],
        "workspaces.request" => &[Supervisor, Coder],
        "reviews.submit" => &[Supervisor, Reviewer],
        "reviews.disposition" | "tasks.disposition" | "tasks.repair" | "runs.complete" => &[Supervisor],
        "tasks.claim" | "tasks.submit" => &[Supervisor, Coder],
        "runs.select_candidate" | "runs.driver.attach" | "runs.driver.detach" | "runs.driver.decision" => &[Supervisor, Driver],
        "runs.list" => &[Supervisor, Driver, Coder, Reviewer, Cli],
        "messages.send" | "messages.read" => &[Supervisor, Driver, Coder, Reviewer],
        "human.request" => &[Supervisor, Driver],
        "human.list" => &[Supervisor, Driver, Cli],
        "human.resolve" => &[Supervisor, Cli],
        // Mechanical replacements for existing single-role checks.
        "supervisor" => &[Supervisor],
        "coder" => &[Coder],
        "reviewer" => &[Reviewer],
        _ => &[],
    };
    roles.contains(&role)
}

pub fn require(ctx: &SessionContext, operation: &str) -> CoreResult<()> {
    if allows(ctx.role(), operation) { Ok(()) } else { Err(CoreError::Forbidden) }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn driver_boundary() {
        for op in ["workspaces.request", "reviews.submit", "reviews.disposition", "tasks.claim", "tasks.submit", "tasks.disposition", "tasks.repair", "runs.complete"] {
            assert!(!allows(Role::Driver, op), "{op}");
            assert!(allows(Role::Supervisor, op), "{op}");
        }
        for op in ["runs.list", "runs.select_candidate", "messages.send", "messages.read", "human.request", "human.list", "runs.driver.attach", "runs.driver.detach", "workflow.repair"] {
            assert!(allows(Role::Driver, op), "{op}");
        }
        assert!(!allows(Role::Driver, "unknown"));
        assert!(!allows(Role::Driver, "human.resolve"));
    }
}
