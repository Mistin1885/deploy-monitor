use anyhow::{anyhow, Context};
use axum::{Extension, Router, routing::{get,post}};
use database::{bson::{doc,to_bson,oid::ObjectId}, mungos::{find::find_collect,by_id::update_one_by_id}};
use komodo_client::entities::{user::User, ResourceTarget, ResourceTargetVariant, permission::{PermissionLevel,PermissionLevelAndSpecifics,SpecificPermission}};
use mogh_error::Json;
use mogh_auth_server::middleware::authenticate_request;
use serde::Deserialize;
use serde_json::{Value,json};
use crate::{access,auth::KomodoAuthImpl,state::db_client,helpers::query::{get_user_user_groups,get_user_permission_on_target}};

pub fn router()->Router { Router::new().route("/images",post(crate::images::endpoint)).route("/storage",post(crate::storage::endpoint)).route("/status",get(status)).route("/migration",get(preview).post(migrate)).route("/resource",post(resource)).route("/grant",post(grant)).route("/group",post(group)).route("/pages",post(pages)).route("/effective",post(effective)).route("/targets",get(targets)).route("/git-accounts",get(git_accounts)).route("/ports",post(ports)).layer(axum::middleware::from_fn(authenticate_request::<KomodoAuthImpl,true>)) }
async fn status(Extension(user):Extension<User>)->mogh_error::Result<Json<Value>> {
 let groups=get_user_user_groups(&user.id).await?;
 Ok(Json(json!({"active":access::active(),"page_access":if user.admin {access::admin_pages()} else {access::page_access(&groups)},"groups":groups})))
}
fn admin(user:&User)->anyhow::Result<()> {if user.admin {Ok(())} else {Err(anyhow!("Platform administration permission required"))}}
async fn preview(Extension(user):Extension<User>)->mogh_error::Result<Json<Value>> {admin(&user)?;Ok(Json(access::migration_preview().await?))}
#[derive(Deserialize)] struct Migration {snapshot:String,confirmation:String}
async fn migrate(Extension(user):Extension<User>,Json(input):Json<Migration>)->mogh_error::Result<Json<Value>> {
 let _guard=access::MUTATION.lock().await; admin(&user)?;
 if input.confirmation!="ENABLE GROUP ACCESS" {return Err(anyhow!("Type ENABLE GROUP ACCESS to confirm").into());}
 access::migrate(&input.snapshot,&user).await?;Ok(Json(json!({"active":true})))
}
#[derive(Deserialize)] struct Target {target:ResourceTarget}
async fn resource(Extension(user):Extension<User>,Json(input):Json<Target>)->mogh_error::Result<Json<Value>> {
 let permission=get_user_permission_on_target(&user,&input.target).await?;
 if permission.level<PermissionLevel::Read {return Err(anyhow!("Resource not available").into());}
 let(kind,id)=input.target.extract_variant_id();
 let item=access::collection(kind).find_one(doc!{"_id":ObjectId::parse_str(id)?}).await?.context("Resource not found")?;
 let owner=item.get_str("owner_group_id").unwrap_or_default();
 let groups=if user.admin {find_collect(&db_client().user_groups,None,None).await?} else {get_user_user_groups(&user.id).await?};
 let mut grants=find_collect(&db_client().permissions,doc!{"user_target.type":"UserGroup","resource_target.type":kind.as_ref(),"resource_target.id":id},None).await?;
 if !user.admin && !permission.specific.contains(&SpecificPermission::ManageAccess) { grants.retain(|p|groups.iter().any(|g|serde_json::to_value(&p.user_target).ok().and_then(|v|v["id"].as_str().map(str::to_string))==Some(g.id.clone()))); }
 Ok(Json(json!({"owner_group_id":owner,"groups":groups,"grants":grants,"effective":permission,"can_manage":user.admin||permission.specific.contains(&SpecificPermission::ManageAccess)})))
}
#[derive(Deserialize)] struct Grant { target:ResourceTarget, group_id:String, permission:PermissionLevelAndSpecifics, #[serde(default)] owner:bool, confirmation:String }
async fn grant(Extension(user):Extension<User>,Json(input):Json<Grant>)->mogh_error::Result<Json<Value>> {
 let _guard=access::MUTATION.lock().await;
 if !access::active() {return Err(anyhow!("Review and activate group access first").into());}
 let current=get_user_permission_on_target(&user,&input.target).await?;
 if !user.admin && (!current.specific.contains(&SpecificPermission::ManageAccess)||!current.fulfills(&input.permission)) {return Err(anyhow!("Cannot grant permissions beyond your effective access").into());}
 let(kind,id)=input.target.extract_variant_id();
 let item=access::collection(kind).find_one(doc!{"_id":ObjectId::parse_str(id)?}).await?.context("Resource not found")?;
 if input.confirmation!=item.get_str("name").unwrap_or_default() {return Err(anyhow!("Type the resource name to confirm access changes").into());}
 let group=access::group(&input.group_id).await?;
 if input.owner {admin(&user)?;access::set_owner(&input.target,&group.id).await?;}
 else {
   access::require_group_target(&komodo_client::entities::permission::UserTarget::UserGroup(group.id.clone())).await?;
   db_client().permissions.update_one(doc!{"user_target.type":"UserGroup","user_target.id":&group.id,"resource_target.type":kind.as_ref(),"resource_target.id":id},doc!{"$set":{"level":input.permission.level.as_ref(),"specific":to_bson(&input.permission.specific)?}}).upsert(true).await?;
 }
 db_client().db.collection::<database::bson::Document>("AccessAudit").insert_one(doc!{"actor":&user.id,"target":to_bson(&input.target)?,"group":&group.id,"owner":input.owner,"permission":to_bson(&input.permission)?,"at":komodo_client::entities::komodo_timestamp()}).await?;
 Ok(Json(json!({"saved":true})))
}
#[derive(Deserialize)] struct GroupPolicy {id:String,create:Vec<ResourceTargetVariant>,owned:PermissionLevelAndSpecifics,#[serde(default)] git_accounts:Vec<String>,#[serde(default)] git_write_accounts:Vec<String>,confirmation:String}
async fn group(Extension(user):Extension<User>,Json(input):Json<GroupPolicy>)->mogh_error::Result<Json<Value>> {
 let _guard=access::MUTATION.lock().await;admin(&user)?;access::protect_group(&input.id,None).await?;
 let group=access::group(&input.id).await?;
 if input.confirmation!=group.name {return Err(anyhow!("Type the group name to confirm").into());}
 if !input.create.is_empty() && input.owned.level < PermissionLevel::Read {return Err(anyhow!("Groups that create resources need at least Viewer on owned resources").into());}
 if input.create.iter().any(|t|!access::resource_types().contains(t)) {return Err(anyhow!("Invalid resource type").into());}
 update_one_by_id(&db_client().user_groups,&group.id,doc!{"$set":{"create":to_bson(&input.create)?,"owned":to_bson(&input.owned)?,"git_accounts":to_bson(&input.git_accounts)?,"git_write_accounts":to_bson(&input.git_write_accounts)?}},None).await?;
 Ok(Json(json!({"saved":true})))
}
#[derive(Deserialize)] struct Effective {user_id:String}
async fn effective(Extension(user):Extension<User>,Json(input):Json<Effective>)->mogh_error::Result<Json<Value>> {
 if user.id!=input.user_id {admin(&user)?;}
 let subject=crate::helpers::query::get_user(&input.user_id).await?;
 let groups=get_user_user_groups(&subject.id).await?;
 let mut rows=Vec::new();
 for kind in access::resource_types() {
   for item in find_collect(&access::collection(kind),None,None).await? {
      let id=item.get_object_id("_id")?.to_hex(); let target:ResourceTarget=serde_json::from_value(json!({"type":kind,"id":id}))?;
      let perm=get_user_permission_on_target(&subject,&target).await?;
      if perm.level==PermissionLevel::None && perm.specific.is_empty() {continue;}
      let grants=find_collect(&db_client().permissions,doc!{"user_target.type":"UserGroup","user_target.id":{"$in":groups.iter().map(|g|g.id.clone()).collect::<Vec<_>>()} ,"resource_target.type":kind.as_ref(),"resource_target.id":&id},None).await?;
      let owner=item.get_str("owner_group_id").unwrap_or_default();
      let sources=groups.iter().filter(|g|(g.id==owner&&(g.owned.level!=PermissionLevel::None||!g.owned.specific.is_empty()))||g.all.get(&kind).is_some_and(|p|p.level!=PermissionLevel::None||!p.specific.is_empty())||grants.iter().any(|p|(p.level!=PermissionLevel::None||!p.specific.is_empty())&&matches!(&p.user_target,komodo_client::entities::permission::UserTarget::UserGroup(id) if id==&g.id))).map(|g|g.name.clone()).collect::<Vec<_>>();
      rows.push(json!({"target":target,"name":item.get_str("name").unwrap_or_default(),"permission":perm,"sources":sources}));
   }
 }
 Ok(Json(json!({"page_access":access::page_access(&groups),"groups":groups,"resources":rows})))
}
async fn targets(Extension(user):Extension<User>)->mogh_error::Result<Json<Value>> {
 let mut servers=Vec::new();
 for server in find_collect(&db_client().servers,None,None).await? {
   let p=crate::permission::get_user_permission_on_resource::<komodo_client::entities::server::Server>(&user,&server.id).await?;
   if p.specific.contains(&SpecificPermission::Attach) {servers.push(json!({"id":server.id,"name":server.name}));}
 }
 Ok(Json(json!(servers)))
}

