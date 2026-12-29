//! Authenticated, bounded bridge to the assistant. Credentials never reach the model or browser.
use axum::{body::Bytes, extract::{Path, DefaultBodyLimit}, http::{HeaderMap, Method, StatusCode}, response::IntoResponse, routing::{any, post}, Extension, Router};
use anyhow::{anyhow, Context};
use komodo_client::entities::{user::User, stack::Stack, permission::PermissionLevel};
use mogh_auth_server::middleware::authenticate_request;
use mogh_error::Json;
use serde::Deserialize;
use serde_json::json;
use crate::{auth::KomodoAuthImpl, helpers::git_token, permission::get_check_permissions};

pub fn router() -> Router {
    Router::new()
        .route("/_git-context", post(git_context))
        .route("/{*path}", any(proxy))
        .layer(DefaultBodyLimit::max(1024 * 1024))
        .layer(axum::middleware::from_fn(authenticate_request::<KomodoAuthImpl, false>))
}

async fn proxy(Path(path): Path<String>, method: Method, headers: HeaderMap, body: Bytes) -> axum::response::Response {
    if path.starts_with('_') || path.contains("..") || path.contains('?') { return StatusCode::NOT_FOUND.into_response(); }
    let Ok(secret) = std::env::var("ASSISTANT_BRIDGE_TOKEN") else {
        return (StatusCode::SERVICE_UNAVAILABLE, Json(json!({"error":"AI assistant is not configured"}))).into_response();
    };
    let Some(auth) = headers.get("authorization") else { return StatusCode::UNAUTHORIZED.into_response(); };
    let client = match reqwest::Client::builder().timeout(std::time::Duration::from_secs(120)).redirect(reqwest::redirect::Policy::none()).build() {
        Ok(client) => client, Err(_) => return StatusCode::SERVICE_UNAVAILABLE.into_response(),
    };
    let base = std::env::var("ASSISTANT_URL").unwrap_or_else(|_| "http://assistant:9130".into());
    match client.request(method, format!("{base}/{path}"))
        .header("authorization", auth).header("x-assistant-bridge", secret)
        .header("content-type", "application/json").body(body).send().await {
        Ok(response) => {
            let status = response.status();
            match response.bytes().await {
                Ok(bytes) if bytes.len() <= 4 * 1024 * 1024 => (status, [("content-type", "application/json"), ("cache-control", "no-store")], bytes).into_response(),
                _ => StatusCode::BAD_GATEWAY.into_response(),
            }
        }
        Err(_) => (StatusCode::SERVICE_UNAVAILABLE, Json(json!({"error":"AI service unavailable. Manual deployment and the default prompt remain available."}))).into_response(),
    }
}

#[derive(Deserialize)]
struct GitContext { #[serde(default)] stack: String, #[serde(default)] account: String, #[serde(default)] write: bool }

async fn git_context(Extension(user): Extension<User>, headers: HeaderMap, Json(request): Json<GitContext>) -> mogh_error::Result<Json<serde_json::Value>> {
    let secret = std::env::var("ASSISTANT_BRIDGE_TOKEN").context("Assistant bridge is not configured")?;
    if secret.is_empty() || headers.get("x-assistant-bridge").and_then(|v| v.to_str().ok()) != Some(secret.as_str()) {
        return Err(anyhow!("Internal assistant authentication required").into());
    }
    let mut config = None;
    let account = if !request.stack.is_empty() {
        let stack = get_check_permissions::<Stack>(&request.stack, &user, PermissionLevel::Write.into()).await?;
        if stack.config.git_provider != "github.com" || !stack.config.linked_repo.is_empty() || stack.config.files_on_host || !stack.config.swarm_id.is_empty() {
            return Err(anyhow!("Assistant source preparation requires a direct GitHub deployment on a Server").into());
        }
        crate::access::check_owner_git(&stack.owner_group_id, &stack.config.git_account, request.write).await?;
        let account = stack.config.git_account.clone(); config = Some(stack.config); account
    } else {
        if !crate::access::active() && !request.account.is_empty() && !user.admin { return Err(anyhow!("Only admins can select a Git account before a deployment exists").into()); }
        request.account
    };
    crate::access::check_git(&user, &account, request.write).await?;
    let token = git_token("github.com", &account, |_| {}).await?;
    Ok(Json(json!({"token": token, "account": account, "config": config})))
}
