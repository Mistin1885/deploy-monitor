//! Group-only access policy with a reviewed migration.
use std::sync::{LazyLock, atomic::{AtomicBool, Ordering}};
use anyhow::{anyhow, Context};
use database::{bson::{doc, Document, to_bson, oid::ObjectId}, mungos::{find::find_collect, by_id::update_one_by_id}};
use komodo_client::entities::{ResourceTarget, ResourceTargetVariant, permission::{PermissionLevel, PermissionLevelAndSpecifics, SpecificPermission}, resource::Resource, user::{User, admin_service_user}, user_group::UserGroup};
use crate::{state::db_client, helpers::query::get_user_user_groups, resource::KomodoResource};
use tokio::sync::Mutex;

static ACTIVE: AtomicBool = AtomicBool::new(false);
pub static MUTATION: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));
tokio::task_local! { pub static OWNER: String; }
pub fn active() -> bool { ACTIVE.load(Ordering::Acquire) }
pub async fn init() -> anyhow::Result<()> {
    let active = db_client().db.collection::<Document>("AccessPolicy").find_one(doc!{"_id":"groups-v1", "active":true}).await?.is_some();
    if active { remove_legacy_groups().await?; initialize_page_access().await?; initialize_member_features().await?; }
    ACTIVE.store(active, Ordering::Release); Ok(())
}

pub const FALLBACK: &str = "unassigned-v1";

pub fn enable_member_features(group: &mut UserGroup) {
    use ResourceTargetVariant::{Server, Stack, Procedure};
    if group.platform_admin || group.system == "admins" { return; }
    for kind in [Stack, Procedure, Server] {
        if !group.create.contains(&kind) { group.create.push(kind); }
    }
    group.pages.extend(admin_pages());
    group.owned.elevate(&PermissionLevel::Write.all());
    // Target selection alone gives no host shell, host monitoring or server management.
    group.all.entry(Server).or_default().elevate(&PermissionLevel::None.attach());
}

// Run once per installation. Later admin edits must survive restarts.
async fn initialize_member_features() -> anyhow::Result<()> {
    let db = db_client();
    let policy = db.db.collection::<Document>("AccessPolicy");
    let marker = doc!{"_id":"member-features-v1"};
    if policy.find_one(marker.clone()).await?.is_some() { return Ok(()); }
    if db.user_groups.find_one(doc!{"system":FALLBACK}).await?.is_none() {
        let mut name = String::from("Default");
        while db.user_groups.find_one(doc!{"name":&name}).await?.is_some() {
            name.push_str("-Users");
        }
        ensure_group(&name, FALLBACK, vec![], false, Default::default(), owner_permissions(), vec![], false).await?;
    }
    for mut g in find_collect(&db.user_groups, None, None).await? {
        if g.platform_admin || g.system == "admins" { continue; }
        enable_member_features(&mut g);
        update_one_by_id(&db.user_groups,&g.id,doc!{"$set":{
            "pages":to_bson(&g.pages)?, "owned":to_bson(&g.owned)?,
            "create":to_bson(&g.create)?, "all":to_bson(&g.all)?
        }},None).await?;
    }
    policy.update_one(marker,doc!{"$set":{"applied_at":komodo_client::entities::komodo_timestamp()}}).upsert(true).await?;
    Ok(())
}

pub fn needs_fallback(id: &str, groups: &[UserGroup]) -> bool {
    !User::is_service_user(id) && ObjectId::parse_str(id).is_ok()
        && !groups.iter().any(|g| g.users.iter().any(|member| member == id))
}

pub fn require_image_admin(user: &User) -> anyhow::Result<()> {
    if !user.admin { return Err(anyhow!("Image management requires a platform administrator")); }
    Ok(())
}

