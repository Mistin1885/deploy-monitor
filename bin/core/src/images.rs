//! Project authenticated server and deployment access into an image request.
use anyhow::{Context, bail};
use axum::Extension;
use database::mungos::find::find_collect;
use komodo_client::entities::{permission::PermissionLevel as Level, server::Server, stack::Stack, user::User};
use mogh_error::Json;
use serde_json::{Value, json};
use crate::{access, helpers::{periphery_client, query::get_user_user_groups},
    permission::get_user_permission_on_resource, state::db_client};

pub async fn endpoint(Extension(user): Extension<User>, Json(input): Json<Value>) -> mogh_error::Result<Json<Value>> {
    Ok(Json(dispatch(user, input).await?))
}

async fn dispatch(user: User, input: Value) -> anyhow::Result<Value> {
    let user = access::project_user(user).await?;
    let op = input["op"].as_str().context("Missing operation")?;
    let required = match op {
        "servers" | "list" => Level::Read,
        "tag" => Level::Execute,
        "delete" | "prune" | "pull" => Level::Write,
        _ => bail!("Invalid image operation"),
    };
    if input.get("legacy").is_some() || (op == "delete" && !input["tags"].is_array())
        || (op == "prune" && !input["candidates"].is_array()) {
        bail!("Review the current image list before making changes")
    }
    let level = if user.admin { Level::Write } else {
        if !access::active() { bail!("Administrator required") }
        access::page_access(&get_user_user_groups(&user.id).await?)["Images"]
    };
    if level < required { bail!("Images permission required") }
    let mut servers = vec![];
    let mut selected = None;
    for server in find_collect(&db_client().servers, None, None).await? {
        let grant = get_user_permission_on_resource::<Server>(&user, &server.id).await?;
        if !user.admin && grant.level < Level::Read { continue }
        let write = (user.admin || grant.level >= Level::Write) && !crate::config::core_config().ui_write_disabled;
        servers.push(json!({"id":server.id,"name":server.name,
            "tag":write && level >= Level::Execute,"pull":write && level >= Level::Write,"delete":write && level >= Level::Write}));
        if input["server"] == server.id {
            if required > Level::Read && !write { bail!("Server write access required") }
            selected = Some(server);
        }
    }
    if op == "servers" { return Ok(json!(servers)) }
    let server = selected.context("Server unavailable")?;
    let mut projects = vec![];
    for stack in find_collect(&db_client().stacks, None, None).await? {
        if stack.config.server_id != server.id { continue }
        if user.admin || get_user_permission_on_resource::<Stack>(&user, &stack.id).await?.level >= Level::Read {
            projects.push(json!({"id":stack.id,"name":stack.name,"project":stack.project_name(false)}));
        }
    }
    let payload = json!({"input":input,"projects":projects}).to_string();
    let result = periphery_client(&server).await?.request(periphery_client::api::docker::ManagedImages { payload }).await?;
    Ok(serde_json::from_str(&result)?)
}
