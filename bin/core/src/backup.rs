//! Authenticated, bounded bridge to the host. No Docker socket or Restic secrets in Core.
use anyhow::{Context, ensure};
use axum::Extension;
use komodo_client::entities::user::User;
use mogh_error::Json;
use serde_json::{Value, json};
use tokio::{io::{AsyncReadExt, AsyncWriteExt}, net::UnixStream, time::{Duration, timeout}};

fn authorize(user: &User, op: &str, disabled: bool) -> anyhow::Result<()> {
    ensure!(user.enabled && user.admin, "Backup requires an enabled platform administrator");
    ensure!(!disabled || matches!(op, "status" | "discover"), "Backup writes disabled");
    Ok(())
}

pub async fn endpoint(Extension(user): Extension<User>, Json(input): Json<Value>)
    -> mogh_error::Result<Json<Value>>
{
    let user = crate::access::project_user(user).await?;
    authorize(&user, input["op"].as_str().unwrap_or_default(), crate::config::core_config().ui_write_disabled)?;
    Ok(Json(bridge(input).await?))
}

async fn bridge(input: Value) -> anyhow::Result<Value> {
    let mut data = serde_json::to_vec(&input)?;
    ensure!(data.len() < 65536, "Backup request too large");
    data.push(b'\n');
    timeout(Duration::from_secs(40), async {
        let Ok(mut stream) = UnixStream::connect("/run/dm-backup-ui/control.sock").await else {
            return Ok(json!({"offline": true}));
        };
        stream.write_all(&data).await?;
        let mut buf = Vec::new();
        stream.take(4_194_304).read_to_end(&mut buf).await?;
        Ok::<Value, anyhow::Error>(serde_json::from_slice(&buf)?)
    }).await.context("Backup runner timeout")?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn denies_non_admin_and_disabled_writes() {
        let mut user = User::default();
        user.enabled = true;
        user.admin = false;
        assert!(authorize(&user, "status", false).is_err());
        user.admin = true;
        assert!(authorize(&user, "restore", true).is_err());
        assert!(authorize(&user, "discover", true).is_ok());
        user.enabled = false;
        assert!(authorize(&user, "restore", false).is_err());
    }
}
