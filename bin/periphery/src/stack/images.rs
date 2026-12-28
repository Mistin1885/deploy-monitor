//! Server-local image inventory and non-forced image operations.
use std::collections::{BTreeMap, BTreeSet};
use anyhow::{Context, bail, ensure};
use komodo_client::entities::docker::image::ImageListItem;
use mogh_resolver::Resolve;
use periphery_client::api::docker::ManagedImages;
use serde_json::{Value, json};
use super::releases::{docker, retained_images};

static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn canonical(tag: &str) -> String {
    let tag = tag.strip_prefix("docker.io/").or_else(|| tag.strip_prefix("index.docker.io/")).unwrap_or(tag);
    tag.strip_prefix("library/").filter(|s| !s.contains('/')).unwrap_or(tag).to_owned()
}

fn validate_tag(tag: &str) -> anyhow::Result<()> {
    let (repo, version) = tag.rsplit_once(':').context("Enter repository:tag")?;
    ensure!(!repo.is_empty() && !repo.starts_with('-') && repo.len() <= 255 &&
        repo.bytes().all(|b| b.is_ascii_alphanumeric() || b"./_:-".contains(&b)) &&
        (1..=128).contains(&version.len()) && !version.starts_with(['.', '-']) &&
        version.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)),
        "Invalid repository or tag");
    Ok(())
}

fn protected(image: &ImageListItem, refs: &BTreeMap<String, Vec<String>>) -> BTreeSet<String> {
    std::iter::once(&image.id).chain(&image.tags)
        .filter_map(|key| refs.get(key)).flatten().cloned().collect()
}

fn removable(image: &ImageListItem, retained: bool) -> bool {
    !image.in_use && !retained
}

impl Resolve<crate::api::Args> for ManagedImages {
    async fn resolve(self, _: &crate::api::Args) -> anyhow::Result<String> {
        let request: Value = serde_json::from_str(&self.payload)?;
        let projects = request["projects"].as_array().context("Missing deployment map")?;
        manage(&request["input"], projects).await
    }
}

pub async fn manage(input: &Value, projects: &[Value]) -> anyhow::Result<String> {
    let op = input["op"].as_str().context("Missing operation")?;
    // A registry download must not stall inventory refreshes.
    let _guard = if op == "list" { None } else { Some(LOCK.lock().await) };
    let clients = crate::state::docker_client().load();
    let client = clients.iter().next().context("Docker unavailable")?;
    let containers = client.list_containers().await?;
    let images = client.list_images(&containers).await?;
    let refs = retained_images()?;
    let id = input["id"].as_str().unwrap_or_default();
    if matches!(op, "tag" | "pull") {
        let tag = input["tag"].as_str().context("Missing tag")?;
        validate_tag(tag)?;
        let target = canonical(tag);
        ensure!(!images.iter().flat_map(|i| &i.tags).chain(refs.keys()).any(|t| canonical(t) == target),
            "Tag already exists or is reserved by History");
        if op == "pull" {
            docker(&["image", "pull", "--", tag]).await?;
            return Ok(json!("Image pulled").to_string());
        }
        let image = images.iter().find(|i| i.id == id).context("Image changed or missing. Refresh and retry.")?;
        docker(&["image","tag","--",&image.id,tag]).await?;
        return Ok(json!("Tag added").to_string());
    }
    let mut rows = vec![];
    let mut candidates = BTreeSet::new();
    let mut blocked = false;
    let dangling_ids = if matches!(op,"list"|"prune") {
        docker(&["image","ls","--quiet","--no-trunc","--filter","dangling=true"]).await?
            .lines().map(str::to_owned).collect::<BTreeSet<_>>()
    } else { BTreeSet::new() };
    for image in &images {
        let owners = protected(image, &refs);
        let retained = !owners.is_empty();
        let dangling = image.tags.is_empty() && dangling_ids.contains(&image.id);
        if dangling && retained && !image.in_use { blocked = true }
        if dangling && removable(image, retained) { candidates.insert(image.id.clone()); }
        if op == "list" {
            let used: BTreeSet<_> = containers.iter()
                .filter(|c| c.image_id.as_ref() == Some(&image.id))
                .filter_map(|c| c.labels.get("com.docker.compose.project")).collect();
            let links = projects.iter().filter(|p| {
                p["project"].as_str().is_some_and(|name| used.iter().any(|s| s.as_str() == name)) ||
                p["id"].as_str().is_some_and(|key| owners.contains(key))
            }).collect::<Vec<_>>();
            rows.push(json!({"id":image.id,"tags":image.tags,"digests":image.digests,"created":image.created,
                "size":image.size,"in_use":image.in_use,"retained":retained,"dangling":dangling,"projects":links}));
        }
    }
    match op {
        "list" => Ok(json!({"rows":rows,"candidates":candidates,"blocked":blocked}).to_string()),
        "prune" => {
            ensure!(!blocked, "An untagged image belongs to History. Restore its tag before pruning.");
            if let Some(expected) = input.get("candidates") {
                ensure!(expected == &json!(candidates), "Prune candidates changed. Refresh and review again.");
            }
            if candidates.is_empty() { return Ok(json!("No dangling images to prune").to_string()) }
            let output = docker(&["image", "prune", "--force"]).await?;
            Ok(json!(output).to_string())
        }
        "delete" => {
            let image = images.iter().find(|i| i.id == id ||
                (input["legacy"] == true && i.tags.iter().any(|tag| tag == id)))
                .context("Image changed or missing. Refresh and retry.")?;

            ensure!(removable(image, !protected(image,&refs).is_empty()), "Image is in use or retained by History");
            if let Some(tags) = input.get("tags") {
                ensure!(tags == &json!(image.tags), "Tags changed. Refresh and review again.");
            }
            let target = if image.tags.len() > 1 {
                let tag = input["tag"].as_str().unwrap_or(id);
                ensure!(image.tags.iter().any(|t| t == tag), "Select a current tag");
                tag
            } else { image.id.as_str() };
            docker(&["image","rm","--no-prune","--",target]).await?;
            Ok(json!(if image.tags.len() > 1 { "Tag removed" } else { "Image deleted" }).to_string())
        }
        _ => bail!("Unknown image operation"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tag_validation_and_aliases() {
        assert!(validate_tag("registry.local:5000/team/web:v2").is_ok());
        for tag in ["--help", "repo", "app:bad tag", "app:-v", "foo:bar;id", "app@sha256:abc"] {
            assert!(validate_tag(tag).is_err());
        }
        assert_eq!(canonical("docker.io/library/alpine:v1"), canonical("alpine:v1"));
    }
    #[test]
    fn history_and_container_protection() {
        let mut i = ImageListItem { id:"id".into(), tags:vec!["web:v1".into()], ..Default::default() };
        let refs = BTreeMap::from([("id".into(),vec!["a".into()]),("web:v1".into(),vec!["b".into()])]);
        assert_eq!(protected(&i,&refs).len(),2);
        assert!(!removable(&i,true));
        assert!(removable(&i,false));

        i.tags.clear();
        i.in_use = true;
        assert!(!removable(&i,false));
        assert_eq!(protected(&i,&refs).len(),1);
    }
}
