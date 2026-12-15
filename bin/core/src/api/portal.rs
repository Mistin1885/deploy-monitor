//! Read-only optional integration; no outbound requests and no Hub dependency.
use axum::{Extension, Router, extract::Path, http::{HeaderMap, StatusCode}, middleware, routing::get, response::{IntoResponse, Response}};
use database::bson::doc;
use futures_util::TryStreamExt;
use komodo_client::entities::{stack::{Stack, StackService, StackState}, user::User, docker::container::{ContainerStateStatusEnum, PortTypeEnum}, permission::PermissionLevel};
use mogh_auth_server::middleware::authenticate_request;
use mogh_error::Json;
use serde_json::{json, Value};
use std::collections::HashMap;
use crate::{auth::KomodoAuthImpl, portal::{base_domain, public_url}, state::{db_client, stack_status_cache, server_status_cache}};

pub fn router() -> Router {
    Router::new().route("/catalog", get(catalog))
        .merge(Router::new().route("/settings", get(settings)).route("/preview/{id}", get(preview))
            .layer(middleware::from_fn(authenticate_request::<KomodoAuthImpl, true>)))
}
// A catalog credential must never fall through to management JWT parsing.
pub async fn restrict_catalog_token(request: axum::extract::Request, next: middleware::Next) -> Response {
    let expected = std::env::var("PORTAL_CATALOG_TOKEN").unwrap_or_default();
    let credential = request.headers().get("authorization").and_then(|h| h.to_str().ok()).unwrap_or_default();
    let credential = credential.strip_prefix("Bearer ").unwrap_or(credential);
    let matches = expected.len() >= 32 && credential.len() == expected.len()
        && credential.bytes().zip(expected.bytes()).fold(0u8, |diff, (a,b)| diff | (a ^ b)) == 0;
    if matches && (request.uri().path() != "/api/portal/catalog" || !matches!(*request.method(), axum::http::Method::GET | axum::http::Method::HEAD)) {
        return StatusCode::FORBIDDEN.into_response();
    }
    next.run(request).await
}
fn settings_value() -> Value {
    json!({"base_domain":base_domain(), "gateway_network_mode":"host", "gateway_port":9000, "gateway_only_enforced":true, "reserved_host_ports":{"from":9000,"to":9100}, "upstream_host":"127.0.0.1", "notification_network":"service-hub-notify", "notification_url":"http://service-hub-notify:8080/api/v1/notifications", "access_modes":["private","public"]})
}
async fn settings() -> Json<Value> { Json(settings_value()) }
fn valid_token(headers: &HeaderMap, expected: &str) -> bool {
    let Some(token) = headers.get("authorization").and_then(|h| h.to_str().ok()).and_then(|h| h.strip_prefix("Bearer ")) else { return false; };
    if expected.len() < 32 || token.len() != expected.len() { return false; }
    token.bytes().zip(expected.bytes()).fold(0u8, |diff, (a,b)| diff | (a ^ b)) == 0
}
fn iso(at: i64) -> Option<String> { (at > 0).then(|| chrono::DateTime::from_timestamp_millis(at)).flatten().map(|t| t.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)) }

