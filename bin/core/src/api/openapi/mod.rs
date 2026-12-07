//! Product-scoped, offline API reference. Runtime compatibility routes are unchanged.
use std::{collections::BTreeSet, sync::LazyLock};
use axum::{Router, routing::get, response::{Html, IntoResponse}, Json};
use komodo_client::openapi::KomodoApi;
use serde_json::{Value, json};
use utoipa::OpenApi as _;

static SPEC: LazyLock<Value> = LazyLock::new(build_spec);

// The upstream generic resource-query aliases leave some referenced specifics
// unregistered. Register their real Rust schemas before pruning unreachable types.
#[derive(utoipa::OpenApi)]
#[openapi(components(schemas(
    komodo_client::entities::action::ActionQuerySpecifics,
    komodo_client::entities::alerter::AlerterQuerySpecifics,
    komodo_client::entities::build::BuildQuerySpecifics,
    komodo_client::entities::builder::BuilderQuerySpecifics,
    komodo_client::entities::deployment::DeploymentQuerySpecifics,
    komodo_client::entities::procedure::ProcedureQuerySpecifics,
    komodo_client::entities::repo::RepoQuerySpecifics,
    komodo_client::entities::server::ServerQuerySpecifics,
    komodo_client::entities::stack::StackQuerySpecifics,
    komodo_client::entities::stack::PortalEndpoint,
    komodo_client::entities::stack::PortalAccessMode,
    komodo_client::entities::swarm::SwarmQuerySpecifics,
    komodo_client::entities::sync::ResourceSyncQuerySpecifics,
)))]
struct QuerySchemas;

pub fn serve_docs() -> Router {
    Router::new()
        .route("/docs", get(|| async { Html(include_str!("docs.html").replace("$spec", &SPEC.to_string().replace('<', "\\u003c"))) }))
        .route("/docs/openapi.json", get(|| async { Json(SPEC.clone()) }))
        .route("/docs/reference.js", get(|| async { ([("content-type", "text/javascript; charset=utf-8")], include_str!("reference.js")).into_response() }))
        .route("/docs/reference.css", get(|| async { ([("content-type", "text/css; charset=utf-8")], include_str!("reference.css")).into_response() }))
}

fn resolve<'a>(schema: &'a Value, spec: &'a Value) -> &'a Value {
    schema.get("$ref").and_then(Value::as_str).and_then(|r| r.strip_prefix('#')).and_then(|p| spec.pointer(p)).unwrap_or(schema)
}

fn example(schema: &Value, spec: &Value, depth: usize, key: &str) -> Value {
    if depth > 8 { return Value::Null; }
    let s = resolve(schema, spec);
    for name in ["example", "default", "const"] {
        if let Some(v) = s.get(name).filter(|v| !v.is_null()) { return v.clone(); }
    }
    if let Some(v) = s["enum"].as_array().and_then(|v| v.iter().find(|v| !v.is_null())) { return v.clone(); }
    for union in ["oneOf", "anyOf"] {
        if let Some(items) = s[union].as_array() {
            if let Some(item) = items.iter().find(|item| resolve(item, spec)["type"] != "null") { return example(item, spec, depth + 1, key); }
        }
    }
    if let Some(items) = s["allOf"].as_array() {
        let mut merged = json!({});
        for item in items {
            let v = example(item, spec, depth + 1, key);
            if let Some(obj) = v.as_object() { merged.as_object_mut().unwrap().extend(obj.clone()); }
            else { return v; }
        }
        return merged;
    }
    if let Some(props) = s["properties"].as_object() {
        let required = s["required"].as_array();
        let mut value = json!({});
        for (name, prop) in props {
            if required.is_some_and(|r| r.iter().any(|x| x == name)) || matches!(name.as_str(), "page" | "limit" | "query") {
                value[name] = example(prop, spec, depth + 1, name);
            }
        }
        return value;
    }
    let kind = s["type"].as_str().or_else(|| s["type"].as_array().and_then(|a| a.iter().find_map(|v| v.as_str().filter(|s| *s != "null"))));
    match kind {
        Some("object") => json!({}),
        Some("array") => json!([]),
        Some("boolean") => json!(false),
        Some("integer" | "number") => s.get("minimum").cloned().unwrap_or(json!(if key == "limit" { 30 } else { 0 })),
        Some("string") => json!(match key { "stack" => "team-website", "server" | "server_id" => "SERVER_ID", "branch" => "main", "repo" => "owner/repository", "username" => "your-username", "password" => "YOUR_PASSWORD", "name" => "example-name", _ => "REPLACE_ME" }),
        _ => Value::Null,
    }
}

