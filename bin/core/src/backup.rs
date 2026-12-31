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
    ensure!(!matches!(op, "events" | "ack" | "scheduled"), "Internal operation");
    Ok(())
}

pub async fn endpoint(Extension(user): Extension<User>, Json(mut input): Json<Value>)
    -> mogh_error::Result<Json<Value>>
{
    let user = crate::access::project_user(user).await?;
    authorize(&user, input["op"].as_str().unwrap_or_default(), crate::config::core_config().ui_write_disabled)?;
    input.as_object_mut().context("Invalid request")?.insert("actor".into(),
        json!(user.username.split('@').next().unwrap_or_default()));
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
        for op in ["events","ack","scheduled"] {
            assert!(authorize(&user, op, false).is_err());
        }
        user.enabled = false;
        assert!(authorize(&user, "restore", false).is_err());
    }
}

// The agent persists an outbox so scheduled failures reach Alerts even without an open UI.
pub async fn relay() {
    loop {
        if let Err(e) = publish().await {
            warn!("Backup alert relay: {e}");
        }
        tokio::time::sleep(Duration::from_secs(20)).await;
    }
}

async fn publish() -> anyhow::Result<()> {
    use database::mungos::mongodb::bson::{doc, oid::ObjectId};
    use komodo_client::entities::{ResourceTarget, alert::{Alert, AlertData, SeverityLevel}};
    let batch = bridge(json!({"op":"events"})).await?;
    let Some(events) = batch["events"].as_array() else { return Ok(()) };
    for event in events {
        let id = event["id"].as_str().context("Missing event id")?;
        let collection = &crate::state::db_client().alerts;
        if collection.find_one(doc!{"_id": ObjectId::parse_str(id)?}).await?.is_none() {
            let ts = event["time"].as_i64().context("Invalid timestamp")? * 1000;
            let info = event["level"] == "info";
            let alert = Alert {
                id: id.into(), ts, resolved: info, resolved_ts: info.then_some(ts),
                level: if info { SeverityLevel::Ok } else if event["level"] == "warning" {
                    SeverityLevel::Warning
                } else { SeverityLevel::Critical },
                target: ResourceTarget::System("backup".into()),
                data: AlertData::Custom {
                    message: format!("Backup · {}", event["message"].as_str().unwrap_or("Check activity")),
                    details: "Open Backup → Activity for job details.".into(),
                },
            };
            collection.insert_one(&alert).await?;
            crate::alert::send_alerts(&[alert]).await;
        }
        bridge(json!({"op":"ack","id":id})).await?;
    }
    Ok(())
}
