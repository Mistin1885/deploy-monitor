//! Service-to-service discovery using the same live port bindings as Link preview.
use std::collections::{BTreeSet, HashMap};
use axum::{Extension, Router, http::{HeaderMap, StatusCode}, middleware, routing::get, response::{IntoResponse, Response}};
use database::{bson::doc, mungos::find::find_collect};
use futures_util::TryStreamExt;
use komodo_client::entities::{stack::{Stack, StackService}, user::User, docker::container::{ContainerStateStatusEnum, PortTypeEnum}};
use mogh_auth_server::middleware::authenticate_request;
use mogh_error::{AddStatusCodeError, Json};
use serde::Serialize;
use crate::{auth::KomodoAuthImpl, state::{db_client, stack_status_cache}};

pub fn router() -> Router {
    Router::new().route("/links", get(list_links))
        .layer(middleware::from_fn(authenticate_request::<KomodoAuthImpl, true>))
}

#[derive(Debug, Serialize)]
struct DeploymentLinks {
    name: String,
    version: Option<String>,
    last_updated: Option<String>,
    link: Vec<String>,
}

fn require_admin(user: &User) -> mogh_error::Result<()> {
    if !user.admin { return Err(anyhow::anyhow!("Admin access required").status_code(StatusCode::FORBIDDEN)); }
    Ok(())
}

fn port_url(host: &str, published: u16, private: u16) -> Option<String> {
    if published == 0 || private == 0 || host.is_empty() || host.chars().any(|c| c.is_whitespace() || "/@?#".contains(c)) { return None; }
    let host = if host.contains(':') && !host.starts_with('[') { format!("[{host}]") } else { host.into() };
    url::Url::parse(&format!("{}://{host}:{published}/", if private == 443 { "https" } else { "http" })).ok().map(|u| u.to_string())
}

fn summarize(stack: &Stack, services: &[StackService], request_host: &str, deployed_at: i64) -> Option<DeploymentLinks> {
    let host = if stack.config.port_link_host.is_empty() { request_host } else { &stack.config.port_link_host };
    let mut links = BTreeSet::new();
    for service in services {
        let Some(container) = &service.container else { continue; };
        if container.state != ContainerStateStatusEnum::Running { continue; }
        for port in &container.ports {
            if port.typ != PortTypeEnum::TCP { continue; }
            if let Some(link) = port.public_port.and_then(|p| port_url(host, p, port.private_port)) { links.insert(link); }
        }
    }
    if links.is_empty() { return None; }
    let updated = stack.updated_at.max(deployed_at);
    Some(DeploymentLinks {
        name: stack.name.clone(),
        version: stack.info.deployed_release.clone().filter(|v| !v.is_empty()),
        last_updated: (updated > 0).then(|| chrono::DateTime::from_timestamp_millis(updated)).flatten().map(|t| t.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)),
        link: links.into_iter().collect(),
    })
}

async fn list_links(Extension(user): Extension<User>, headers: HeaderMap) -> mogh_error::Result<Response> {
    // Check before reading global inventory. Group/resource filters intentionally do not apply to admins.
    require_admin(&user)?;
    let host = headers.get("host").and_then(|h| h.to_str().ok()).and_then(|h| url::Url::parse(&format!("http://{h}")).ok()).and_then(|u| u.host_str().map(str::to_owned)).unwrap_or_default();
    let stacks = find_collect(&db_client().stacks, None, None).await?;
    // One aggregate, not one query per deployment. Ignore failed/in-progress jobs.
    let mut cursor = db_client().updates.aggregate(vec![
        doc!{"$match":{"target.type":"Stack","operation":"DeployStack","success":true,"status":"Complete"}},
        doc!{"$group":{"_id":"$target.id","updated":{"$max":"$end_ts"}}},
    ]).await?;
    let mut deployed = HashMap::new();
    while let Some(row) = cursor.try_next().await? {
        if let (Ok(id), Ok(at)) = (row.get_str("_id"), row.get_i64("updated")) { deployed.insert(id.to_owned(), at); }
    }
    let mut result = Vec::new();
    for stack in stacks {
        let cache = stack_status_cache().get_or_insert_default(&stack.id).await;
        if let Some(item) = summarize(&stack, &cache.curr.services, &host, *deployed.get(&stack.id).unwrap_or(&0)) { result.push(item); }
    }
    result.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(([("cache-control", "no-store")], Json(result)).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    use komodo_client::entities::docker::container::{ContainerListItem, Port};
    fn services() -> Vec<StackService> {
        vec![StackService { container: Some(ContainerListItem { state: ContainerStateStatusEnum::Running, ports: vec![
            Port { private_port: 80, public_port: Some(18080), typ: PortTypeEnum::TCP, ip: Some("0.0.0.0".into()) },
            Port { private_port: 80, public_port: Some(18080), typ: PortTypeEnum::TCP, ip: Some("::".into()) },
            Port { private_port: 443, public_port: Some(18443), typ: PortTypeEnum::TCP, ..Default::default() },
            Port { private_port: 53, public_port: Some(53), typ: PortTypeEnum::UDP, ..Default::default() },
        ], ..Default::default() }), ..Default::default() }]
    }
    #[test]
    fn live_links_match_preview_and_deduplicate_ipv4_ipv6() {
        let mut stack = Stack::default(); stack.name = "test".into(); stack.owner_group_id = "another-group".into();
        stack.info.deployed_release = Some("1.2.3".into()); stack.updated_at = 1000;
        let item = summarize(&stack, &services(), "127.0.0.1", 2000).unwrap();
        assert_eq!(item.link, ["http://127.0.0.1:18080/", "https://127.0.0.1:18443/"]);
        assert_eq!(item.version.as_deref(), Some("1.2.3"));
        assert_eq!(item.last_updated.as_deref(), Some("1970-01-01T00:00:02.000Z"));
        stack.config.port_link_host = "tools.example.test".into();
        assert!(summarize(&stack, &services(), "localhost", 0).unwrap().link[0].contains("tools.example.test"));
        let mut stopped = services(); stopped[0].container.as_mut().unwrap().state = ContainerStateStatusEnum::Exited;
        assert!(summarize(&stack, &stopped, "localhost", 0).is_none());
        assert!(summarize(&stack, &[], "localhost", 0).is_none());
    }
    #[test]
    fn unknown_version_stays_null_and_hosts_are_validated() {
        assert!(summarize(&Stack::default(), &services(), "localhost", 0).unwrap().version.is_none());
        assert_eq!(port_url("::1", 80, 80).as_deref(), Some("http://[::1]/"));
        assert!(port_url("evil/path", 80, 80).is_none());
        assert!(port_url("host:9000", 80, 80).is_none());
    }
    #[tokio::test]
    async fn normal_user_is_denied_before_any_inventory_or_database_read() {
        let mut user = User::default(); user.admin = false;
        assert!(list_links(Extension(user), HeaderMap::new()).await.is_err());
    }
}