fn collect_refs(value: &Value, refs: &mut BTreeSet<String>) {
    match value {
        Value::Object(obj) => { if let Some(r) = obj.get("$ref").and_then(Value::as_str) { refs.insert(r.into()); } for v in obj.values() { collect_refs(v, refs); } },
        Value::Array(items) => for v in items { collect_refs(v, refs); },
        _ => (),
    }
}

fn build_spec() -> Value {
    let mut api = KomodoApi::openapi();
    api.merge(QuerySchemas::openapi());
    let original = serde_json::to_value(api).expect("OpenAPI serialization");
    let catalog: Value = serde_json::from_str(include_str!("catalog.json")).expect("API catalog");
    let mut spec = original.clone();
    let paths = spec["paths"].as_object_mut().unwrap();
    paths.retain(|path, _| catalog.get(path).is_some() || (path.starts_with("/auth/") && !path.contains("SignUp")));
    for (path, methods) in paths.iter_mut() {
        for (_, op) in methods.as_object_mut().unwrap() {
            if !op.is_object() { continue; }
            let category = catalog[path].as_str().unwrap_or("Authentication");
            op["tags"] = json!([category]);
            op["security"] = if path.starts_with("/auth/login/") { json!([]) } else { json!([{"SessionToken":[]},{"ApiKey":[],"ApiSecret":[]}]) };
            if path.starts_with("/write/Create") && matches!(category, "Deployments" | "Servers" | "Actions" | "Procedures" | "Alerts") {
                if let Some(media) = op.pointer_mut("/requestBody/content/application~1json") {
                    let base = resolve(&media["schema"], &original).clone();
                    media["schema"] = base;
                    media["schema"]["properties"]["owner_group_id"] = json!({"type":"string","description":"Owner group ID. Required when group access is active unless the user has a single eligible owner group."});
                }
            }
            if let Some(media) = op.pointer_mut("/requestBody/content/application~1json") {
                let sample = example(&media["schema"], &original, 0, "");
                media["example"] = sample;
            }
            if path == "/write/CreateStack" {
                op["requestBody"]["content"]["application/json"]["example"] = json!({"name":"team-website","config":{"server_id":"SERVER_ID","git_provider":"github.com","git_https":true,"git_account":"GITHUB_ACCOUNT","repo":"owner/repository","branch":"main","file_paths":["compose.yaml"],"run_build":true},"owner_group_id":"GROUP_ID"});
            }
            if path == "/write/UpdateStack" {
                op["requestBody"]["content"]["application/json"]["example"] = json!({"id":"DEPLOYMENT_ID","config":{"branch":"main","run_build":true}});
            }
            if path == "/execute/DeployStack" {
                op["requestBody"]["content"]["application/json"]["example"] = json!({"stack":"team-website","services":[]});
            }
            if path == "/write/UpdateUserBasePermissions" {
                op["description"] = json!("Admin only. Enable or disable an account. Creation permissions belong to groups; personal create_servers/create_builds flags are rejected while group access is active.");
                op["requestBody"]["content"]["application/json"]["schema"] = json!({"type":"object","required":["user_id"],"properties":{"user_id":{"type":"string"},"enabled":{"type":"boolean"}}});
                op["requestBody"]["content"]["application/json"]["example"] = json!({"user_id":"USER_ID","enabled":true});
            }
            if path == "/write/UpdatePermissionOnTarget" || path == "/write/UpdatePermissionOnResourceType" {
                op["description"] = json!("Admin only. Update group access. Use a UserGroup target; personal grants are unavailable while group access is active. Stack means Deployment.");
                let sample = if path.ends_with("OnTarget") {
                    json!({"user_target":{"type":"UserGroup","id":"GROUP_ID"},"resource_target":{"type":"Stack","id":"DEPLOYMENT_ID"},"permission":"Read"})
                } else {
                    json!({"user_target":{"type":"UserGroup","id":"GROUP_ID"},"resource_type":"Stack","permission":"Read"})
                };
                op["requestBody"]["content"]["application/json"]["example"] = sample;
            }
        }
    }
    let extra: Value = serde_json::from_str(include_str!("additional.json")).expect("Product API additions");
    paths.extend(extra["paths"].as_object().unwrap().clone());
    spec["components"]["schemas"].as_object_mut().unwrap().extend(extra["schemas"].as_object().unwrap().clone());
    spec["info"] = json!({"title":"Deploy Monitor API","version":env!("CARGO_PKG_VERSION"),"description":"Current Deploy Monitor workflows. Deployment APIs retain Stack identifiers for SDK compatibility. Public self-registration is disabled. Examples are templates: replace IDs and values before use. This reference does not send requests."});
    spec["servers"] = json!([{"url":"/","description":"This Deploy Monitor instance"}]);
    spec["components"]["securitySchemes"] = json!({"SessionToken":{"type":"apiKey","in":"header","name":"Authorization","description":"The raw session JWT, as used by the UI."},"ApiKey":{"type":"apiKey","in":"header","name":"X-Api-Key"},"ApiSecret":{"type":"apiKey","in":"header","name":"X-Api-Secret"},"PortalRead":{"type":"http","scheme":"bearer","description":"Dedicated portal:read token from PORTAL_CATALOG_TOKEN. Only GET/HEAD /api/portal/catalog; not a management or notification token."}});
    // Ship only schemas reachable from the curated paths, rather than all legacy APIs.
    let mut refs = BTreeSet::new(); collect_refs(&spec["paths"], &mut refs);
    loop {
        let before = refs.len();
        for r in refs.clone() { if let Some(v) = r.strip_prefix('#').and_then(|p| spec.pointer(p)) { collect_refs(v, &mut refs); } }
        if refs.len() == before { break; }
    }
    if let Some(schemas) = spec.pointer_mut("/components/schemas").and_then(Value::as_object_mut) {
        schemas.retain(|key, _| refs.contains(&format!("#/components/schemas/{key}")));
    }
    spec.as_object_mut().unwrap().remove("tags");
    spec
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reference_is_scoped_resolvable_and_has_request_examples() {
        let spec = build_spec();
        let catalog: Value = serde_json::from_str(include_str!("catalog.json")).unwrap();
        for path in catalog.as_object().unwrap().keys() { assert!(spec["paths"].get(path).is_some(), "Missing catalog path {path}"); }
        for (path, methods) in spec["paths"].as_object().unwrap() {
            assert!(!path.contains("SignUp") && !path.contains("Swarm") && !path.contains("ResourceSync") && !path.ends_with("/CreateBuild"), "{path}");
            for op in methods.as_object().unwrap().values() {
                if let Some(media) = op.pointer("/requestBody/content/application~1json") { assert!(media.get("example").is_some(), "No example: {path}"); }
            }
        }
        let mut refs = BTreeSet::new(); collect_refs(&spec, &mut refs);
        let missing: Vec<_> = refs.into_iter().filter(|r| r.strip_prefix('#').and_then(|p| spec.pointer(p)).is_none()).collect();
        assert!(missing.is_empty(), "Unresolved schemas: {missing:?}");
        for path in ["/read/GetStack", "/execute/DeployStack", "/ai/chat", "/ai/scripts/prepare", "/access/group", "/api/deployments/links", "/api/portal/catalog"] { assert!(spec["paths"].get(path).is_some()); }
        let body = |p: &str| spec["paths"][p]["post"]["requestBody"]["content"]["application/json"]["example"].clone();
        serde_json::from_value::<komodo_client::api::read::GetStack>(body("/read/GetStack")).unwrap();
        serde_json::from_value::<komodo_client::api::write::CreateStack>(body("/write/CreateStack")).unwrap();
        serde_json::from_value::<komodo_client::api::write::UpdateStack>(body("/write/UpdateStack")).unwrap();
        serde_json::from_value::<komodo_client::api::execute::DeployStack>(body("/execute/DeployStack")).unwrap();
    }
}
