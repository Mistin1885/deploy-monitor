//! Immutable, host-local deployment image sets. Never exposes resolved secrets to Core.
use std::{collections::BTreeMap, path::{Path, PathBuf}, os::unix::fs::PermissionsExt, time::{SystemTime, UNIX_EPOCH, Duration}};
use anyhow::{Context, bail};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use komodo_client::entities::stack::{Stack, StackRelease, StackServiceNames};
use crate::{config::periphery_config, docker::compose::docker_compose};

#[derive(Default, Serialize, Deserialize)]
struct History { entries: Vec<StoredRelease>, #[serde(default)] used_versions: Vec<String> }
#[derive(Serialize, Deserialize)]
struct StoredRelease { release: StackRelease, project: String, image_ids: BTreeMap<String, String> }

fn root(stack: &Stack) -> anyhow::Result<PathBuf> {
    if stack.id.is_empty() || !stack.id.bytes().all(|b| b.is_ascii_alphanumeric()) { bail!("Invalid deployment ID"); }
    Ok(periphery_config().root_directory.join("release-history").join(&stack.id))
}
fn read(root: &Path) -> anyhow::Result<History> {
    let file = root.join("history.json");
    if !file.exists() { return Ok(History::default()); }
    serde_json::from_slice(&std::fs::read(file)?).context("Cannot read release history")
}
pub(super) fn private_write(path: &Path, data: &[u8]) -> anyhow::Result<()> {
    use std::{io::Write, os::unix::fs::OpenOptionsExt};
    let temporary = path.with_extension("pending");
    let mut f = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&temporary)?;
    f.write_all(data)?; f.sync_all()?;
    std::fs::rename(temporary, path)?;
    Ok(())
}
fn version_parts(value: &str) -> anyhow::Result<[u32; 3]> {
    let p: Vec<_> = value.split('.').collect();
    if p.len() != 3 || p.iter().any(|v| v.is_empty() || !v.bytes().all(|b| b.is_ascii_digit()) || (v.len()>1 && v.starts_with('0'))) {
        bail!("Version must be major.minor.patch, for example 1.0.0");
    }
    Ok([p[0].parse()?, p[1].parse()?, p[2].parse()?])
}
fn next_version(history: &History, custom: Option<&str>) -> anyhow::Result<String> {
    let version = if let Some(custom) = custom { version_parts(custom)?; custom.to_string() }
    else if let Some(last) = history.entries.last() {
        let [major, minor, patch] = version_parts(&last.release.version)?;
        format!("{major}.{minor}.{}", patch.checked_add(1).context("Version overflow; choose a new major/minor version")?)
    } else { "1.0.0".into() };
    if history.used_versions.contains(&version) { bail!("Version already used; choose a new version"); }
    Ok(version)
}
fn image_name_part(value: &str, fallback: &str) -> String {
    let normalized: String = value.chars().map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '-' }).collect();
    let slug = normalized.split('-').filter(|part| !part.is_empty()).collect::<Vec<_>>().join("-");
    let bounded: String = slug.chars().take(48).collect();
    let bounded = bounded.trim_matches('-');
    if bounded.is_empty() { fallback.into() } else { bounded.into() }
}
fn release_image_tag(stack_id: &str, stack_name: &str, service: &str, image_id: &str, sequence: u32, created_at: i64) -> anyhow::Result<String> {
    let time = chrono::DateTime::from_timestamp_millis(created_at).context("Invalid release timestamp")?;
    let taipei = chrono::FixedOffset::east_opt(8 * 3600).context("Invalid release timezone")?;
    let date = time.with_timezone(&taipei).format("%Y%m%d");
    // Include deployment identity and the original service name so identical images
    // and names that normalize to the same slug cannot overwrite another stack's tag.
    let digest = data_encoding::HEXLOWER.encode(&Sha256::digest(format!("{stack_id}\0{service}\0{image_id}")));
    Ok(format!("{}/{}-{date}-{}:r{sequence}", image_name_part(stack_name, "deployment"), image_name_part(service, "service"), &digest[..12]))
}
pub fn validate(stack: &Stack, custom: Option<&str>) -> anyhow::Result<()> {
    next_version(&read(&root(stack)?)?, custom)?;
    Ok(())
}
pub(super) async fn docker(args: &[&str]) -> anyhow::Result<String> {
    let mut command = tokio::process::Command::new("docker");
    command.args(args).kill_on_drop(true);
    let output = tokio::time::timeout(Duration::from_secs(600), command.output()).await??;
    // Only these image commands use this helper. Never print successful inspect/config
    // output. The caller sanitizes error text with the deployment's secret replacers.
    if !output.status.success() {
        let detail: String = String::from_utf8_lossy(&output.stderr).chars().take(4096).collect();
        bail!("Docker release {} failed (exit {}): {}", args.iter().take(2).copied().collect::<Vec<_>>().join(" "), output.status.code().map_or_else(|| "signal".into(), |c| c.to_string()), detail.trim());
    }
    Ok(String::from_utf8(output.stdout)?.trim().to_string())
}
/// Image-only services need a local image before release capture, even when
/// Auto Pull is off. Existing local images are preserved; built services are not pulled.
pub(super) fn image_only_references(config: &str) -> anyhow::Result<Vec<String>> {
    let document: Value = serde_yaml_ng::from_str(config).context("Invalid resolved Compose document")?;
    let services = document.get("services").and_then(Value::as_object).context("Compose must define services")?;
    Ok(services.values().filter(|s| s.get("build").is_none_or(Value::is_null))
        .filter_map(|s| s.get("image").and_then(Value::as_str).map(str::to_owned)).collect())
}