// Images is never delegated through group page grants, including legacy records.
pub const PAGE_NAMES: [&str; 4] = ["Dashboard", "Containers", "Terminals", "Volumes"];
pub fn admin_pages() -> indexmap::IndexMap<String, PermissionLevel> {
    [("Dashboard".into(),PermissionLevel::Read),("Volumes".into(),PermissionLevel::Write),("Containers".into(),PermissionLevel::Write),("Terminals".into(),PermissionLevel::Write)].into_iter().collect()
}
pub fn page_access(groups: &[UserGroup]) -> indexmap::IndexMap<String, PermissionLevel> {
    PAGE_NAMES.into_iter().map(|page| (page.into(), groups.iter().filter_map(|g|g.pages.get(page).copied()).max().unwrap_or_default())).collect()
}
pub async fn require_page(user: &User, page: &str, required: PermissionLevel) -> anyhow::Result<()> {
    if !active() || admin_service_user(&user.id).is_some() { return Ok(()); }
    let pages=page_access(&get_user_user_groups(&user.id).await?);
    if pages.get(page).copied().unwrap_or_default() < required {
        return Err(anyhow!("Your groups do not grant the required {} access", page));
    }
    Ok(())
}
fn infer_page_access(pages: &mut indexmap::IndexMap<String, PermissionLevel>, kind: ResourceTargetVariant, permission: &PermissionLevelAndSpecifics) {
    if kind == ResourceTargetVariant::Server && permission.level >= PermissionLevel::Read {
        // Previously Execute also allowed container destruction/pruning.
        let level=if permission.level>=PermissionLevel::Execute {PermissionLevel::Write} else {PermissionLevel::Read};
        let current=pages.entry("Containers".into()).or_default(); *current=(*current).max(level);
    }
    if matches!(kind,ResourceTargetVariant::Server|ResourceTargetVariant::Stack|ResourceTargetVariant::Deployment) && permission.level>=PermissionLevel::Read && permission.specific.contains(&SpecificPermission::Terminal) {
        let level=if permission.level==PermissionLevel::Write {PermissionLevel::Write} else {PermissionLevel::Execute};
        let current=pages.entry("Terminals".into()).or_default(); *current=(*current).max(level);
    }
}
/// One-time initialization preserves existing feature access; new groups default to none.
async fn initialize_page_access() -> anyhow::Result<()> {
    for group in find_collect(&db_client().user_groups,doc!{"pages":{"$exists":false}},None).await? {
        let mut pages=if group.system=="admins" {admin_pages()} else {[("Dashboard".into(),PermissionLevel::Read)].into_iter().collect()};
        if group.system!="admins" {
            let grants=find_collect(&db_client().permissions,doc!{"user_target.type":"UserGroup","user_target.id":&group.id},None).await?;
            for kind in resource_types() {
                for item in find_collect(&collection(kind),None,None).await? {
                    let id=item.get_object_id("_id")?.to_hex();
                    let p=resolve_grants(std::slice::from_ref(&group),item.get_str("owner_group_id").unwrap_or_default(),kind,&id,&grants);
                    infer_page_access(&mut pages,kind,&p);
                }
            }
        }
        db_client().user_groups.update_one(doc!{"_id":ObjectId::parse_str(&group.id)?,"pages":{"$exists":false}},doc!{"$set":{"pages":to_bson(&pages)?}}).await?;
    }
    Ok(())
}
pub fn resource_types() -> Vec<ResourceTargetVariant> {
    use ResourceTargetVariant::*;
    vec![Server, Stack, Deployment, Repo, Build, Builder, Procedure, Action, ResourceSync, Swarm, Alerter]
}
pub fn owner_permissions() -> PermissionLevelAndSpecifics {
    PermissionLevel::Write.specifics([SpecificPermission::Inspect, SpecificPermission::Logs, SpecificPermission::Delete, SpecificPermission::ManageAccess].into_iter().collect())
}
pub async fn project_user(mut user: User) -> anyhow::Result<User> {
    if !active() || admin_service_user(&user.id).is_some() { return Ok(user); }
    let groups = get_user_user_groups(&user.id).await?;
    user.admin = groups.iter().any(|g| g.platform_admin);
    // Compatibility presentation only. Authorization comes from current group membership.
    user.super_admin = user.admin;
    user.create_server_permissions = groups.iter().any(|g| g.create.contains(&ResourceTargetVariant::Server));
    user.create_build_permissions = groups.iter().any(|g| g.create.contains(&ResourceTargetVariant::Build));
    user.all.clear();
    Ok(user)
}
pub async fn permission<T: KomodoResource>(user: &User, resource: &Resource<T::Config,T::Info>) -> anyhow::Result<PermissionLevelAndSpecifics> {
    if admin_service_user(&user.id).is_some() { return Ok(PermissionLevel::Write.all()); }
    let groups = get_user_user_groups(&user.id).await?;
    let kind = T::resource_type();
    let ids: Vec<_> = groups.iter().map(|g| g.id.clone()).collect();
    let grants = find_collect(&db_client().permissions, doc!{"user_target.type":"UserGroup", "user_target.id":{"$in":ids}, "resource_target.type":kind.as_ref(), "resource_target.id":&resource.id}, None).await?;
    let result = resolve_grants(&groups, &resource.owner_group_id, kind, &resource.id, &grants);
    Ok(result)
}
pub async fn creation_group<T: KomodoResource>(user: &User) -> anyhow::Result<String> {
    if !active() { return Ok(String::new()); }
    let groups = if admin_service_user(&user.id).is_some() {
        find_collect(&db_client().user_groups, doc!{"system":"admins"}, None).await?
    } else { get_user_user_groups(&user.id).await? };
    let eligible: Vec<_> = groups.into_iter().filter(|g| g.create.contains(&T::resource_type()) && g.owned.level >= PermissionLevel::Read).collect();
    let selected = OWNER.try_with(Clone::clone).unwrap_or_default();
    if !selected.is_empty() {
        return eligible.iter().find(|g| g.id == selected).map(|g| g.id.clone()).context("Selected owner group does not permit you to create this resource");
    }
    if user.admin && let Some(admin) = eligible.iter().find(|g| g.system == "admins") {
        return Ok(admin.id.clone());
    }
    if eligible.len() == 1 { return Ok(eligible[0].id.clone()); }
    Err(anyhow!("Select an owner group with permission to create this resource"))
}
pub async fn require_group_target(target: &komodo_client::entities::permission::UserTarget) -> anyhow::Result<()> {
    if !active() { return Ok(()); }
    let komodo_client::entities::permission::UserTarget::UserGroup(id) = target else { return Err(anyhow!("Individual grants are disabled. Assign permissions to a user group.")); };
    let group = group(id).await?;
    if group.system == "admins" { return Err(anyhow!("The built-in Admins grants are protected")); }
    Ok(())
}
pub async fn group(id: &str) -> anyhow::Result<UserGroup> {
    let filter = ObjectId::parse_str(id).map(|id| doc!{"_id":id}).unwrap_or_else(|_| doc!{"name":id});
    db_client().user_groups.find_one(filter).await?.context("Group not found")
}
pub async fn protect_group(id: &str, remaining: Option<&[String]>) -> anyhow::Result<()> {
    if !active() { return Ok(()); }
    let group = group(id).await?;
    if group.system == "admins" {
        if let Some(remaining) = remaining {
            if db_client().users.count_documents(doc!{"_id":{"$in": remaining.iter().filter_map(|s| ObjectId::parse_str(s).ok()).collect::<Vec<_>>()},"enabled":true}).await? == 0 {
                return Err(anyhow!("Keep at least one enabled member in Admins"));
            }
        } else { return Err(anyhow!("The default Admins group cannot be renamed, deleted or changed to Everyone")); }
    }
    Ok(())
}
pub async fn protect_user(id: &str) -> anyhow::Result<()> {
    if !active() { return Ok(()); }
    let group = db_client().user_groups.find_one(doc!{"system":"admins", "users":id}).await?;
    if let Some(group) = group { let remaining:Vec<_>=group.users.into_iter().filter(|x|x!=id).collect(); protect_group(&group.id, Some(&remaining)).await?; }
    Ok(())
}
pub async fn owned_count(group: &str) -> anyhow::Result<u64> {
    let mut count=0;
    for kind in resource_types() { count += collection(kind).count_documents(doc!{"owner_group_id":group}).await?; }
    Ok(count)
}
pub fn collection(kind: ResourceTargetVariant) -> database::mungos::mongodb::Collection<Document> {
    // Resource collections use their Rust resource variant as their Mongo collection name.
    db_client().db.collection(kind.as_ref())
}
pub async fn set_owner(target: &ResourceTarget, owner: &str) -> anyhow::Result<()> {
    let (kind,id)=target.extract_variant_id();
    if !resource_types().contains(&kind) { return Err(anyhow!("Unsupported resource")); }
    update_one_by_id(&collection(kind), id, doc!{"$set":{"owner_group_id":owner}}, None).await?; Ok(())
}