async fn git_accounts(Extension(user):Extension<User>)->mogh_error::Result<Json<Value>> {
 if !access::active() && !user.admin { return Ok(Json(json!([]))); }
 let mut accounts=Vec::new();
 for a in find_collect(&db_client().git_accounts,doc!{"domain":"github.com"},None).await? {
  if access::check_git(&user,&a.username,false).await.is_ok() {accounts.push(json!({"username":a.username,"domain":a.domain,"can_write":access::check_git(&user,&a.username,true).await.is_ok()}));}
 }
 Ok(Json(json!(accounts)))
}
// Port collision evidence without leaking other groups' service names, IDs or images.
async fn ports(Extension(user):Extension<User>,Json(input):Json<Target>)->mogh_error::Result<Json<Value>> {
 let ResourceTarget::Stack(id)=input.target else {return Err(anyhow!("Stack target required").into());};
 let stack=crate::permission::get_check_permissions::<komodo_client::entities::stack::Stack>(&id,&user,PermissionLevel::Execute.into()).await?;
 let cache=crate::state::server_status_cache().get_or_insert_default(&stack.config.server_id).await;
 let services=crate::state::stack_status_cache().get_or_insert_default(&stack.id).await;
 let own: std::collections::HashSet<_>=services.curr.services.iter().filter_map(|s|s.container.as_ref().and_then(|c|c.id.clone())).collect();
 let containers=cache.docker.as_ref().map(|d|d.containers.iter().filter(|c| !c.id.as_ref().is_some_and(|id|own.contains(id))).map(|c|json!({"name":"Reserved port","state":c.state,"ports":c.ports})).collect::<Vec<_>>());
 Ok(Json(json!({"containers":containers,"available":containers.is_some()})))
}

