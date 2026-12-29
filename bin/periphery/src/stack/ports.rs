//! Apply host-port overrides to a fully resolved Compose document.
use anyhow::{bail, Context};
use komodo_client::entities::stack::{Stack, StackPortOverride};
use serde_json::Value;
use std::{collections::HashSet, os::unix::fs::PermissionsExt, path::PathBuf};
use crate::config::periphery_config;

fn port(value: &Value) -> Option<u16> {
    value.as_u64().and_then(|v| u16::try_from(v).ok())
        .or_else(|| value.as_str().and_then(|v| v.parse().ok()))
        .filter(|v| *v != 0)
}

pub fn rewrite(config: &str, overrides: &[StackPortOverride]) -> anyhow::Result<Value> {
    let mut document: Value = serde_yaml_ng::from_str(config).context("Compose could not be read; update the source file")?;
    let services = document.get_mut("services").and_then(Value::as_object_mut).context("Compose services are missing")?;
    let mut keys = HashSet::new();
    for entry in overrides {
        if entry.published == 0 || entry.target == 0 || !["tcp", "udp"].contains(&entry.protocol.as_str()) {
            bail!("Ports must be 1–65535, with tcp or udp protocol");
        }
        if !keys.insert((entry.service.clone(), entry.target, entry.protocol.clone())) { bail!("Duplicate port mapping; review Ports & Links"); }
        let service = services.get_mut(&entry.service).context("A mapped service no longer exists; review Ports & Links")?;
        if service.get("network_mode").and_then(Value::as_str).is_some_and(|v| v == "host" || v.starts_with("service:") || v.starts_with("container:")) {
            bail!("Port mapping is incompatible with this network_mode; edit Compose");
        }
        let ports = service.get_mut("ports").and_then(Value::as_array_mut).context("Mapped service no longer publishes ports; review Compose")?;
        let matching: Vec<usize> = ports.iter().enumerate().filter(|(_, p)| {
            port(&p["target"]) == Some(entry.target) && p["protocol"].as_str().unwrap_or("tcp") == entry.protocol
        }).map(|(i, _)| i).collect();
        if matching.len() != 1 { bail!("Port mapping is ambiguous or the target changed; review Compose and Ports & Links"); }
        let p = &mut ports[matching[0]];
        // Preserve target, protocol, host_ip and all other Compose port options.
        p["published"] = Value::String(entry.published.to_string());
    }
    // Reject collisions with other services, including ports that were not overridden.
    let mut published: Vec<(u16, String, String)> = Vec::new();
    for service in services.values() {
        for p in service.get("ports").and_then(Value::as_array).into_iter().flatten() {
            if let Some(n) = port(&p["published"]) {
                let protocol = p["protocol"].as_str().unwrap_or("tcp").to_owned();
                let ip = p["host_ip"].as_str().unwrap_or("0.0.0.0").to_owned();
                let wildcard = |ip: &str| ["", "0.0.0.0", "::"].contains(&ip);
                if published.iter().any(|(other, proto, host)| *other == n && proto == &protocol && (host == &ip || wildcard(host) || wildcard(&ip))) {
                    bail!("Host port conflict inside this Compose application; choose another published port");
                }
                published.push((n, protocol, ip));
            }
        }
    }
    Ok(document)
}

pub fn apply(stack: &Stack, config: &str, storage_admin: bool) -> anyhow::Result<(String, PathBuf)> {
    apply_mode(stack, config, false, storage_admin)
}
pub fn apply_mode(stack: &Stack, config: &str, restore: bool, storage_admin: bool) -> anyhow::Result<(String, PathBuf)> {
    if stack.id.is_empty() || !stack.id.bytes().all(|b| b.is_ascii_alphanumeric()) { bail!("Invalid deployment ID"); }
    let mut document = rewrite(config, &stack.config.port_overrides)?;
    super::storage::apply(stack, &mut document, restore, storage_admin)?;
    super::network::rewrite(stack, &mut document)?;
    let resolved = serde_yaml_ng::to_string(&document)?;
    rewrite(&resolved, &[])?;
    // The generated document may contain secrets; keep it private and outside the Git checkout.
    let root = periphery_config().root_directory.join("port-overrides").join(&stack.id);
    std::fs::create_dir_all(&root)?;
    std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o700))?;
    super::releases::literal_strings(&mut document);
    let path = root.join("compose.yaml");
    super::releases::private_write(&path, serde_yaml_ng::to_string(&document)?.as_bytes())?;
    Ok((resolved, path))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn mapping() -> StackPortOverride { StackPortOverride { service: "web".into(), target: 80, protocol: "tcp".into(), published: 18082 } }
    const SOURCE: &str = "services:\n  web:\n    image: nginx\n    ports:\n      - target: 80\n        published: '18080'\n        host_ip: 127.0.0.1\n        protocol: tcp\n";
    #[test] fn replaces_only_published_port() {
        let doc = rewrite(SOURCE, &[mapping()]).unwrap();
        assert_eq!(doc["services"]["web"]["ports"][0]["published"], "18082");
        assert_eq!(doc["services"]["web"]["ports"][0]["host_ip"], "127.0.0.1");
        assert_eq!(doc["services"]["web"]["ports"][0]["target"], 80);
    }
    #[test] fn refuses_stale_or_duplicate_mappings() {
        let mut changed = mapping(); changed.target = 81;
        assert!(rewrite(SOURCE, &[changed]).is_err());
        assert!(rewrite(SOURCE, &[mapping(), mapping()]).is_err());
    }
    #[test] fn refuses_collisions_and_host_network() {
        let conflict = format!("{SOURCE}  other:\n    ports:\n      - target: 90\n        published: '18082'\n");
        assert!(rewrite(&conflict, &[mapping()]).is_err());
        assert!(rewrite(&SOURCE.replace("image: nginx", "network_mode: host"), &[mapping()]).is_err());
    }
}
