//! Public signup is unavailable, including the first-user HTTP bypass.
//! Configured bootstrap and the authenticated admin CreateLocalUser API remain.
use axum::{body::{to_bytes, Body}, extract::Request, middleware::Next, response::{IntoResponse, Response}, http::StatusCode, Json};
use serde_json::{json, Value};

fn is_signup(value: &str) -> bool {
    value.eq_ignore_ascii_case("SignUpLocalUser")
}

pub async fn block_registration(mut request: Request, next: Next) -> Response {
    let path = urlencoding::decode(request.uri().path()).unwrap_or_default();
    if path.split('/').any(is_signup) { return disabled(); }
    // Support the upstream tagged-request form as well as /login/{operation}.
    if matches!(path.trim_end_matches('/'), "" | "/login" | "/auth" | "/auth/login") && request.method() == "POST" {
        let body = std::mem::replace(request.body_mut(), Body::empty());
        let Ok(bytes) = to_bytes(body, 64 * 1024).await else { return StatusCode::PAYLOAD_TOO_LARGE.into_response(); };
        if serde_json::from_slice::<Value>(&bytes).ok().and_then(|v| v["type"].as_str().map(is_signup)).unwrap_or(false) { return disabled(); }
        *request.body_mut() = Body::from(bytes);
    }
    next.run(request).await
}

fn disabled() -> Response {
    (StatusCode::FORBIDDEN, Json(json!({"error":"Self-registration is disabled. Ask an administrator to create your account."}))).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::KomodoAuthImpl;
    use mogh_auth_server::AuthImpl;

    #[test]
    fn registration_is_disabled_independent_of_environment() {
        assert!(KomodoAuthImpl.registration_disabled());
        assert!(KomodoAuthImpl.local_registration_disabled());
        assert!(KomodoAuthImpl.oidc_registration_disabled());
        assert!(is_signup("SignUpLocalUser"));
        assert!(!is_signup("CreateLocalUser"));
        assert!(!is_signup("LoginLocalUser"));
    }

    #[tokio::test]
    async fn external_signup_hooks_reject_even_first_user_without_database_access() {
        assert!(KomodoAuthImpl.sign_up_github_user("test".into(), "test".into(), "".into(), true).await.is_err());
        assert!(KomodoAuthImpl.sign_up_google_user("test".into(), "test".into(), "".into(), true).await.is_err());
    }
}
