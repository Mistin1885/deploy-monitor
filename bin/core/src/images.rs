//! Project authenticated server and deployment access into an image request.
use anyhow::{Context, bail};
use axum::Extension;
use database::mungos::find::find_collect;
use komodo_client::entities::user::User;
use mogh_error::Json;
use serde_json::{Value, json};
use crate::{access, helpers::periphery_client, state::db_client};

pub async fn endpoint(Extension(user): Extension<User>, Json(input): Json<Value>) -> mogh_error::Result<Json<Value>> {
    Ok(Json(dispatch(user, input).await?))
}

pub(crate) async fn dispatch(user: User, input: Value) -> anyhow::Result<Value> {
    let user = access::project_user(user).await?;
    access::require_image_admin(&user)?;
    let op = input["op"].as_str().context("Missing operation")?;
    let write = !crate::config::core_config().ui_write_disabled;
    match op {
        "servers" | "list" => (),
        "tag" | "delete" | "prune" | "pull" => {
            if !write { bail!("Image writes disabled") }
        }
        _ => bail!("Invalid image operation"),
    }
    if input.get("legacy").is_some() || (op == "delete" && !input["tags"].is_array())
        || (op == "prune" && !input["candidates"].is_array()) {
        bail!("Review the current image list before making changes")
    }
    let mut servers = vec![];
    let mut selected = None;
    for server in find_collect(&db_client().servers, None, None).await? {
        servers.push(json!({"id":server.id,"name":server.name,
            "tag":write,"pull":write,"delete":write}));
        if input["server"] == server.id { selected = Some(server); }
    }
    if op == "servers" { return Ok(json!(servers)) }
    let server = selected.context("Server unavailable")?;
    let mut projects = vec![];
    for stack in find_collect(&db_client().stacks, None, None).await? {
        if stack.config.server_id != server.id { continue }
        projects.push(json!({"id":stack.id,"name":stack.name,"project":stack.project_name(false)}));
    }
    let payload = json!({"input":input,"projects":projects}).to_string();
    let result = periphery_client(&server).await?.request(periphery_client::api::docker::ManagedImages { payload }).await?;
    Ok(serde_json::from_str(&result)?)
}
