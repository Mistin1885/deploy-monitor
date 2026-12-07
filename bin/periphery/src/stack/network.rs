//! Same-host ingress and optional private Hub notification connectivity.
//! No Hub HTTP requests, no Docker socket exposure to applications, no host firewall edits.
use anyhow::{bail, Context};
use komodo_client::entities::stack::Stack;
use serde_json::{json, Value};
use std::time::Duration;
pub const NOTIFY_NETWORK: &str = "service-hub-notify";
const KEY: &str = "service_hub_notifications";

pub fn rewrite(stack: &Stack, document: &mut Value) -> anyhow::Result<()> {
    let gateway = true; // Platform policy; legacy metadata cannot opt out.
    let selected = &stack.config.hub_notify_services;
    if !gateway && selected.is_empty() { return Ok(()); }
    if gateway {
        for network in document.get("networks").and_then(Value::as_object).into_iter().flat_map(|n| n.values()) {
            if network["external"] == true && network["name"] != NOTIFY_NETWORK { bail!("Gateway networking requires managed bridge networks; external networks need manual review"); }
            if network.get("driver").and_then(Value::as_str).is_some_and(|d| d != "bridge") { bail!("Gateway networking only supports bridge networks"); }
            validate_options(&network["driver_opts"])?;
        }
    }
    let services = document.get_mut("services").and_then(Value::as_object_mut).context("Compose services are missing")?;
    for name in selected { if !services.contains_key(name) { bail!("Notification service {name} no longer exists; review Ports & Links"); } }
    for (name, service) in services.iter_mut() {
        let notify = selected.contains(name);
        if !gateway && !notify { continue; }
        if let Some(mode) = service.get("network_mode").and_then(Value::as_str) {
            // Networkless databases using Unix sockets remain isolated. They cannot send notifications.
            if mode != "none" || notify || service.get("ports").and_then(Value::as_array).is_some_and(|p| !p.is_empty()) {
                bail!("Service {name}: host/shared networking is prohibited. Use a bridge, or none without published ports or Hub notifications.");
            }
        }
        if service["network_mode"] != "none" {
            let extra = service.as_object_mut().context("Invalid service")?.entry("extra_hosts").or_insert_with(|| json!({}));
            if extra.is_array() {
                let mut map = serde_json::Map::new();
                for item in extra.as_array().unwrap() {
                    let item = item.as_str().context("Invalid extra_hosts entry")?;
                    let (key, value) = item.split_once('=').or_else(|| item.split_once(':')).context("Invalid extra_hosts entry")?;
                    map.insert(key.into(), json!(value));
                }
                *extra = Value::Object(map);
            }
            extra.as_object_mut().context("Invalid resolved extra_hosts")?
                .entry("host.docker.internal").or_insert(json!("host-gateway"));
        }
        if gateway && (service["privileged"] == true || service.get("cap_add").and_then(Value::as_array).is_some_and(|v| !v.is_empty())) {
            bail!("Service {name}: privileged/capability access requires manual network review");
        }
        if gateway {
            if let Some(ports) = service.get_mut("ports").and_then(Value::as_array_mut) {
                for p in ports {
                    if !p.is_object() { bail!("Expected resolved Compose port objects"); }
                    let published = p.get("published").map(|v| v.as_str().map(str::to_owned).unwrap_or_else(|| v.to_string())).unwrap_or_default();
                    if published.is_empty() || published == "0" {
                        // Restrict dynamic allocations too, independent of the host's ephemeral range.
                        p["published"] = json!("10000-65535");
                    } else { validate_published(&published)?; }
                    p["host_ip"] = json!("127.0.0.1");
                }
            }
        }
        if notify {
            if name == NOTIFY_NETWORK || service["hostname"] == NOTIFY_NETWORK || service["container_name"] == NOTIFY_NETWORK { bail!("The notification API hostname is reserved for Service Hub"); }
            let obj = service.as_object_mut().context("Invalid service")?;
            let networks = obj.entry("networks").or_insert_with(|| json!({"default":null}));
            if networks.is_array() {
                let mut map=serde_json::Map::new();
                for n in networks.as_array().unwrap() { map.insert(n.as_str().context("Invalid network name")?.to_owned(),Value::Null); }
                *networks=Value::Object(map);
            }
            let networks=networks.as_object_mut().context("Expected resolved Compose networks")?;
            for network in networks.values() {
                if network["aliases"].as_array().is_some_and(|a| a.iter().any(|a| a == NOTIFY_NETWORK)) { bail!("Notification API network alias is reserved for Service Hub"); }
            }
            // Replace options for this reserved network rather than inheriting aliases/IPs.
            networks.insert(KEY.into(),Value::Null);
            let env=obj.entry("environment").or_insert_with(|| json!({})).as_object_mut().context("Expected resolved Compose environment")?;
            env.insert("SERVICE_HUB_NOTIFY_URL".into(),json!("http://service-hub-notify:8080/api/v1/notifications"));
            env.insert("SERVICE_HUB_DEPLOYMENT_ID".into(),json!(stack.id));
            // Per-service bearer tokens belong in the app's secret/environment settings.
        }
    }
    if !selected.is_empty() {
        let networks=document.as_object_mut().unwrap().entry("networks").or_insert_with(|| json!({})).as_object_mut().context("Invalid Compose networks")?;
        networks.entry("default").or_insert(Value::Null);
        networks.insert(KEY.into(),json!({"external":true,"name":NOTIFY_NETWORK}));
    }
    Ok(())
}
pub fn validate_published(value: &str) -> anyhow::Result<()> {
    let parts: Vec<_> = value.split('-').collect();
    let start: u16 = parts[0].parse().context("Invalid published host port")?;
    let end: u16 = if parts.len() == 2 { parts[1].parse().context("Invalid published port range")? } else { start };
    if parts.len() > 2 || start == 0 || end < start { bail!("Invalid published host port range"); }
    if start <= 9100 && end >= 9000 { bail!("Host ports 9000–9100 are reserved for the gateway"); }
    Ok(())
}
fn validate_options(options: &Value) -> anyhow::Result<()> {
    for key in ["com.docker.network.bridge.gateway_mode_ipv4","com.docker.network.bridge.gateway_mode_ipv6"] {
        if options.get(key).and_then(Value::as_str).is_some_and(|v| v != "nat") { bail!("Routed/unprotected Docker bridge modes bypass loopback ingress protection"); }
    }
    if options.get("com.docker.network.bridge.trusted_host_interfaces").and_then(Value::as_str).is_some_and(|v| !v.is_empty()) { bail!("Direct-routing trusted interfaces require manual network review"); }
    Ok(())
}
async fn docker(args: &[&str]) -> anyhow::Result<std::process::Output> {
    let mut cmd=tokio::process::Command::new("docker"); cmd.args(args).kill_on_drop(true);
    Ok(tokio::time::timeout(Duration::from_secs(15),cmd.output()).await.context("Docker network check timed out")??)
}
pub async fn prepare(stack: &Stack, config: &str) -> anyhow::Result<()> {
    let doc: Value=serde_yaml_ng::from_str(config)?;
    { // Mandatory for all managed deployments, including legacy records.
        let version=docker(&["version","--format","{{.Server.Version}}"]).await?;
        let text=String::from_utf8_lossy(&version.stdout);
        if !version.status.success() || text.trim().split('.').next().and_then(|v| v.parse::<u32>().ok()).unwrap_or(0) < 28 {
            bail!("Gateway-only port binding requires Docker Engine 28 or newer (older engines can expose localhost ports to the LAN)");
        }
        // Existing Compose networks may predate the desired document. Inspect them too.
        for network in doc["networks"].as_object().into_iter().flat_map(|m| m.values()) {
            if let Some(name)=network["name"].as_str() {
                let output=docker(&["network","inspect",name]).await?;
                if output.status.success() {
                    let values: Value=serde_json::from_slice(&output.stdout)?;
                    if values[0]["Driver"] != "bridge" { bail!("Existing application network is not a bridge"); }
                    validate_options(&values[0]["Options"])?;
                } else if !String::from_utf8_lossy(&output.stderr).contains("not found") { bail!("Unable to inspect existing Docker network"); }
            }
        }
    }
    if !stack.config.hub_notify_services.is_empty() {
        let first=docker(&["network","inspect",NOTIFY_NETWORK]).await?;
        if !first.status.success() {
            if !String::from_utf8_lossy(&first.stderr).contains("not found") { bail!("Cannot inspect notification network"); }
            // Concurrent deployment creation is safe: always re-read and validate afterwards.
            let _=docker(&["network","create","--driver","bridge","--internal","--label","deploy-monitor.purpose=hub-notifications",NOTIFY_NETWORK]).await?;
        }
        let result=docker(&["network","inspect",NOTIFY_NETWORK]).await?;
        if !result.status.success() { bail!("Cannot prepare internal notification network"); }
        let networks: Value=serde_json::from_slice(&result.stdout)?;
        let network=&networks[0];
        if network["Driver"] != "bridge" || network["Internal"] != true { bail!("service-hub-notify must be an internal bridge; existing network was not modified"); }
        validate_options(&network["Options"])?;
    }
    // Hub need not exist. No health probe, depends_on, delivery or readiness coupling.
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn stack() -> Stack { let mut s=Stack::default();s.id="abc".into();s.config.gateway_only=true;s.config.hub_notify_services=vec!["web".into()];s }
    #[test] fn protects_all_ports_and_adds_private_notification_path_without_hub() {
        let mut doc=json!({"services":{"web":{"ports":[{"target":80,"published":"18080","host_ip":"::"}],"environment":{"KEEP":"yes"}},"db":{"ports":[{"target":5432,"published":"5432"}]}},"networks":{"default":{"name":"project_default"}}});
        rewrite(&stack(),&mut doc).unwrap();
        assert_eq!(doc["services"]["web"]["ports"][0]["host_ip"],"127.0.0.1");
        assert_eq!(doc["services"]["db"]["ports"][0]["host_ip"],"127.0.0.1");
        assert_eq!(doc["services"]["web"]["environment"]["KEEP"],"yes");
        assert_eq!(doc["services"]["web"]["environment"]["SERVICE_HUB_DEPLOYMENT_ID"],"abc");
        assert!(doc["services"]["db"]["networks"].is_null());
        assert_eq!(doc["networks"][KEY]["external"],true);
        let before=doc.clone();rewrite(&stack(),&mut doc).unwrap();assert_eq!(before,doc);
    }
    #[test] fn refuses_host_sharing_and_direct_routing() {
        for mode in ["host","service:web","container:other"] {
            let mut doc=json!({"services":{"web":{"network_mode":mode}}});assert!(rewrite(&stack(),&mut doc).is_err());
        }
        let mut doc=json!({"services":{"web":{}},"networks":{"default":{"driver_opts":{"com.docker.network.bridge.gateway_mode_ipv4":"routed"}}}});
        assert!(rewrite(&stack(),&mut doc).is_err());
    }
    #[test] fn legacy_metadata_cannot_disable_policy() {
        let mut doc=json!({"services":{"web":{"ports":[{"target":9000,"published":"18080"}]}}});
        rewrite(&Stack::default(),&mut doc).unwrap();
        assert_eq!(doc["services"]["web"]["ports"][0]["host_ip"],"127.0.0.1");
        let mut doc=json!({"services":{"db":{"network_mode":"none"}}});
        rewrite(&Stack::default(),&mut doc).unwrap();
    }
    #[test] fn reserves_range_including_dynamic_and_boundary_cases() {
        for port in ["9000","9050","9100","8999-9001","9000-9200","1-65535"] { assert!(validate_published(port).is_err()); }
        for port in ["8999","9101","18080","10000-65535"] { validate_published(port).unwrap(); }
        let mut doc=json!({"services":{"web":{"ports":[{"target":9000,"published":"0"}]}}});
        rewrite(&Stack::default(),&mut doc).unwrap();
        assert_eq!(doc["services"]["web"]["ports"][0]["published"],"10000-65535");
    }
}