#[derive(Deserialize)] struct PagePolicy {id:String,pages:indexmap::IndexMap<String,PermissionLevel>,confirmation:String}
async fn pages(Extension(user):Extension<User>,Json(input):Json<PagePolicy>)->mogh_error::Result<Json<Value>> {
 let _guard=access::MUTATION.lock().await; admin(&user)?;
 if !access::active() {return Err(anyhow!("Group access is not active").into());}
 access::protect_group(&input.id,None).await?;
 let group=access::group(&input.id).await?;
 if input.confirmation!=group.name {return Err(anyhow!("Type the group name to confirm").into());}
 if input.pages.keys().any(|page|!access::PAGE_NAMES.contains(&page.as_str())) || input.pages.get("Dashboard").is_some_and(|p|*p>PermissionLevel::Read) {return Err(anyhow!("Invalid page or level").into());}
 update_one_by_id(&db_client().user_groups,&group.id,doc!{"$set":{"pages":to_bson(&input.pages)?}},None).await?;
 db_client().db.collection::<database::bson::Document>("AccessAudit").insert_one(doc!{"action":"page_access","actor":&user.id,"group":&group.id,"pages":to_bson(&input.pages)?,"at":komodo_client::entities::komodo_timestamp()}).await?;
 Ok(Json(json!({"saved":true})))
}