pub async fn migration_preview() -> anyhow::Result<serde_json::Value> {
    let users=find_collect(&db_client().users, None, None).await?;
    let mut resources=Vec::new();
    for kind in resource_types() {
        for r in find_collect(&collection(kind), None, None).await? {
            resources.push(serde_json::json!({"type":kind,"id":r.get_object_id("_id")?.to_hex(),"name":r.get_str("name").unwrap_or_default(),"owner_group_id":r.get_str("owner_group_id").unwrap_or_default(),"base_permission":r.get("base_permission").map(|v|serde_json::to_value(v).unwrap_or_default())}));
        }
    }
    let grants=find_collect(&db_client().permissions, None, None).await?;
    let groups=find_collect(&db_client().user_groups, None, None).await?;
    // Snapshot hash is opaque; raw credential material is deliberately excluded.
    let summary=serde_json::json!({"active":active(),"admins":users.iter().filter(|u|u.admin).map(|u|serde_json::json!({"id":u.id,"name":u.username,"enabled":u.enabled,"was_super_admin":u.super_admin})).collect::<Vec<_>>(),"users":users.iter().map(|u|serde_json::json!({"id":u.id,"name":u.username,"all":u.all})).collect::<Vec<_>>(),"resources":resources,"groups":groups,"grants":grants,"transparent_mode":crate::config::core_config().transparent_mode});
    use std::hash::{Hash,Hasher};
    let mut hasher=std::collections::hash_map::DefaultHasher::new(); summary.to_string().hash(&mut hasher);
    Ok(serde_json::json!({"snapshot":format!("{:016x}",hasher.finish()),"plan":summary,"changes":["Existing administrators join the protected Admins group and can manage membership.","Existing resources become owned by Admins unless an owner has already been selected.","Individual grants and user-wide permissions stop applying; no replacement groups are created.","Resource base permissions and transparent mode stop applying. Existing explicitly configured group grants remain.","Server-specific permissions no longer flow to unrelated deployments. Attach-only deployment targets do not expose host containers.","New users receive no group membership or resource permissions automatically."]}))
}
async fn ensure_group(name: &str, system: &str, users: Vec<String>, everyone: bool, all: indexmap::IndexMap<ResourceTargetVariant,PermissionLevelAndSpecifics>, owned: PermissionLevelAndSpecifics, create: Vec<ResourceTargetVariant>, platform_admin: bool) -> anyhow::Result<UserGroup> {
    if let Some(group)=db_client().user_groups.find_one(doc!{"system":system}).await? { return Ok(group); }
    let group=UserGroup{name:name.into(),system:system.into(),users,everyone,all,owned,create,platform_admin,pages:if platform_admin { admin_pages() } else {Default::default()},..Default::default()};
    let id=db_client().user_groups.insert_one(&group).await?.inserted_id.as_object_id().context("Missing group ID")?.to_hex();
    self::group(&id).await
}
fn preserve_group_delete(mut p: PermissionLevelAndSpecifics) -> PermissionLevelAndSpecifics {
    if p.level==PermissionLevel::Write { p.specific.insert(SpecificPermission::Delete); }
    p
}
// Remove only groups generated by the discontinued compatibility migration.
// Ordinary user-created groups, including similarly named groups, are untouched.
async fn remove_legacy_groups() -> anyhow::Result<()> {
    let groups = find_collect(&db_client().user_groups, doc!{"$or":[{"system":"legacy-shared"},{"system":{"$regex":"^legacy-user-[0-9a-f]{24}$"}}]}, None).await?;
    if groups.is_empty() { return Ok(()); }
    let admins = db_client().user_groups.find_one(doc!{"system":"admins"}).await?.context("Admins group is required before removing compatibility groups")?;
    for group in groups {
        for kind in resource_types() {
            collection(kind).update_many(doc!{"owner_group_id":&group.id},doc!{"$set":{"owner_group_id":&admins.id}}).await?;
        }
        db_client().permissions.delete_many(doc!{"user_target.type":"UserGroup","user_target.id":&group.id}).await?;
        db_client().db.collection::<Document>("AccessAudit").insert_one(doc!{"action":"remove_legacy_group","group_id":&group.id,"group_name":&group.name,"at":komodo_client::entities::komodo_timestamp()}).await?;
        db_client().user_groups.delete_one(doc!{"_id":ObjectId::parse_str(&group.id)?}).await?;
    }
    Ok(())
}
pub async fn migrate(snapshot: &str, actor: &User) -> anyhow::Result<()> {
    if active() { return Err(anyhow!("Group access is already active")); }
    let preview=migration_preview().await?;
    if preview["snapshot"].as_str()!=Some(snapshot) { return Err(anyhow!("Permissions changed. Refresh and review the migration again.")); }
    let users=find_collect(&db_client().users, None, None).await?;
    if !users.iter().any(|u|u.admin && u.enabled) { return Err(anyhow!("At least one enabled administrator is required")); }
    let admin=ensure_group("Admins", "admins", users.iter().filter(|u|u.admin).map(|u|u.id.clone()).collect(), false, resource_types().into_iter().map(|t|(t,PermissionLevel::Write.all())).collect(), PermissionLevel::Write.all(), resource_types(), true).await?;
    remove_legacy_groups().await?;
    for group in find_collect(&db_client().user_groups, None, None).await? {
        let all:indexmap::IndexMap<_,_> = group.all.into_iter().map(|(kind,p)|(kind,preserve_group_delete(p))).collect();
        update_one_by_id(&db_client().user_groups,&group.id,doc!{"$set":{"all":to_bson(&all)?}},None).await?;
    }
    // Make existing Write grants retain their previous delete ability.
    db_client().permissions.update_many(doc!{"user_target.type":"UserGroup","level":"Write"},doc!{"$addToSet":{"specific":"Delete"}}).await?;
    for kind in resource_types() {
        for resource in find_collect(&collection(kind), None, None).await? {
            let id=resource.get_object_id("_id")?.to_hex();
            let target: ResourceTarget=serde_json::from_value(serde_json::json!({"type":kind,"id":id}))?;
            if resource.get_str("owner_group_id").unwrap_or_default().is_empty() { set_owner(&target,&admin.id).await?; }
        }
    }
    initialize_page_access().await?; initialize_member_features().await?;
    // Publish only after every conversion succeeds. Re-running after a failure is idempotent.
    db_client().db.collection::<Document>("AccessPolicy").update_one(doc!{"_id":"groups-v1"},doc!{"$set":{"active":true,"activated_by":&actor.id,"activated_at":komodo_client::entities::komodo_timestamp(),"reviewed_snapshot":snapshot}}).upsert(true).await?;
    ACTIVE.store(true,Ordering::Release); Ok(())
}

