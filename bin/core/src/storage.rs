//! Project the caller's current permissions into a server-local volume request.
use anyhow::{Context, bail};
use axum::Extension;
use database::mungos::find::find_collect;
use komodo_client::entities::{permission::{PermissionLevel as Level, SpecificPermission}, server::Server, stack::Stack, user::User};
use mogh_error::Json;
use serde_json::{Value,json};
use crate::{helpers::{periphery_client,query::get_user_user_groups}, permission::get_user_permission_on_resource, state::db_client};

pub async fn endpoint(Extension(user):Extension<User>, Json(input):Json<Value>) -> mogh_error::Result<Json<Value>> {
    Ok(Json(dispatch(user,input).await?))
}

async fn dispatch(user:User, input:Value)->anyhow::Result<Value>{
    let user=crate::access::project_user(user).await?;
    let op=input["op"].as_str().context("Missing operation")?;
    let _guard=if matches!(op,"create"|"import"|"edit") {
        Some(crate::access::MUTATION.lock().await)
    } else { None };
    let groups=if user.admin {find_collect(&db_client().user_groups,None,None).await?} else {get_user_user_groups(&user.id).await?};
    let grants=groups.iter().filter_map(|g|{
        let level=g.pages.get("Volumes").copied().unwrap_or_default();
        let owned=std::cmp::min(level,g.owned.level);
        (user.admin || crate::access::active() && level>=Level::Read).then(||json!({
            "id":g.id,"name":g.name,"write":level>=Level::Write,"execute":level>=Level::Execute,
            "admins":g.system=="admins","own_read":owned>=Level::Read,
            "own_write":owned>=Level::Write,"own_execute":owned>=Level::Execute
        }))
    }).collect::<Vec<_>>();
    let active=crate::access::active();
    if matches!(op,"create"|"import"|"edit") {
        let owner=input["owner_group_id"].as_str().unwrap_or_default();
        if active && (op!="edit" || user.admin) {
            if !grants.iter().any(|g|g["id"]==owner && (user.admin || g["own_write"]==true)) {
                bail!("Select an eligible Owner Group");
            }
        } else if !owner.is_empty() {
            bail!("Only administrators can transfer volume ownership with group access active");
        }
        if let Some(shared)=input["groups"].as_array() {
            if !shared.is_empty() && (!active || !user.admin) {bail!("Only administrators can share volumes")}
            if shared.iter().any(|id|id==owner || !grants.iter().any(|g|&g["id"]==id)) {
                bail!("Invalid shared group or duplicate owner");
            }
        }
    }
    let can_write=user.admin || grants.iter().any(|g|g["write"]==true);
    let check=op=="check";
    if !check && !user.admin && grants.is_empty(){bail!("Volume access required")}
    if !matches!(op,"check"|"servers"|"list"|"scan"|"refresh") && (!can_write || crate::config::core_config().ui_write_disabled){bail!("Volume write access required")}
    if matches!(op,"scan"|"import"|"location"|"unregister") && !user.admin {bail!("Administrator required")}
    let mut servers=vec![];
    let mut selected=None;
    for s in find_collect(&db_client().servers,None,None).await?{
        let p=get_user_permission_on_resource::<Server>(&user,&s.id).await?;
        let attach=user.admin||p.specific.contains(&SpecificPermission::Attach);
        if attach||p.level>=Level::Read { servers.push(json!({"id":s.id,"name":s.name,"attach":attach})); }
        if input["server"]==s.id && (attach||p.level>=Level::Read||check||op=="list"||matches!(op,"attach"|"detach")) {
            if matches!(op,"create"|"import") && !attach {bail!("Server attach permission required")}
            selected=Some(s);
        }
    }
    if op=="servers" {return Ok(json!({"active":active,"servers":servers,"admin":user.admin,"groups":grants,"write":can_write}))}
    let server=selected.context("Server unavailable")?;
    let mut projects=vec![];
    let mut authorized=false;
    for s in find_collect(&db_client().stacks,None,None).await? {
        if s.config.server_id!=server.id {continue}
        let level=get_user_permission_on_resource::<Stack>(&user,&s.id).await?.level;
        let read=user.admin||level>=Level::Read;
        let write=user.admin||level>=Level::Write;
        if input["stack"]==s.id { authorized=if check||op=="list" {read} else {write}; }
        projects.push(json!({"id":s.id,"name":s.name,"project":s.project_name(false),"read":read,"write":write,"repo":s.config.repo}));
    }
    if (check||matches!(op,"attach"|"detach")||op=="list"&&!servers.iter().any(|s|s["id"]==server.id)) && !authorized {bail!("Deployment permission required")}
    let payload=json!({"input":input,"admin":user.admin,"actor":user.id,"groups":grants,"projects":projects}).to_string();
    let result=periphery_client(&server).await?.request(periphery_client::api::docker::ManagedStorage{payload}).await?;
    Ok(serde_json::from_str(&result)?)
}