/// Validate persisted bindings before start/restart; these operations cannot rebind ports.
fn validate_container(value: &Value) -> anyhow::Result<()> {
    let mode = value["HostConfig"]["NetworkMode"].as_str().unwrap_or_default();
    if mode == "host" || mode.starts_with("container:") || mode.starts_with("service:") {
        bail!("Deployment needs a gateway-only redeploy before Start/Restart/Unpause; host/shared networking is prohibited");
    }
    for collection in [&value["HostConfig"]["PortBindings"], &value["NetworkSettings"]["Ports"]] {
        for bindings in collection.as_object().into_iter().flat_map(|m| m.values()) {
            for binding in bindings.as_array().into_iter().flatten() {
                let ip = binding["HostIp"].as_str().unwrap_or_default();
                if ip != "127.0.0.1" && ip != "::1" { bail!("Deployment still publishes ports outside loopback; use Deploy to apply gateway-only networking"); }
                let port = binding["HostPort"].as_str().unwrap_or_default();
                if !port.is_empty() && port != "0" { validate_published(port)?; }
            }
        }
    }
    Ok(())
}

pub async fn check_container(name: &str, managed_only: bool) -> anyhow::Result<()> {
    let output = docker(&["inspect", "--", name]).await?;
    if !output.status.success() { bail!("Cannot inspect container network before starting it"); }
    let values: Value = serde_json::from_slice(&output.stdout)?;
    let value = &values[0];
    if managed_only {
        let files = value["Config"]["Labels"]["com.docker.compose.project.config_files"].as_str().unwrap_or_default();
        if !files.split(',').any(|p| std::path::Path::new(p).starts_with(&crate::config::periphery_config().root_directory)) { return Ok(()); }
    }
    validate_container(value)?;
    for name in value["NetworkSettings"]["Networks"].as_object().into_iter().flat_map(|n| n.keys()) {
        if name == "none" { continue; }
        let output = docker(&["network", "inspect", name]).await?;
        if !output.status.success() { bail!("Cannot inspect existing deployment network"); }
        let networks: Value = serde_json::from_slice(&output.stdout)?;
        if networks[0]["Driver"] != "bridge" { bail!("Deployment requires a bridge network"); }
        validate_options(&networks[0]["Options"])?;
    }
    Ok(())
}

