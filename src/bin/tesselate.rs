use clap::Parser;
use std::{process::ExitCode, sync::Arc};
use tesselate::{
    cli::{execute, prepare_state_dir, print_json, run_feature, Cli, Command},
    coordination::{application::Application, Coordination},
    core::SessionAuthenticator,
    mcp::serve_coordinator,
    persistence::Database,
};

#[tokio::main]
async fn main() -> ExitCode {
    let cli = Cli::parse();
    let state_dir = match cli.state_dir().and_then(|path| prepare_state_dir(&path)) {
        Ok(path) => path,
        Err(error) => return report(error),
    };
    if let Command::Status {
        watch,
        interval_ms,
        all,
    } = &cli.command
    {
        return match tesselate::status::run(&state_dir, *watch, *interval_ms, *all) {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => report(error),
        };
    }
    if let Command::Feature { action, request } = &cli.command {
        return match run_feature(&state_dir, cli.credential_file.as_deref(), *action, request.as_deref()) {
            Ok(status) => ExitCode::from(status.code().unwrap_or(2) as u8),
            Err(error) => report(error),
        };
    }
    let db = match Database::open(state_dir.join("coordinator.sqlite3")) {
        Ok(db) => db,
        Err(error) => return report(error),
    };
    let application = match Application::new(db, state_dir.join("worktrees")) {
        Ok(application) => Arc::new(application),
        Err(error) => return report(error),
    };
    if matches!(cli.command, Command::Serve) {
        let coordination: Arc<dyn Coordination> = application.clone();
        let authenticator: Arc<dyn SessionAuthenticator> = application;
        return match serve_coordinator(&state_dir, coordination, authenticator).await {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => report(error),
        };
    }
    match execute(
        &application,
        &state_dir,
        cli.credential_file.as_deref(),
        cli.command,
    ) {
        Ok(value) => match print_json(&value) {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => report(error),
        },
        Err(error) => report(error),
    }
}

fn report(error: impl std::fmt::Display) -> ExitCode {
    eprintln!("tesselate: {error}");
    ExitCode::from(2)
}