// Only confirmed running loopback bindings can become gateway upstreams.
fn endpoint_view(ep: &komodo_client::entities::stack::PortalEndpoint, services: &[StackService], domain: Option<&str>, enabled: bool, unsafe_ports: bool) -> Value {
    let candidates: Vec<_> = services.iter().filter(|s| s.service == ep.service).filter_map(|s| s.container.as_ref()).collect();
    let container = (candidates.len() == 1).then(|| candidates[0]);
    let running = container.is_some_and(|c| c.state == ContainerStateStatusEnum::Running);
    let host_network = container.is_some_and(|c| c.network_mode.as_deref() == Some("host"));
    let ports: Vec<_> = container.into_iter().flat_map(|c| c.ports.iter()).filter(|p| p.private_port == ep.target_port && p.typ == PortTypeEnum::TCP && p.public_port.is_some_and(|p| p > 0)).collect();
    let loopback: Vec<_> = ports.iter().filter(|p| p.ip.as_deref() == Some("127.0.0.1")).collect();
    let url = public_url(domain, &ep.subdomain);
    let status = if !enabled { "disabled" } else if domain.is_none() { "domain_not_configured" } else if url.is_none() { "needs_configuration" }
        else if unsafe_ports || host_network { "unsafe_network" } else if !running { "unavailable" }
        else if loopback.len() != 1 { "no_loopback_binding" } else { "ready_for_gateway" };
    // Transport readiness is independent of DNS/publication configuration. Hub may
    // offer an explicit local-admin preview before a public domain is configured.
    let upstream = (enabled && !unsafe_ports && !host_network && running && loopback.len() == 1)
        .then(|| format!("{}://127.0.0.1:{}", ep.scheme, loopback[0].public_port.unwrap()));
    json!({"endpoint_id":ep.endpoint_id,"name":ep.name,"service":ep.service,"target_port":ep.target_port,"scheme":ep.scheme,"subdomain":ep.subdomain,"access_mode":ep.access_mode,"primary":ep.primary,"public_url":url,"upstream_url":upstream,"route_status":status,"health_status":"unknown","external_verification":"not_performed"})
}
async fn item(stack: Stack, deployed_at: i64) -> Value {
    let domain = base_domain();
    let status = stack_status_cache().get(&stack.id).await;
    let server = server_status_cache().get(&stack.config.server_id).await;
    let reachable = server.as_ref().is_some_and(|s| s.err.is_none() && s.docker.is_some());
    let services = if reachable { status.as_ref().map(|s| s.curr.services.as_slice()).unwrap_or_default() } else { &[] };
    let reserved_ports = services.iter().filter_map(|s| s.container.as_ref()).any(|c| c.ports.iter().any(|p| p.public_port.is_some_and(|n| (9000..=9100).contains(&n))));
    let unsafe_ports = reserved_ports || services.iter().filter_map(|s| s.container.as_ref()).any(|c| c.network_mode.as_deref() == Some("host") || c.ports.iter().any(|p| p.public_port.is_some() && ![Some("127.0.0.1"),Some("::1")].contains(&p.ip.as_deref())));
    let endpoints: Vec<_> = stack.config.portal_endpoints.iter().map(|ep| endpoint_view(ep, services, domain.as_deref(), stack.config.portal_enabled, unsafe_ports)).collect();
    let runtime = if reachable { status.as_ref().map(|s| s.curr.state).unwrap_or(StackState::Unknown) } else { StackState::Unknown };
    let body_limit = crate::portal::body_limit_or_default(&stack.config.portal_max_body_size);
    json!({"deployment_id":stack.id,"name":stack.name,"description":stack.description,"version":stack.info.deployed_release,"updated_at":iso(stack.updated_at),"deployed_at":iso(deployed_at),"runtime_status":runtime,"observed_at":Value::Null,"portal_enabled":stack.config.portal_enabled,"portal_max_body_size":body_limit,"gateway_only":stack.config.gateway_only,"gateway_only_enforced":true,"hub_notify_services":stack.config.hub_notify_services,"network_status":if !reachable || status.is_none() {"unknown"} else if reserved_ports {"reserved_port_detected"} else if unsafe_ports {"direct_exposure_detected"} else {"no_direct_exposure_observed"},"endpoints":endpoints})
}
async fn catalog(headers: HeaderMap) -> mogh_error::Result<Response> {
    if !valid_token(&headers, &std::env::var("PORTAL_CATALOG_TOKEN").unwrap_or_default()) {
        return Ok((StatusCode::UNAUTHORIZED, Json(json!({"error":"A valid portal:read bearer token is required"}))).into_response());
    }
    let mut stacks = crate::portal::inventory().await?;
    stacks.sort_by(|a,b| a.name.cmp(&b.name));
    let mut cursor = db_client().updates.aggregate(vec![doc!{"$match":{"target.type":"Stack","operation":"DeployStack","success":true,"status":"Complete"}},doc!{"$group":{"_id":"$target.id","updated":{"$max":"$end_ts"}}}]).await?;
    let mut deployed = HashMap::new();
    while let Some(row) = cursor.try_next().await? { if let (Ok(id),Ok(at)) = (row.get_str("_id"),row.get_i64("updated")) { deployed.insert(id.to_owned(),at); } }
    let mut items = Vec::new();
    for stack in stacks { let at = *deployed.get(&stack.id).unwrap_or(&0); items.push(item(stack, at).await); }
    Ok(([("cache-control","no-store")],Json(json!({"schema_version":1,"snapshot_at":chrono::Utc::now().to_rfc3339(),"complete":true,"settings":settings_value(),"deployments":items}))).into_response())
}
async fn preview(Extension(user): Extension<User>, Path(id): Path<String>) -> mogh_error::Result<Json<Value>> {
    let stack = crate::permission::get_check_permissions::<Stack>(&id, &user, PermissionLevel::Read.into()).await?;
    Ok(Json(item(stack,0).await))
}
#[cfg(test)]
mod tests {
    use super::*;
    use komodo_client::entities::{stack::PortalEndpoint, docker::container::{ContainerListItem, Port}};
    #[test] fn token_is_read_only_and_never_accepts_empty_secret() {
        let mut h=HeaderMap::new(); assert!(!valid_token(&h,""));
        let token="a".repeat(64); h.insert("authorization",format!("Bearer {token}").parse().unwrap());
        assert!(valid_token(&h,&token)); assert!(!valid_token(&h,&"b".repeat(64)));
    }
    #[test] fn catalog_local_upstream_does_not_require_a_public_domain() {
        let ep=PortalEndpoint{scheme:"http".into(),subdomain:"report".into(),service:"web".into(),target_port:80,..Default::default()};
        let mut services=vec![StackService{service:"web".into(),container:Some(ContainerListItem{state:ContainerStateStatusEnum::Running,ports:vec![Port{private_port:80,public_port:Some(18080),typ:PortTypeEnum::TCP,ip:Some("127.0.0.1".into())}],..Default::default()}),..Default::default()}];
        let view=endpoint_view(&ep,&services,None,true,false);
        assert_eq!(view["upstream_url"],"http://127.0.0.1:18080");
        assert_eq!(view["route_status"],"domain_not_configured");
        assert!(view["public_url"].is_null());
        assert!(endpoint_view(&ep,&services,None,false,false)["upstream_url"].is_null());
        assert!(endpoint_view(&ep,&services,None,true,true)["upstream_url"].is_null());
        assert!(endpoint_view(&ep,&[],None,true,false)["upstream_url"].is_null());
        services[0].container.as_mut().unwrap().network_mode=Some("host".into());
        assert!(endpoint_view(&ep,&services,None,true,false)["upstream_url"].is_null());
        services[0].container.as_mut().unwrap().network_mode=None;
        services[0].container.as_mut().unwrap().state=ContainerStateStatusEnum::Exited;
        assert!(endpoint_view(&ep,&services,None,true,false)["upstream_url"].is_null());
        services[0].container.as_mut().unwrap().state=ContainerStateStatusEnum::Running;
        services[0].container.as_mut().unwrap().ports[0].ip=Some("0.0.0.0".into());
        assert!(endpoint_view(&ep,&services,None,true,false)["upstream_url"].is_null());
    }
    #[test] fn catalog_never_routes_stopped_or_exposed_containers() {
        let ep=PortalEndpoint{scheme:"http".into(),subdomain:"report".into(),service:"web".into(),target_port:80,..Default::default()};
        let mut services=vec![StackService{service:"web".into(),container:Some(ContainerListItem{state:ContainerStateStatusEnum::Running,ports:vec![Port{private_port:80,public_port:Some(18080),typ:PortTypeEnum::TCP,ip:Some("127.0.0.1".into())}],..Default::default()}),..Default::default()}];
        assert_eq!(endpoint_view(&ep,&services,Some("example.com"),true,false)["upstream_url"],"http://127.0.0.1:18080");
        assert!(endpoint_view(&ep,&services,Some("example.com"),true,true)["upstream_url"].is_null());
        services[0].container.as_mut().unwrap().state=ContainerStateStatusEnum::Exited;
        assert!(endpoint_view(&ep,&services,Some("example.com"),true,false)["upstream_url"].is_null());
        assert_eq!(endpoint_view(&ep,&[],Some("example.com"),true,false)["public_url"],"https://report.example.com");
    }
}
