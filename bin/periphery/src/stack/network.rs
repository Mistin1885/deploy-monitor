//! Same-host ingress and optional private Hub notification connectivity.
//! No Hub HTTP requests, no Docker socket exposure to applications, no host firewall edits.
use anyhow::{bail, Context};
use komodo_client::entities::stack::Stack;
use serde_json::{json, Value};
use std::time::Duration;
pub const NOTIFY_NETWORK: &str = "service-hub-notify";
const KEY: &str = "service_hub_notifications";

pub fn rewrite(stack: &Stack, document: &mut Value) -> anyhow::Result<()> {
    let gateway = stack.config.gateway_only;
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
        if service.get("network_mode").and_then(Value::as_str).is_some() {
            bail!("Service {name}: gateway/Hub networking requires Compose bridge networks. Host, none, service: and container: modes are unsupported. Host networking is reserved for the separately configured gateway.");
        }
        if gateway && (service["privileged"] == true || service.get("cap_add").and_then(Value::as_array).is_some_and(|v| !v.is_empty())) {
            bail!("Service {name}: privileged/capability access requires manual network review");
        }
        if gateway {
            if let Some(ports) = service.get_mut("ports").and_then(Value::as_array_mut) {
                for p in ports {
                    if !p.is_object() { bail!("Expected resolved Compose port objects"); }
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
    if stack.config.gateway_only {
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
        for mode in ["host","none","service:web","container:other"] {
            let mut doc=json!({"services":{"web":{"network_mode":mode}}});assert!(rewrite(&stack(),&mut doc).is_err());
        }
        let mut doc=json!({"services":{"web":{}},"networks":{"default":{"driver_opts":{"com.docker.network.bridge.gateway_mode_ipv4":"routed"}}}});
        assert!(rewrite(&stack(),&mut doc).is_err());
    }
    #[test] fn legacy_networking_is_not_changed() {
        let mut doc=json!({"services":{"web":{"network_mode":"host"}}});let before=doc.clone();rewrite(&Stack::default(),&mut doc).unwrap();assert_eq!(doc,before);
    }
}