pub async fn owner_actor(owner: &str, fallback: &User) -> anyhow::Result<User> {
    if !active() { return Ok(fallback.clone()); }
    let group = self::group(owner).await?;
    let mut actor = fallback.clone();
    actor.id = format!("group:{}", group.id);
    actor.username = format!("Group: {}", group.name);
    actor.admin = group.platform_admin;
    actor.super_admin = group.platform_admin;
    Ok(actor)
}

pub fn eligible_git_group(group: &UserGroup, user_id: &str) -> bool {
    !group.everyone && !group.platform_admin && group.system.is_empty()
        && group.users.iter().any(|id| id == user_id)
        && group.create.contains(&ResourceTargetVariant::Stack)
        && group.owned.level >= PermissionLevel::Read
}

pub fn group_git(group: &UserGroup, account: &str, write: bool) -> bool {
    group.platform_admin || group.git_write_accounts.iter().any(|a| a == account)
        || (!write && group.git_accounts.iter().any(|a| a == account))
}

pub async fn check_owner_git(owner: &str, account: &str, write: bool) -> anyhow::Result<()> {
    if !active() || account.is_empty() { return Ok(()); }
    if !group_git(&group(owner).await?, account, write) {
        anyhow::bail!("The deployment owner group does not have access to this Git account");
    }
    Ok(())
}

