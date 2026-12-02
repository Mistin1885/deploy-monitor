use std::path::{Path, PathBuf};

use anyhow::Context;
use command::{
  CommandOptions, run_komodo_standard_command, run_standard_command,
};
use formatting::format_serror;
use komodo_client::entities::{
  RepoExecutionResponse, all_logs_success, update::Log,
};

use crate::{check_installed, get_commit_hash_log};

/// Write file, add, commit, force push.
/// Repo must be cloned.
pub async fn write_commit_file(
  commit_msg: &str,
  repo_dir: &Path,
  // relative to repo root
  relative_file_path: &Path,
  contents: &str,
  branch: &str,
) -> anyhow::Result<RepoExecutionResponse> {
  let mut res = RepoExecutionResponse {
    path: repo_dir.to_path_buf(),
    logs: Vec::new(),
    commit_hash: None,
    commit_message: None,
  };

  // Clean up the path by stripping any redundant `/./`
  let full_file_path = repo_dir
    .join(relative_file_path)
    .components()
    .collect::<PathBuf>();

  if let Some(parent) = full_file_path.parent() {
    tokio::fs::create_dir_all(parent).await.with_context(|| {
      format!("Failed to initialize file parent directory {parent:?}")
    })?;
  }

  tokio::fs::write(&full_file_path, contents)
    .await
    .with_context(|| {
      format!("Failed to write contents to {full_file_path:?}")
    })?;

  res.logs.push(Log::simple(
    "Write file",
    format!("File contents written to {full_file_path:?}"),
  ));

  commit_file_inner(
    &format!("[Deploy Monitor] {commit_msg}: update {}", relative_file_path.display()),
    &mut res,
    repo_dir,
    relative_file_path,
    branch,
  )
  .await;

  Ok(res)
}

/// Add file, commit, force push.
/// Repo must be cloned.
pub async fn commit_file(
  commit_msg: &str,
  repo_dir: &Path,
  // relative to repo root
  file: &Path,
  branch: &str,
) -> RepoExecutionResponse {
  commit_file_exact(&format!("[Deploy Monitor] {commit_msg}: update {}", file.display()), repo_dir, file, branch).await
}

/// Commit exactly the message shown in the confirmation dialog.
pub async fn commit_file_exact(commit_msg: &str, repo_dir: &Path, file: &Path, branch: &str) -> RepoExecutionResponse {
  let mut res = RepoExecutionResponse {
    path: repo_dir.to_path_buf(),
    logs: Vec::new(),
    commit_hash: None,
    commit_message: None,
  };

  commit_file_inner(commit_msg, &mut res, repo_dir, file, branch)
    .await;

  res
}

pub async fn commit_file_inner(
  commit_msg: &str,
  res: &mut RepoExecutionResponse,
  repo_dir: &Path,
  // relative to repo root
  file: &Path,
  branch: &str,
) {
  if let Err(e) = check_installed().await {
    res
      .logs
      .push(Log::error("Commit", format_serror(&e.into())));
    return;
  };

  ensure_global_git_config_set().await;

  let add_log = run_komodo_standard_command(
    "Add Files",
    format!("git --literal-pathspecs add -- {}", git_arg(&file.to_string_lossy())),
    CommandOptions::default().path(repo_dir),
  )
  .await;
  res.logs.push(add_log);
  if !all_logs_success(&res.logs) {
    return;
  }

  let commit_log = run_komodo_standard_command(
    "Commit",
    format!("git --literal-pathspecs commit -m {} -- {}", git_arg(commit_msg), git_arg(&file.to_string_lossy())),
    CommandOptions::default().path(repo_dir),
  )
  .await;

  if !commit_log.success {
    // The user may have nothing to commit, but still should continue push the changes
    if !commit_log.stdout.contains("nothing to commit") {
      res.logs.push(commit_log);
      return;
    }
  } else {
    res.logs.push(commit_log);
  }

  match get_commit_hash_log(repo_dir).await {
    Ok((log, hash, message)) => {
      res.logs.push(log);
      res.commit_hash = Some(hash);
      res.commit_message = Some(message);
    }
    Err(e) => {
      res.logs.push(Log::error(
        "Get commit hash",
        format_serror(&e.into()),
      ));
      return;
    }
  };

  let push_log = run_komodo_standard_command(
    "Push",
    format!("git push --set-upstream origin {}", git_arg(branch)),
    CommandOptions::default().path(repo_dir),
  )
  .await;

  res.logs.push(push_log);
}

