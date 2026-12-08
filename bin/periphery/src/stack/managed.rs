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

fn copy_tree(root: &Path, source: &Path, dest: &Path, count: &mut usize, bytes: &mut u64) -> anyhow::Result<()> {
    std::fs::create_dir_all(dest)?;
    for entry in std::fs::read_dir(source)? {
        let entry = entry?;
        if entry.file_name() == ".git" { continue; }
        let metadata = entry.path().symlink_metadata()?;
        *count += 1; *bytes += metadata.len();
        if *count > 30000 || *bytes > 2 * 1024 * 1024 * 1024 { bail!("Source exceeds managed staging limits"); }
        if metadata.file_type().is_symlink() {
            let target = std::fs::read_link(entry.path())?;
            let resolved = entry.path().canonicalize().with_context(|| format!(
                "Source link '{}' is broken or cyclic. Review a source repair before deploying", entry.path().display()))?;
            if target.is_absolute() || !resolved.starts_with(root)
                || target.components().any(|c| c.as_os_str() == ".git")
                || resolved.strip_prefix(root)?.components().any(|c| c.as_os_str() == ".git") {
                bail!("Source link '{}' points outside the repository or into .git. Review a source repair before deploying", entry.path().display());
            }
            // A link that leaves the checkout and comes back can resolve inside
            // the original root but escape the relocated stage. Check every
            // traversal prefix, including prefixes through directory aliases.
            let mut prefix = entry.path().parent().unwrap().to_path_buf();
            for component in target.components() {
                prefix.push(component);
                let resolved_prefix = prefix.canonicalize()?;
                if !resolved_prefix.starts_with(root)
                    || resolved_prefix.strip_prefix(root)?.components().any(|c| c.as_os_str() == ".git") {
                    bail!("Source link '{}' traverses outside the repository or into .git. Review a source repair before deploying", entry.path().display());
                }
            }
            // Preserve the link itself, never recursively follow it while copying.
            std::os::unix::fs::symlink(target, dest.join(entry.file_name()))?;
        }
        else if metadata.is_dir() { copy_tree(root, &entry.path(), &dest.join(entry.file_name()), count, bytes)?; }
        else if metadata.is_file() { std::fs::copy(entry.path(), dest.join(entry.file_name()))?; }
        else { bail!("Only regular files and directories may be staged"); }
    }
    Ok(())
}

fn overlay_path(root: &Path, relative: &Path) -> anyhow::Result<PathBuf> {
    let mut path = root.to_path_buf();
    for part in relative.components() {
        path.push(part);
        if let Ok(meta) = std::fs::symlink_metadata(&path) {
            if meta.file_type().is_symlink() {
                bail!("Managed overlay '{}' would traverse or replace a source symlink. Review a source repair first", relative.display());
            }
        }
    }
    Ok(path)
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
    let source_root = root.canonicalize()?;
    let staged = (|| -> anyhow::Result<PathBuf> {
        copy_tree(&source_root, &source_root, &destination, &mut 0, &mut 0).context("Could not stage repository")?;
        let run = overlay_path(&destination, Path::new(&stack.config.run_directory))?;
        std::fs::create_dir_all(&run)?;
        for file in &stack.config.managed_files {
            let path = overlay_path(&run, Path::new(&file.path))?;
            if let Some(parent) = path.parent() { std::fs::create_dir_all(parent)?; }
            std::fs::write(path, &file.contents)?;
        }
        Ok(destination.clone())
    })();
    if staged.is_err() {
        // Only this new UUID stage is removed, never a checkout or runtime mount.
        let _ = std::fs::remove_dir_all(&destination);
    }
    staged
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
        assert!(copy_tree(&root.join("src"),&root.join("src"),&root.join("dest"),&mut 0,&mut 0).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn preserves_internal_links_without_following_and_blocks_overlay_aliases() {
        let root=std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let source=root.join("src"); let dest=root.join("dest");
        std::fs::create_dir_all(source.join("fixtures")).unwrap();
        std::fs::write(source.join("fixtures/file.txt"),"original").unwrap();
        std::os::unix::fs::symlink("fixtures",source.join("linked-dir")).unwrap();
        std::os::unix::fs::symlink("file.txt",source.join("fixtures/file link.txt")).unwrap();
        std::fs::create_dir_all(source.join("backend/internal/preview")).unwrap();
        std::os::unix::fs::symlink("../../../fixtures",source.join("backend/internal/preview/testdata")).unwrap();
        copy_tree(&source,&source,&dest,&mut 0,&mut 0).unwrap();
        assert_eq!(std::fs::read_link(dest.join("linked-dir")).unwrap(),PathBuf::from("fixtures"));
        assert_eq!(std::fs::read_to_string(dest.join("fixtures/file link.txt")).unwrap(),"original");
        assert_eq!(std::fs::read_to_string(dest.join("backend/internal/preview/testdata/file.txt")).unwrap(),"original");
        assert!(overlay_path(&dest,Path::new("linked-dir/Dockerfile")).is_err());
        assert!(overlay_path(&dest,Path::new("fixtures/file link.txt")).is_err());
        assert!(overlay_path(&dest,Path::new("new/Dockerfile")).is_ok());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn rejects_broken_cyclic_and_git_links() {
        for target in ["missing", "link", ".git/config"] {
            let root=std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
            let source=root.join("src");
            std::fs::create_dir_all(source.join(".git")).unwrap();
            std::fs::write(source.join(".git/config"),"private").unwrap();
            std::os::unix::fs::symlink(target,source.join("link")).unwrap();
            assert!(copy_tree(&source,&source,&root.join("dest"),&mut 0,&mut 0).is_err(),"{target}");
            std::fs::remove_dir_all(root).unwrap();
        }
    }
    #[test]
    fn rejects_links_that_leave_root_then_reenter() {
        for target in ["../src/file.txt", "alias/../src/file.txt"] {
            let root=std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
            let source=root.join("src");
            std::fs::create_dir_all(&source).unwrap();
            std::fs::write(source.join("file.txt"),"original").unwrap();
            std::os::unix::fs::symlink(".",source.join("alias")).unwrap();
            std::os::unix::fs::symlink(target,source.join("link")).unwrap();
            assert!(source.join("link").canonicalize().unwrap().starts_with(&source));
            assert!(copy_tree(&source,&source,&root.join("dest"),&mut 0,&mut 0).is_err(),"{target}");
            std::fs::remove_dir_all(root).unwrap();
        }
    }
}