pub async fn ensure_image_only(config: &str) -> anyhow::Result<Vec<String>> {
    let mut pulled = Vec::new();
    for image in image_only_references(config)? {
        let inspect = docker(&["image", "inspect", "--format", "{{.Id}}", &image]).await;
        if let Err(error) = inspect {
            // Authentication/daemon errors are not evidence of a missing image.
            if !error.to_string().to_lowercase().contains("no such image") { return Err(error); }
            docker(&["pull", &image]).await.context("Could not prepare missing image-only service before retaining release")?;
            pulled.push(image);
        }
    }
    Ok(pulled)
}

// Compose normally escapes dollars in `config` output already. Preserve those
// pairs and only escape unmatched dollars; rendering the snapshot must be idempotent.
pub(super) fn literal_strings(value: &mut Value) {
    match value {
        Value::String(s) => {
            let mut result = String::with_capacity(s.len());
            let mut chars = s.chars().peekable();
            while let Some(c) = chars.next() {
                result.push(c);
                if c == '$' {
                    result.push('$');
                    if chars.peek() == Some(&'$') { chars.next(); }
                }
            }
            *s = result;
        }
        Value::Array(v) => v.iter_mut().for_each(literal_strings),
        Value::Object(v) => v.values_mut().for_each(literal_strings),
        _ => (),
    }
}
pub async fn capture(stack: &Stack, config: &str, custom: Option<&str>, commit_hash: Option<String>) -> anyhow::Result<(StackRelease, Vec<StackRelease>, PathBuf)> {
    let root = root(stack)?;
    std::fs::create_dir_all(&root)?;
    std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o700))?;
    let mut history = read(&root)?;
    let version = next_version(&history, custom)?;
    let sequence = history.entries.last().map_or(Ok(1), |e| e.release.sequence.checked_add(1).context("Release sequence overflow"))?;
    let created_at = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as i64;
    let mut config: Value = serde_yaml_ng::from_str(config).context("Invalid resolved Compose document")?;
    let services = config.get_mut("services").and_then(Value::as_object_mut).context("Compose must define services")?;
    if services.is_empty() { bail!("No services to retain"); }
    let project = stack.project_name(true);
    let mut images = BTreeMap::new();
    let mut image_ids = BTreeMap::new();
    // Inspect all images before modifying any tags.
    for (service, definition) in services.iter() {
        if !service.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') { bail!("Unsupported service name"); }
        let default_image = format!("{project}-{service}");
        let image = definition.get("image").and_then(Value::as_str).unwrap_or(&default_image);
        let id = docker(&["image", "inspect", "--format", "{{.Id}}", image]).await?;
        image_ids.insert(service.clone(), id);
    }
    for (service, definition) in services.iter_mut() {
        let tag = release_image_tag(&stack.id, &stack.name, service, &image_ids[service], sequence, created_at)?;
        docker(&["image", "tag", &image_ids[service], &tag]).await?;
        let def = definition.as_object_mut().context("Invalid service definition")?;
        def.remove("build");
        def.insert("image".into(), Value::String(tag.clone()));
        def.insert("pull_policy".into(), Value::String("never".into()));
        images.insert(service.clone(), tag);
    }
    let release = StackRelease {
        version, sequence,
        created_at,
        commit_hash, server_id: stack.config.server_id.clone(), images,
    };
    literal_strings(&mut config);
    let file = root.join(format!("{sequence}.json"));
    private_write(&file, &serde_json::to_vec_pretty(&config)?)?;
    history.used_versions.push(release.version.clone());
    history.entries.push(StoredRelease { release: release.clone(), project, image_ids });
    let expired = if history.entries.len() > 5 { Some(history.entries.remove(0)) } else { None };
    private_write(&root.join("history.json"), &serde_json::to_vec(&history)?)?;
    if let Some(expired) = expired {
        let _ = std::fs::remove_file(root.join(format!("{}.json", expired.release.sequence)));
        // Remove only our own obsolete tags. Never force-remove an image or prune user images.
        for tag in expired.release.images.values() { let _ = docker(&["image", "rm", tag]).await; }
    }
    Ok((release, history.entries.into_iter().rev().map(|e| e.release).collect(), file))
}
pub async fn restore(stack: &Stack, version: &str, storage_admin: bool) -> anyhow::Result<(StackRelease, Vec<StackRelease>, Vec<StackServiceNames>, bool)> {
    version_parts(version)?;
    let root = root(stack)?;
    let history = read(&root)?;
    let entry = history.entries.iter().find(|e| e.release.version == version).context("Version is not retained on this server")?;
    if entry.release.server_id != stack.config.server_id { bail!("Version belongs to a different server"); }
    if entry.project != stack.project_name(false) || entry.project != stack.project_name(true) { bail!("Project name changed; restore its original name before deploying this version"); }
    for (service, tag) in &entry.release.images {
        let id = docker(&["image", "inspect", "--format", "{{.Id}}", tag]).await?;
        if entry.image_ids.get(service) != Some(&id) { bail!("Retained image was changed; refusing to deploy it"); }
    }
    let mut snapshot = root.join(format!("{}.json", entry.release.sequence));
    if !snapshot.is_file() { bail!("Retained Compose snapshot is missing"); }
    // Preserve immutable images and historical ports, but enforce current ingress policy.
    { // History cannot restore direct host-port exposure.
        let mut current = stack.clone(); current.config.port_overrides.clear();
        let (config, path) = super::ports::apply_mode(&current, &std::fs::read_to_string(&snapshot)?, true, storage_admin)?;
        super::network::prepare(&current, &config).await?;
        snapshot = path;
    }
    let mut services = Vec::new();
    crate::docker::compose::parse_compose_services(&std::fs::read_to_string(&snapshot)?, &entry.project, &mut services)?;
    let release = entry.release.clone();
    let parts: Vec<_> = docker_compose().split_whitespace().collect();
    let mut command = tokio::process::Command::new(parts[0]);
    command.args(&parts[1..]).arg("-p").arg(&entry.project).arg("-f").arg(snapshot)
        .args(["up", "-d", "--no-build", "--pull", "never", "--remove-orphans"]).kill_on_drop(true);
    let success = tokio::time::timeout(Duration::from_secs(600), command.output()).await??.status.success();
    Ok((release, history.entries.into_iter().rev().map(|e| e.release).collect(), services, success))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn readable_image_names_use_taipei_date_and_keep_sequence() {
        let time = chrono::DateTime::parse_from_rfc3339("2026-12-02T16:30:00Z").unwrap().timestamp_millis();
        let tag = release_image_tag("stack1", "My APP / Demo", "Web_API", "sha256:abc", 7, time).unwrap();
        assert!(tag.starts_with("my-app-demo/web-api-20261203-"));
        assert!(tag.ends_with(":r7"));
        let hash = tag.strip_suffix(":r7").unwrap().rsplit('-').next().unwrap();
        assert_eq!(hash.len(), 12);
        assert!(hash.bytes().all(|c| c.is_ascii_hexdigit()));
        assert_eq!(tag, release_image_tag("stack1", "My APP / Demo", "Web_API", "sha256:abc", 7, time).unwrap());
        assert_ne!(tag, release_image_tag("stack2", "My APP / Demo", "Web_API", "sha256:abc", 7, time).unwrap());
        assert_ne!(tag, release_image_tag("stack1", "My APP / Demo", "Web-API", "sha256:abc", 7, time).unwrap());
        assert_ne!(tag, release_image_tag("stack1", "My APP / Demo", "Web_API", "sha256:def", 7, time).unwrap());
        assert_eq!(image_name_part("測試", "deployment"), "deployment");
        assert_eq!(image_name_part(&"x".repeat(300), "deployment").len(), 48);
    }
    #[test] fn legacy_image_history_remains_readable() {
        let raw = r#"{"entries":[{"release":{"version":"1.0.0","sequence":1,"created_at":0,"commit_hash":null,"server_id":"local","images":{"web":"bu18-rd2/stack1/service-0:r1"}},"project":"demo","image_ids":{"web":"sha256:abc"}}]}"#;
        let history: History = serde_json::from_str(raw).unwrap();
        assert_eq!(history.entries[0].release.images["web"], "bu18-rd2/stack1/service-0:r1");
        assert_eq!(next_version(&history, None).unwrap(), "1.0.1");
        assert_eq!(next_version(&history, Some("2.0.0")).unwrap(), "2.0.0");
    }
    #[test] fn only_prepares_image_only_services() {
        let config = "services:\n  web:\n    image: nginx:alpine\n  app:\n    image: own:local\n    build: {context: .}\n";
        assert_eq!(image_only_references(config).unwrap(), vec!["nginx:alpine"]);
    }
    #[test] fn validates_versions() {
        assert!(version_parts("1.2.3").is_ok());
        for v in ["../1", "01.2.3", "1.2", "1.2.3;id", "1.-2.3", ""] { assert!(version_parts(v).is_err()); }
        assert_eq!(next_version(&History::default(), None).unwrap(), "1.0.0");
    }
    #[test] fn escapes_resolved_environment() {
        let mut v = serde_json::json!({"environment":{"PASSWORD":"a$b${c}"}});
        literal_strings(&mut v);
        assert_eq!(v["environment"]["PASSWORD"], "a$$b$${c}");
        literal_strings(&mut v);
        assert_eq!(v["environment"]["PASSWORD"], "a$$b$${c}");
        let mut escaped = serde_json::json!({"command":"echo $$HOME $$$$VALUE"});
        literal_strings(&mut escaped);
        assert_eq!(escaped["command"], "echo $$HOME $$$$VALUE");
    }
    #[test] fn rejects_reused_version() {
        let h = History { used_versions: vec!["1.0.0".into()], ..Default::default() };
        assert!(next_version(&h, Some("1.0.0")).is_err());
    }
}

/// Include offline and removed projects too. Never depend on the caller's visibility.
pub(super) fn retained_images() -> anyhow::Result<BTreeMap<String, Vec<String>>> {
    let root = periphery_config().root_directory.join("release-history");
    let mut refs = BTreeMap::<String, Vec<String>>::new();
    if root.try_exists()? {
        for dir in std::fs::read_dir(root)? {
            let dir = dir?;
            if !dir.file_type()?.is_dir() { continue }
            let project = dir.file_name().to_string_lossy().into_owned();
            for entry in read(&dir.path())?.entries {
                for key in entry.image_ids.values().chain(entry.release.images.values()) {
                    refs.entry(key.clone()).or_default().push(project.clone());
                }
            }
        }
    }
    Ok(refs)
}