pub async fn check_git(user: &User, account: &str, write: bool) -> anyhow::Result<()> {
    if !active() || user.admin || account.is_empty() { return Ok(()); }
    let groups=get_user_user_groups(&user.id).await?;
    if groups.iter().any(|g| group_git(g,account,write)) {return Ok(());}
    Err(anyhow!("Your groups do not grant use of this Git account"))
}

/// The same allow-only reducer is used for detail authorization and list visibility.
pub fn resolve_grants(groups: &[UserGroup], owner: &str, kind: ResourceTargetVariant, id: &str, grants: &[komodo_client::entities::permission::Permission]) -> PermissionLevelAndSpecifics {
    use komodo_client::entities::permission::UserTarget;
    let mut result=PermissionLevelAndSpecifics::default();
    for group in groups {
        if group.id==owner {result.elevate(&group.owned);}
        if let Some(p)=group.all.get(&kind) {result.elevate(p);}
    }
    for grant in grants {
        let UserTarget::UserGroup(group_id)=&grant.user_target else {continue;};
        let (target_kind,target_id)=grant.resource_target.extract_variant_id();
        if target_kind==kind && target_id==id && groups.iter().any(|g|&g.id==group_id) {result.elevate(&PermissionLevelAndSpecifics::from(grant));}
    }
    result
}
#[cfg(test)]
mod tests {
 use super::*;
 use komodo_client::entities::permission::{Permission,UserTarget};
 fn team(id:&str)->UserGroup {UserGroup{id:id.into(),name:id.into(),owned:owner_permissions(),..Default::default()}}
 fn grant(id:&str,level:PermissionLevel,specific:Vec<SpecificPermission>)->Permission { Permission{id:String::new(),user_target:UserTarget::UserGroup(id.into()),resource_target:ResourceTarget::Stack("app".into()),level,specific:specific.into_iter().collect()} }
 #[test] fn git_selection_is_scoped_to_the_owner_not_the_union() {
   let mut a = team("a");
   let mut b = team("b");
   a.git_accounts.push("demo-1111".into());
   b.git_write_accounts.push("demo-2222".into());
   assert!(group_git(&a, "demo-1111", false));
   assert!(!group_git(&a, "demo-1111", true));
   assert!(!group_git(&a, "demo-2222", false));
   assert!(!group_git(&b, "demo-1111", false));
   assert!(group_git(&b, "demo-2222", true));
 }
 #[test] fn git_setup_requires_explicit_deployment_membership() {
   let mut g = team("ops");
   g.users.push("member".into());
   assert!(!eligible_git_group(&g,"member"));
   enable_member_features(&mut g);
   assert!(eligible_git_group(&g,"member"));
   assert!(!eligible_git_group(&g,"outsider"));
   g.everyone = true;
   assert!(!eligible_git_group(&g,"member"));
   g.everyone = false;
   g.system = FALLBACK.into();
   assert!(!eligible_git_group(&g,"member"));
   g.system.clear();
   g.platform_admin = true;
   assert!(!eligible_git_group(&g,"member"));
 }
 #[test] fn defaults_preserve_group_boundaries() {
   let id="1234567890abcdef12345678";
   let mut g=team("a");
   assert!(needs_fallback(id,&[]));
   assert!(!needs_fallback("000000000000000000000001",&[]));
   g.users.push(id.into());
   enable_member_features(&mut g);
   enable_member_features(&mut g);
   let groups=std::slice::from_ref(&g);
   assert!(!needs_fallback(id,groups));
   assert!(!g.platform_admin && !g.everyone);
   assert!(g.create.contains(&ResourceTargetVariant::Stack));
   assert!(!g.create.contains(&ResourceTargetVariant::Action));
   assert_eq!(g.pages["Volumes"],PermissionLevel::Write);
   assert_eq!(resolve_grants(groups,"a",ResourceTargetVariant::Stack,"s",&[]).level,PermissionLevel::Write);
   assert_eq!(resolve_grants(groups,"b",ResourceTargetVariant::Stack,"s",&[]).level,PermissionLevel::None);
   let server=resolve_grants(groups,"b",ResourceTargetVariant::Server,"local",&[]);
   assert_eq!(server.level,PermissionLevel::None);
   assert!(server.specific.contains(&SpecificPermission::Attach));
   assert!(!server.specific.contains(&SpecificPermission::Terminal));
 }
 #[test] fn group_union_is_order_independent_and_lower_role_does_not_deny() {
   let groups=vec![team("a"),team("b")]; let a=grant("a",PermissionLevel::Write,vec![SpecificPermission::Logs]);let b=grant("b",PermissionLevel::Read,vec![SpecificPermission::Terminal]);
   let first=resolve_grants(&groups,"other",ResourceTargetVariant::Stack,"app",&[a.clone(),b.clone()]);
   let second=resolve_grants(&groups,"other",ResourceTargetVariant::Stack,"app",&[b,a]);
   assert_eq!(first.level,PermissionLevel::Write);assert_eq!(first.level,second.level);assert!(first.fulfills(&second)&&second.fulfills(&first));assert!(first.specific.contains(&SpecificPermission::Logs)&&first.specific.contains(&SpecificPermission::Terminal));
 }
 #[test] fn no_personal_or_other_group_or_other_resource_grants() {
   let mut personal=grant("a",PermissionLevel::Write,vec![]); personal.user_target=UserTarget::User("a".into());
   let mut other=grant("a",PermissionLevel::Write,vec![]);other.resource_target=ResourceTarget::Server("app".into());
   let result=resolve_grants(&[team("a")],"admins",ResourceTargetVariant::Stack,"app",&[personal,other,grant("b",PermissionLevel::Write,vec![])]);
   assert_eq!(result.level,PermissionLevel::None);assert!(result.specific.is_empty());
 }
 #[test] fn owner_and_explicit_global_grants_follow_same_rules() {
   let mut admins=team("admins");admins.all.insert(ResourceTargetVariant::Stack,PermissionLevel::Write.all());
   assert_eq!(resolve_grants(&[admins],"team",ResourceTargetVariant::Stack,"app",&[]).level,PermissionLevel::Write);
   let owned=resolve_grants(&[team("team")],"team",ResourceTargetVariant::Stack,"app",&[]);
   assert!(owned.specific.contains(&SpecificPermission::ManageAccess));assert!(!owned.specific.contains(&SpecificPermission::Terminal));
 }
 #[test] fn attach_only_does_not_grant_host_visibility() {
   let mut team=team("team");team.all.insert(ResourceTargetVariant::Server,PermissionLevel::None.attach());
   let p=resolve_grants(&[team],"admins",ResourceTargetVariant::Server,"host",&[]);
   assert!(p.fulfills(&PermissionLevel::None.attach()));assert!(!p.fulfills(&PermissionLevel::Read.into()));assert!(!p.fulfills(&PermissionLevel::Read.logs()));
 }
 #[test] fn removing_membership_revokes_owner_and_shared_permissions() {
   assert_eq!(resolve_grants(&[],"team",ResourceTargetVariant::Stack,"app",&[grant("team",PermissionLevel::Write,vec![SpecificPermission::Terminal])]).level,PermissionLevel::None);
 }
 #[test] fn migration_preserves_delete_without_granting_access_management() {
   let converted=preserve_group_delete(PermissionLevel::Write.into());assert!(converted.specific.contains(&SpecificPermission::Delete));assert!(!converted.specific.contains(&SpecificPermission::ManageAccess));
 }
 #[test] fn image_access_is_admin_only_even_with_legacy_grants() {
   let mut group=team("legacy");
   group.pages.insert("Images".into(),PermissionLevel::Write);
   assert!(!page_access(&[group]).contains_key("Images"));
   let mut user=User::default();
   user.admin=false;
   assert!(require_image_admin(&user).is_err());
   user.admin=true;
   assert!(require_image_admin(&user).is_ok());
 }
 #[tokio::test]
 async fn non_admin_image_requests_stop_before_server_lookup() {
   use komodo_client::api::{read::{ListImages, InspectImage, ListImageHistory}, execute::{DeleteImage, PruneImages, PruneSystem}};
   use crate::api::{read::ReadArgs, execute::{ExecuteRequest, inner_handler}};
   use mogh_resolver::Resolve;
   let user = User { admin: false, ..Default::default() };
   let args = ReadArgs { user: user.clone() };
   let server = String::from("test");
   let image = String::from("test:v1");
   assert!((ListImages { server: server.clone() }).resolve(&args).await.is_err());
   assert!((InspectImage { server: server.clone(), image: image.clone() }).resolve(&args).await.is_err());
   assert!((ListImageHistory { server: server.clone(), image: image.clone() }).resolve(&args).await.is_err());
   for request in [
       ExecuteRequest::DeleteImage(DeleteImage { server: server.clone(), name: image }),
       ExecuteRequest::PruneImages(PruneImages { server: server.clone() }),
       ExecuteRequest::PruneSystem(PruneSystem { server }),
   ] {
       assert!(inner_handler(request, user.clone()).await.is_err());
   }
   for op in ["servers", "list", "pull", "tag", "delete", "prune"] {
       let result = crate::images::dispatch(user.clone(), serde_json::json!({"op": op})).await;
       assert!(result.unwrap_err().to_string().contains("platform administrator"));
   }
 }
 #[test] fn page_union_and_revocation_do_not_grant_resources() {
   let mut a=team("a"); let mut b=team("b");
   a.pages.insert("Containers".into(),PermissionLevel::Read);
   b.pages.insert("Containers".into(),PermissionLevel::Execute);
   b.pages.insert("Terminals".into(),PermissionLevel::None);
   assert_eq!(page_access(&[a.clone(),b.clone()])["Containers"],PermissionLevel::Execute);
   assert_eq!(page_access(&[b.clone(),a.clone()])["Containers"],PermissionLevel::Execute);
   assert_eq!(page_access(&[a.clone()])["Containers"],PermissionLevel::Read);
   assert_eq!(page_access(&[])["Containers"],PermissionLevel::None);
   assert_eq!(page_access(&[team("new")])["Dashboard"],PermissionLevel::None);
   assert_eq!(resolve_grants(&[a,b],"other",ResourceTargetVariant::Server,"host",&[]).level,PermissionLevel::None);
 }
 #[test] fn existing_feature_access_initialization_respects_resource_scope() {
   let mut pages=indexmap::IndexMap::new();
   infer_page_access(&mut pages,ResourceTargetVariant::Server,&PermissionLevel::None.attach());
   assert!(pages.is_empty());
   infer_page_access(&mut pages,ResourceTargetVariant::Server,&PermissionLevel::Read.into());
   assert_eq!(pages["Containers"],PermissionLevel::Read);
   assert!(!pages.contains_key("Terminals"));
   infer_page_access(&mut pages,ResourceTargetVariant::Stack,&PermissionLevel::Read.terminal());
   assert_eq!(pages["Terminals"],PermissionLevel::Execute);
   infer_page_access(&mut pages,ResourceTargetVariant::Stack,&PermissionLevel::Write.terminal());
   assert_eq!(pages["Terminals"],PermissionLevel::Write);
   assert_eq!(pages["Containers"],PermissionLevel::Read);
   infer_page_access(&mut pages,ResourceTargetVariant::Server,&PermissionLevel::Execute.into());
   assert_eq!(pages["Containers"],PermissionLevel::Write);
 }

}