pub async fn check_project(project: &str, command: &str) -> anyhow::Result<()> {
    let parts: Vec<_> = command.split_whitespace().collect();
    if !parts.first().is_some_and(|p| ["start", "restart", "unpause"].contains(p)) { return Ok(()); }
    let filter = format!("label=com.docker.compose.project={project}");
    let output = docker(&["ps", "-aq", "--filter", &filter]).await?;
    if !output.status.success() { bail!("Cannot inspect deployment containers"); }
    for id in String::from_utf8_lossy(&output.stdout).split_whitespace() {
        // A whole-project check prevents partially resumed unsafe deployments.
        check_container(id, false).await?;
    }
    Ok(())
}

#[cfg(test)]
mod runtime_tests {
    use super::*;
    #[test] fn restart_cannot_reactivate_public_or_reserved_ports() {
        let mut c=json!({"HostConfig":{"NetworkMode":"bridge","PortBindings":{"80/tcp":[{"HostIp":"0.0.0.0","HostPort":"18080"}]}}});
        assert!(validate_container(&c).is_err());
        c["HostConfig"]["PortBindings"]["80/tcp"][0]["HostIp"]=json!("127.0.0.1");
        validate_container(&c).unwrap();
        c["HostConfig"]["PortBindings"]["80/tcp"][0]["HostPort"]=json!("9050");
        assert!(validate_container(&c).is_err());
        assert!(validate_container(&json!({"HostConfig":{"NetworkMode":"host"}})).is_err());
        validate_container(&json!({"HostConfig":{"NetworkMode":"none"}})).unwrap();
    }
}
