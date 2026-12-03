//! Copy the checkout before overlaying platform-owned deployment files.
//! Never dirty the cached Git checkout or delete application data.
use std::path::{Component, Path, PathBuf};
use anyhow::{bail, Context};
use komodo_client::entities::{FileContents, stack::Stack};

pub fn validate_path(path: &str) -> anyhow::Result<()> {
    if path.is_empty() || path.contains('\\') || path.chars().any(char::is_control)
        || Path::new(path).components().any(|c| !matches!(c, Component::Normal(_)))
        || Path::new(path).components().any(|c| c.as_os_str() == ".git") {
        bail!("Managed file path must stay within the source directory");
    }
    Ok(())
}

fn copy_tree(source: &Path, dest: &Path, count: &mut usize, bytes: &mut u64) -> anyhow::Result<()> {
    std::fs::create_dir_all(dest)?;
    for entry in std::fs::read_dir(source)? {
        let entry = entry?;
        if entry.file_name() == ".git" { continue; }
        let metadata = entry.path().symlink_metadata()?;
        if metadata.file_type().is_symlink() { bail!("Platform-managed source staging does not follow symlinks. Use repository-managed deployment files for this project."); }
        *count += 1; *bytes += metadata.len();
        if *count > 30000 || *bytes > 2 * 1024 * 1024 * 1024 { bail!("Source exceeds managed staging limits"); }
        if metadata.is_dir() { copy_tree(&entry.path(), &dest.join(entry.file_name()), count, bytes)?; }
        else if metadata.is_file() { std::fs::copy(entry.path(), dest.join(entry.file_name()))?; }
        else { bail!("Only regular files and directories may be staged"); }
    }
    Ok(())
}

pub fn stage(root: &Path, stack: &Stack) -> anyhow::Result<PathBuf> {
    if stack.config.managed_files.is_empty() { return Ok(root.to_path_buf()); }
    if stack.config.files_on_host || !stack.config.linked_repo.is_empty() || !stack.config.swarm_id.is_empty() { bail!("Managed files require a direct Git repository on a Server"); }
    if !stack.config.run_directory.is_empty() && stack.config.run_directory != "." { validate_path(&stack.config.run_directory)?; }
    if stack.config.managed_files.len() > 12 { bail!("Too many managed files"); }
    for FileContents {path,contents} in &stack.config.managed_files {
        validate_path(path)?;
        if contents.len() > 64000 { bail!("Managed file exceeds 64 KB"); }
    }
    let destination = crate::config::periphery_config().stack_dir()
        .join(".assistant-sources").join(&stack.id).join(uuid::Uuid::new_v4().to_string());
    copy_tree(root, &destination, &mut 0, &mut 0).context("Could not stage repository")?;
    let run = destination.join(&stack.config.run_directory);
    std::fs::create_dir_all(&run)?;
    for file in &stack.config.managed_files {
        let path = run.join(&file.path);
        if let Some(parent) = path.parent() { std::fs::create_dir_all(parent)?; }
        std::fs::write(path, &file.contents)?;
    }
    Ok(destination)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn paths_cannot_escape() {
        for p in ["../Dockerfile", "/tmp/x", ".git/config", "x/../x", "x\\x", ""] { assert!(validate_path(p).is_err(), "{p}"); }
        assert!(validate_path("deploy/Dockerfile").is_ok());
    }
    #[test]
    fn rejects_symlinks() {
        let root=std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::os::unix::fs::symlink("/tmp",root.join("src/link")).unwrap();
        assert!(copy_tree(&root.join("src"),&root.join("dest"),&mut 0,&mut 0).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
}
