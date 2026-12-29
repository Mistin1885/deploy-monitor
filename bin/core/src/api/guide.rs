//! Serve only the signed-in user's guide, outside the public UI directory.
use axum::{
  Extension,
  http::{StatusCode, header},
  response::{Html, IntoResponse, Response},
};
use komodo_client::entities::user::User;

fn guide_name(user: &User) -> Result<&'static str, StatusCode> {
  if !user.enabled {
    return Err(StatusCode::FORBIDDEN);
  }
  Ok(if user.admin {
    "deploy-admin-zh-TW.html"
  } else {
    "deploy-user-zh-TW.html"
  })
}

pub(super) async fn get(
  Extension(user): Extension<User>,
) -> Result<Response, StatusCode> {
  let name = guide_name(&user)?;
  let directory = std::env::var_os("KOMODO_GUIDE_DIR")
    .map(std::path::PathBuf::from)
    .unwrap_or_else(|| {
      std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../docs")
    });
  let contents = tokio::fs::read(directory.join(name))
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
  Ok((
    [(header::CACHE_CONTROL, "private, no-store")],
    Html(contents),
  )
    .into_response())
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn select_by_platform_role_only() {
    let mut user = User { enabled: true, ..Default::default() };
    user.username = "admin".into();
    assert_eq!(guide_name(&user), Ok("deploy-user-zh-TW.html"));
    user.username = "normal".into();
    user.admin = true;
    assert_eq!(guide_name(&user), Ok("deploy-admin-zh-TW.html"));
    user.enabled = false;
    assert_eq!(guide_name(&user), Err(StatusCode::FORBIDDEN));
  }
}