/// Add, commit, and force push.
/// Repo must be cloned.
pub async fn commit_all(
  repo_dir: &Path,
  message: &str,
  branch: &str,
) -> RepoExecutionResponse {
  let mut res = RepoExecutionResponse {
    path: repo_dir.to_path_buf(),
    logs: Vec::new(),
    commit_hash: None,
    commit_message: None,
  };

  if let Err(e) = check_installed().await {
    res
      .logs
      .push(Log::error("Commit", format_serror(&e.into())));
    return res;
  };

  ensure_global_git_config_set().await;

  let add_log = run_komodo_standard_command(
    "Add Files",
    "git add -A",
    CommandOptions::default().path(repo_dir),
  )
  .await;
  res.logs.push(add_log);
  if !all_logs_success(&res.logs) {
    return res;
  }

  let commit_log = run_komodo_standard_command(
    "Commit",
    format!("git commit -m {}", git_arg(&format!("[Deploy Monitor] {message}"))),
    CommandOptions::default().path(repo_dir),
  )
  .await;
  res.logs.push(commit_log);
  if !all_logs_success(&res.logs) {
    return res;
  }

  match get_commit_hash_log(repo_dir).await {
    Ok((log, hash, message)) => {
      res.logs.push(log);
      res.commit_hash = Some(hash);
      res.commit_message = Some(message);
    }
    Err(e) => {
      res.logs.push(Log::error(
        "Get commit hash",
        format_serror(&e.into()),
      ));
      return res;
    }
  };

  let push_log = run_komodo_standard_command(
    "Push",
    format!("git push --set-upstream origin {}", git_arg(branch)),
    CommandOptions::default().path(repo_dir),
  )
  .await;
  res.logs.push(push_log);

  res
}

async fn ensure_global_git_config_set() {
  let res = run_standard_command(
    "git config --global --get user.email",
    CommandOptions::default(),
  )
  .await;
  if !res.success() {
    let _ = run_standard_command(
      "git config --global user.email komodo@komo.do",
      CommandOptions::default(),
    )
    .await;
  }
  let res = run_standard_command(
    "git config --global --get user.name",
    CommandOptions::default(),
  )
  .await;
  if !res.success() {
    let _ = run_standard_command(
      "git config --global user.name komodo",
      CommandOptions::default(),
    )
    .await;
  }
}

// The standard-command runner parses with shlex; quote arbitrary text as one argument.
fn git_arg(value: &str) -> String {
  format!("'{}'", value.replace('\'', "'\\''"))
}

#[cfg(test)]
mod tests {
  use super::*;

  #[tokio::test]
  async fn confirmed_message_and_single_file_reach_local_remote() {
    let nonce = std::time::SystemTime::now()
      .duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
    let root = std::env::temp_dir().join(format!("deploy-monitor-git-{}-{nonce}", std::process::id()));
    let repo = root.join("work");
    let remote = root.join("remote.git");
    std::fs::create_dir_all(&repo).unwrap();
    for args in [
      vec!["init", "--bare", remote.to_str().unwrap()],
      vec!["init", "-b", "main"],
      vec!["config", "user.email", "test@example.invalid"],
      vec!["config", "user.name", "Deploy Monitor Test"],
      vec!["remote", "add", "origin", remote.to_str().unwrap()],
      vec!["commit", "--allow-empty", "-m", "Initial"],
    ] {
      let result = std::process::Command::new("git").args(args).current_dir(&repo).output().unwrap();
      assert!(result.status.success(), "{}", String::from_utf8_lossy(&result.stderr));
    }
    let file = Path::new("Dockerfile 'quoted' [test]");
    std::fs::write(repo.join(file), "FROM scratch\n").unwrap();
    std::fs::write(repo.join("unrelated.txt"), "keep staged\n").unwrap();
    let staged = run_standard_command("git add unrelated.txt", CommandOptions::default().path(repo.as_path())).await;
    assert!(staged.success());
    let message = "[Deploy Monitor] 修正 '引號' \"quoted\" $HOME $(echo nope)\n\n保留多行訊息";
    let result = commit_file_exact(message, &repo, file, "main").await;
    assert!(all_logs_success(&result.logs), "{:?}", result.logs);
    let log = run_standard_command("git log -1 --format=%B main", CommandOptions::default().path(remote.as_path())).await;
    assert!(log.success());
    assert_eq!(log.stdout.trim_end(), message);
    let staged = run_standard_command("git diff --cached --name-only", CommandOptions::default().path(repo.as_path())).await;
    assert_eq!(staged.stdout.trim(), "unrelated.txt");
    std::fs::remove_dir_all(root).unwrap();
  }
}
