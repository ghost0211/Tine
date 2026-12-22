use std::path::Path;

use crate::cli::GitCommandRunner;
use crate::error::Result;
use crate::parse::status_v2::parse_status_v2_z;
use crate::types::StatusSummary;

/// Runs `git status --porcelain=v2 -z -uall --branch` (read-only, with `GIT_OPTIONAL_LOCKS=0`).
pub async fn get_status(runner: &GitCommandRunner, workdir: &Path) -> Result<StatusSummary> {
    let output = runner
        .run_read(
            workdir,
            &["status", "--porcelain=v2", "-z", "-uall", "--branch"],
        )
        .await?;
    Ok(parse_status_v2_z(&output.stdout))
}
