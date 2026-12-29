//! Server-local registry. Only metadata is removed, never workload files.
use anyhow::{Context, bail, ensure};
use komodo_client::entities::stack::Stack;
use mogh_resolver::Resolve;
use periphery_client::api::docker::ManagedStorage;
use serde::{Deserialize,Serialize};
use serde_json::{json,Value};
use std::{collections::BTreeMap,fs,path::{Path,PathBuf},os::unix::fs::MetadataExt,time::Duration};
use tokio::sync::RwLock;

static LOCK:RwLock<()> = RwLock::const_new(());
const DEFAULT_LOCATION: &str = "Default Storage";

fn storage_root() -> String {
    std::env::var("DM_STORAGE_ROOT").unwrap_or_else(|_| "/data/internal_service".into())
}

fn managed_directory(v: &Volume, root: &str) -> bool {
    v.kind == "bind" && valid_path(&v.source) && v.source != root
        && Path::new(&v.source).starts_with(root)
}

#[derive(Default,Serialize,Deserialize)]
struct Registry {
    locations:BTreeMap<String,String>,
    #[serde(default)] disks:BTreeMap<String,u64>,
    volumes:Vec<Volume>,
    retired:Vec<Mount>,
}
#[derive(Serialize,Deserialize,Clone)]
struct Volume {
    #[serde(default)] owner_group_id:String,
    id:String,name:String,source:String,kind:String,description:String,groups:Vec<String>,
    sharing:String,device:u64,created:i64,mounts:Vec<Mount>,history:Vec<Value>,size:Option<u64>,
}
#[derive(Serialize,Deserialize,Clone,Default)]
#[serde(default)]
struct Mount {
    stack:String,service:String,target:String,readonly:bool,host_env:String,app_env:String,
    replace:String,
}
#[derive(Deserialize,Default)]
#[serde(default)]
struct Input {
    owner_group_id:String,
    op:String,id:String,name:String,kind:String,source:String,location:String,description:String,groups:Vec<String>,
    sharing:String,confirmation:String,stack:String,mount:Mount,
}
#[derive(Deserialize)]
struct Project {id:String,name:String,project:String,repo:String,read:bool,write:bool}
#[derive(Deserialize)]
struct Group {
    id:String,write:bool,execute:bool,admins:bool,
    own_read:bool,own_write:bool,own_execute:bool,
}
#[derive(Deserialize)]
struct Request {input:Input,admin:bool,actor:String,projects:Vec<Project>,groups:Vec<Group>}
#[derive(Serialize,Clone,Default)]
struct Live {project:String,service:String,source:String,target:String,kind:String,running:bool,readonly:bool}
#[derive(Default)]
struct Inventory {live:Vec<Live>,named:BTreeMap<String,String>}
fn path()->PathBuf {crate::config::periphery_config().root_directory.join("managed-storage.json")}
fn load()->anyhow::Result<Registry>{
    let mut db:Registry=match fs::read(path()){
        Ok(raw)=>serde_json::from_slice(&raw)?,
        Err(e) if e.kind()==std::io::ErrorKind::NotFound=>Registry::default(),
        Err(e)=>return Err(e.into())
    };
    let root = storage_root();
    ensure!(valid_path(&root) && (root.starts_with("/data/") || root.starts_with("/mnt/")),
        "DM_STORAGE_ROOT must be a directory under /data or /mnt");
    let default = format!("{root}/volumes");
    if db.locations.get(DEFAULT_LOCATION).is_some_and(|old| old != &default) {
        db.disks.remove(DEFAULT_LOCATION);
    }
    db.locations.insert(DEFAULT_LOCATION.into(), default);
    Ok(db)
}
fn save(db:&Registry)->anyhow::Result<()> {super::releases::private_write(&path(),&serde_json::to_vec(db)?)}
pub async fn protect(name:Option<&str>)->anyhow::Result<tokio::sync::RwLockWriteGuard<'static,()>>{
    let guard=LOCK.write().await;
    ensure!(!load()?.volumes.iter().any(|v|v.kind=="volume"&&name.is_none_or(|n|v.source==n)),"Registered volumes are protected. Unregister before removing a volume.");
    Ok(guard)
}
fn valid_name(x:&str)->bool{x.len()<=100 && x.starts_with(|c:char|c.is_ascii_alphanumeric()) && x.bytes().all(|b|b.is_ascii_alphanumeric()||b"._-".contains(&b))}
fn valid_path(x:&str)->bool{x.starts_with('/')&&x.len()<=512&&x[1..].split('/').all(|p|!matches!(p,""|"."|"..")&&p.bytes().all(|b|b.is_ascii_alphanumeric()||b"._-".contains(&b)))}
fn safe_dir(x:&str)->bool{
    valid_path(x)&& (x.starts_with("/data/")||x.starts_with("/mnt/")) &&
    !Path::new(x).starts_with(&crate::config::periphery_config().root_directory) &&
    Path::new(x).ancestors().all(|p|match fs::symlink_metadata(p){Ok(m)=>m.is_dir(),Err(e)=>e.kind()==std::io::ErrorKind::NotFound})
}
fn device(x:&str)->anyhow::Result<u64>{
    ensure!(safe_dir(x),"Use an existing directory below /data or a configured /mnt mount, without symlinks");
    Ok(fs::metadata(x).context("Storage path not visible on server")?.dev())
}
fn overlap(a:&str,b:&str)->bool{Path::new(a).starts_with(b)||Path::new(b).starts_with(a)}
fn matches(v:&Volume,m:&Live)->bool{v.kind==m.kind && (v.source==m.source||v.kind=="bind"&&overlap(&v.source,&m.source))}
fn valid_env(x:&str)->bool{x.is_empty()||x.len()<=100&& !x.starts_with(|c:char|c.is_ascii_digit()) && x.bytes().all(|b|b.is_ascii_uppercase()||b.is_ascii_digit()||b==b'_') && !x.starts_with("COMPOSE_")&&!x.starts_with("DOCKER_")}
fn string(v:&Value)->String{v.as_str().unwrap_or_default().to_owned()}
async fn docker(args:&[&str])->anyhow::Result<String>{
    let out=tokio::time::timeout(Duration::from_secs(15),tokio::process::Command::new("docker").args(args).kill_on_drop(true).output()).await??;
    ensure!(out.status.success(),"Docker storage inspection or operation failed. Refresh and retry.");
    Ok(String::from_utf8(out.stdout)?)
}
// Periphery sees storage roots for administration. Its own same-path bind
// must not reserve every descendant as an exclusive application mount.
fn management_root(labels:&Value,m:&Value)->bool{
    labels["com.docker.compose.project"]=="servicemonitor-komodo" &&
    labels["com.docker.compose.service"]=="periphery" &&
    labels["komodo.skip"]=="true" &&
    m["Type"]=="bind" && m["Destination"]==m["Source"] &&
    m["Source"].as_str().is_some_and(|s|s=="/data"||s=="/mnt"||s.starts_with("/mnt/"))
}
async fn inventory()->anyhow::Result<Inventory>{
    let mut inv=Inventory::default();
    let names=docker(&["volume","ls","-q"]).await?;
    for chunk in names.lines().collect::<Vec<_>>().chunks(64){
        let mut args=vec!["volume","inspect","--format","{{.Name}} {{.Mountpoint}}"];
        args.extend_from_slice(chunk);
        for line in docker(&args).await?.lines(){
            let (name,root)=line.split_once(' ').context("Invalid Docker volume metadata")?;
            inv.named.insert(name.into(),root.into());
        }
    }
    let ids=docker(&["ps","-aq","--no-trunc"]).await?;
    for chunk in ids.lines().collect::<Vec<_>>().chunks(64){
        let mut args=vec!["container","inspect","--format",r#"{"running":{{.State.Running}},"labels":{{json .Config.Labels}},"mounts":{{json .Mounts}}}"#];
        args.extend_from_slice(chunk);
        for line in docker(&args).await?.lines(){
            let c:Value=serde_json::from_str(line)?;
            for m in c["mounts"].as_array().into_iter().flatten(){
                if management_root(&c["labels"],m){continue}
                if !matches!(m["Type"].as_str(),Some("volume"|"bind")){continue}
                inv.live.push(Live{project:string(&c["labels"]["com.docker.compose.project"]),service:string(&c["labels"]["com.docker.compose.service"]),
                    kind:string(&m["Type"]),target:string(&m["Destination"]),source:string(if m["Type"]=="volume"{&m["Name"]}else{&m["Source"]}),
                    running:c["running"]==true,readonly:m["RW"]!=true});
            }
        }
    }
    Ok(inv)
}
fn exists(v:&Volume,inv:&Inventory)->bool{if v.kind=="volume"{inv.named.contains_key(&v.source)}else{device(&v.source).ok()==Some(v.device)}}
impl Request {
    fn project(&self,id:&str)->Option<&Project>{self.projects.iter().find(|p|p.id==id)}
    fn allowed(&self,v:&Volume,op:&str)->bool{
        self.admin || self.groups.iter().any(|g| {
            if g.id==v.owner_group_id {
                match op {"list"=>g.own_read, "refresh"=>g.own_execute, _=>g.own_write}
            } else {
                v.groups.contains(&g.id) && match op {"list"=>true,"refresh"=>g.execute,_=>g.write}
            }
        })
    }
    fn audit(&self,v:&mut Volume,project:Option<&Project>){
        v.history.insert(0,json!({"owner_group_id":v.owner_group_id,"at":chrono::Utc::now().timestamp_millis(),"action":self.input.op,"actor":self.actor,"deployment":project.map(|p|&p.name),"repo":project.map(|p|&p.repo)}));
        v.history.truncate(100);
    }
    fn view(&self,db:&Registry,inv:&Inventory)->Value{
        let mut rows=vec![];
        let mut candidates:Vec<String>=vec![];
        for v in &db.volumes {
            if !self.allowed(v,"list"){continue}
            let active=inv.live.iter().filter(|m|matches(v,m)).collect::<Vec<_>>();
            let mut mounts=vec![];
            let mut status="Available";
            let mut conflict=false;
            let mut pending=false;
            let mut attached=false;
            for m in &v.mounts{
                let Some(p)=self.project(&m.stack) else {continue};
                attached=true;
                let actual=inv.live.iter().filter(|l|l.project==p.project&&l.service==m.service&&l.target==m.target).collect::<Vec<_>>();
                let correct=actual.iter().any(|l|l.source==v.source&&l.kind==v.kind&&l.readonly==m.readonly);
                conflict|= !actual.is_empty()&&!correct;
                pending|= !correct;
                if p.read {mounts.push(json!({"mapping":m,"name":p.name,"write":p.write,"running":correct&&actual.iter().any(|l|l.running)}));}
            }
            if attached||!active.is_empty(){status="Attached"}
            if active.iter().any(|m|m.running){status="In Use"}
            if pending{status="Pending"}
            if conflict||v.sharing=="Read only"&&active.iter().any(|l|!l.readonly){status="Conflict"}
            if !exists(v,inv){status="Missing"}
            let mut row=json!(v);
            // Legacy volumes retain every explicit grant. Only admins see the
            // default owner for records predating single-group ownership.
            if v.owner_group_id.is_empty() {
                row["owner_group_id"]=json!(self.groups.iter().find(|g|g.admins).map(|g|&g.id));
            } else if !self.admin && !self.groups.iter().any(|g|g.id==v.owner_group_id) {
                row["owner_group_id"]=Value::Null;
            }
            row["mounts"]=json!(mounts);
            row["status"]=json!(status);
            row["attachable"]=json!(self.admin || managed_directory(v, &storage_root()));
            row["write"]=json!(self.allowed(v,"attach"));
            row["execute"]=json!(self.allowed(v,"refresh"));
            row["path"]=json!(inv.named.get(&v.source).unwrap_or(&v.source));
            row["active"]=json!(active.iter().any(|l|l.running));
            row["referenced"]=json!(attached||!active.is_empty());
            row["live"]=json!(active.iter().map(|l|{
                let p=self.projects.iter().find(|p|p.project==l.project&&p.read);
                json!({"name":p.map(|x|&x.name),"stack":p.map(|x|&x.id),"target":l.target,"service":if p.is_some()||self.admin{&l.service}else{"External"},"running":l.running,"readonly":l.readonly})
            }).collect::<Vec<_>>());
            if !self.admin{
                row["history"]=Value::Null;row["groups"]=Value::Null;
                for item in mounts.iter_mut(){if item["write"]!=true{item["mapping"]["replace"]=Value::Null;}}
                row["mounts"]=json!(mounts);
            }
            rows.push(row);
        }
        if self.admin && self.input.op=="scan"{
            let mut sources=inv.named.keys().cloned().collect::<Vec<_>>();
            sources.extend(inv.live.iter().filter(|l|l.kind=="bind"&&safe_dir(&l.source)).map(|l|l.source.clone()));
            for root in db.locations.values(){
                if safe_dir(root)&&let Ok(entries)=fs::read_dir(root){
                    for e in entries.flatten().take(1000){let s=e.path().display().to_string();if safe_dir(&s){sources.push(s)}}
                }
            }
            sources.sort();sources.dedup();
            candidates=sources.into_iter().filter(|s|!db.volumes.iter().any(|v|&v.source==s)).collect();
        }
        let mut locations = db.locations.clone();
        if !self.admin { locations.retain(|name, _| name == DEFAULT_LOCATION); }
        json!({"rows":rows,"locations":locations,"candidates":candidates,"projects":self.projects.iter().filter(|p|p.write).map(|p|json!({"id":p.id,"name":p.name})).collect::<Vec<_>>()})
    }
}
async fn measure(v:&Volume)->anyhow::Result<u64>{
    let output=if v.kind=="bind"{
        let out=tokio::time::timeout(Duration::from_secs(20),tokio::process::Command::new("du").args(["-skx",&v.source]).kill_on_drop(true).output()).await??;
        ensure!(out.status.success(),"Could not measure storage");
        String::from_utf8(out.stdout)?.split_whitespace().next().context("No size")?.parse::<u64>()?*1024
    }else{
        let df=docker(&["system","df","-v"]).await?;
        let size=df.lines().skip_while(|l|!l.starts_with("Local Volumes space usage")).find_map(|l|{
            let mut fields=l.split_whitespace();
            if fields.next()?!=v.source{return None}
            fields.nth(1)
        }).context("Size unavailable")?;
        let pos=size.find(|c:char|c.is_ascii_alphabetic()).context("Missing units")?;
        let factor=match &size[pos..]{"B"=>1.,"kB"|"KB"=>1e3,"MB"=>1e6,"GB"=>1e9,"TB"=>1e12,_=>bail!("Unknown size units")};
        (size[..pos].parse::<f64>()?*factor) as u64
    };
    Ok(output)
}

// One bounded background pass per server, independent of the number of open browsers.
fn refresh_usage(db:&Registry,inv:&Inventory){
    use std::sync::atomic::{AtomicI64,Ordering};
    static NEXT:AtomicI64=AtomicI64::new(0);
    let now=chrono::Utc::now().timestamp();
    let prior=NEXT.load(Ordering::Relaxed);
    if db.volumes.is_empty()||now<prior||NEXT.compare_exchange(prior,now+900,Ordering::Relaxed,Ordering::Relaxed).is_err(){return}
    let targets=db.volumes.iter().filter(|v|exists(v,inv)).cloned().collect::<Vec<_>>();
    tokio::spawn(async move{
        for v in targets{
            if let Ok(size)=measure(&v).await{
                let _guard=LOCK.write().await;
                if let Ok(mut current)=load()&&let Some(item)=current.volumes.iter_mut().find(|a|a.id==v.id){
                    item.size=Some(size);
                    if let Err(err)=save(&current){tracing::warn!("Storage usage cache: {err}");}
                }
            }
        }
    });
}
impl Resolve<crate::api::Args> for ManagedStorage{
    async fn resolve(self,_:&crate::api::Args)->anyhow::Result<String>{
        let r:Request=serde_json::from_str(&self.payload)?;
        let i=&r.input;
        let op=i.op.as_str();
        if matches!(op,"check"|"list"|"scan"){
            let _guard=LOCK.read().await;
            let db=load()?;
            let inv=inventory().await?;
            if op=="check"{
                let p=r.project(&i.stack).filter(|p|p.read).context("Deployment not available")?;
                let mounts=inv.live.iter().filter(|l|l.project==p.project).map(|l|json!({"service":l.service,"target":l.target,"running":l.running,"readonly":l.readonly,"kind":l.kind})).collect::<Vec<_>>();
                let mut pending=false;
                let mut missing=false;
                let mut retained=vec![];
                for v in &db.volumes{
                    for m in v.mounts.iter().filter(|m|m.stack==p.id){
                        if r.allowed(v,"list"){retained.push(v.name.clone());}
                        missing|=!exists(v,&inv);
                        pending|=!inv.live.iter().any(|l|l.project==p.project&&l.service==m.service&&l.target==m.target&&l.source==v.source&&l.kind==v.kind&&l.readonly==m.readonly);
                    }
                }
                return Ok(json!({"retained":retained,"mounts":mounts,"pending":pending,"missing":missing}).to_string())
            }
            refresh_usage(&db,&inv);
            return Ok(r.view(&db,&inv).to_string())
        }
        let _guard=LOCK.write().await;
        let mut db=load()?;
        let inv=inventory().await?;
        let now=chrono::Utc::now().timestamp_millis();
        let mut result=json!({"saved":true});
        if op=="location"{
            ensure!(r.admin&&valid_name(&i.name)&&!db.locations.contains_key(&i.name),"Choose a unique storage location name");
            device(&i.source)?;
            ensure!(!db.locations.values().any(|s|overlap(s,&i.source))&&!db.volumes.iter().any(|v|v.kind=="bind"&&overlap(&v.source,&i.source)),"Overlapping storage location");
            db.disks.insert(i.name.clone(),device(&i.source)?);
            db.locations.insert(i.name.clone(),i.source.clone());
        }else{
            if matches!(op,"create"|"import"|"edit"){
                ensure!(valid_name(&i.name)&&i.description.len()<=500&&matches!(i.sharing.as_str(),"Exclusive"|"Read only"|"Read / Write"),"Invalid name, description or sharing policy");
                ensure!(!db.volumes.iter().any(|v|v.name==i.name&&(op!="edit"||v.id!=i.id)),"Name already registered");
                if !r.admin {
                    ensure!(i.groups.is_empty(),"Only administrators can share volumes");
                    if op=="create" {
                        ensure!(r.groups.iter().any(|g|g.id==i.owner_group_id&&g.own_write),"Select a writable Owner Group");
                    } else {
                        ensure!(i.owner_group_id.is_empty(),"Only administrators can transfer ownership");
                    }
                }
            }
            if matches!(op,"create"|"import"){
                ensure!(op=="create"||r.admin,"Only administrators can import");
                ensure!(r.admin || (i.kind == "bind" && i.location == DEFAULT_LOCATION && i.source.is_empty()),
                    "Create a Directory in Default Storage. Custom locations and Docker volumes require an administrator.");
                let id=uuid::Uuid::new_v4().simple().to_string();
                let source=if op=="import"{i.source.clone()}else if i.kind=="bind"{
                    let root=db.locations.get(&i.location).context("Select a storage location")?;
                    ensure!(safe_dir(root),"Unsafe storage root");
                    if i.location == DEFAULT_LOCATION && !db.disks.contains_key(&i.location) {
                        if root.starts_with("/mnt/") { device(&storage_root())?; }
                        fs::create_dir_all(root)?;
                    }
                    let disk=device(root)?;
                    ensure!(db.disks.get(&i.location).is_none_or(|d|*d==disk),"Storage disk changed. Verify the mount.");
                    db.disks.insert(i.location.clone(),disk);
                    format!("{root}/{}",i.name)
                }else{format!("dm-{id}")};
                ensure!(!db.volumes.iter().any(|v|v.source==source||v.kind=="bind"&&i.kind=="bind"&&overlap(&source,&v.source)),"Source or a parent/child is already registered");
                let dev=match i.kind.as_str(){
                    "bind"=>{
                        ensure!(safe_dir(&source)&&!db.locations.values().any(|root|Path::new(root).starts_with(&source)),"Invalid or protected storage path");
                        if op=="create"{fs::create_dir(&source).context("Cannot create directory. Import existing data instead.")?;}
                        device(&source)?
                    },
                    "volume"=>{
                        if op=="create"{docker(&["volume","create",&source]).await?;}
                        else{ensure!(valid_name(&source)&&inv.named.contains_key(&source),"Docker volume not found");}
                        0
                    },
                    _=>bail!("Unknown storage type")
                };
                let mut v=Volume{owner_group_id:i.owner_group_id.clone(),id:id.clone(),name:i.name.clone(),kind:i.kind.clone(),description:i.description.clone(),source,device:dev,groups:i.groups.clone(),created:now,sharing:i.sharing.clone(),mounts:vec![],history:vec![],size:None};
                r.audit(&mut v,None);
                db.volumes.push(v);
                result["id"]=json!(id);
            }else{
                let index=db.volumes.iter().position(|v|v.id==i.id&&r.allowed(v,op)).context("Volume unavailable")?;
                let mut v=db.volumes[index].clone();
                v.mounts.retain(|m|r.project(&m.stack).is_some());
                let used=inv.live.iter().any(|l|matches(&v,l));
                if matches!(op,"detach"|"unregister")||op=="edit"&&r.admin&&(v.groups!=i.groups||v.owner_group_id!=i.owner_group_id){ensure!(i.confirmation==v.name,"Type the current volume name to confirm");}
                let mut project=None;
                match op{
                    "edit"=>{
                        ensure!(i.sharing==v.sharing||!used&&v.mounts.is_empty(),"Detach before changing sharing");
                        v.name=i.name.clone();v.description=i.description.clone();v.sharing=i.sharing.clone();
                        if r.admin {
                            v.owner_group_id=i.owner_group_id.clone();
                            v.groups=i.groups.clone();
                        }
                    },
                    "unregister"=>{
                        ensure!(r.admin&&!used&&v.mounts.is_empty(),"Detach and remove all container references before unregistering");
                    },
                    "refresh"=>{
                        ensure!(exists(&v,&inv),"Storage missing");
                        v.size=Some(measure(&v).await?);

                    },
                    "attach"|"detach"=>{
                        let p=r.project(&i.stack).filter(|p|p.write).context("Deployment write access required")?;
                        project=Some(p);
                        let mut m=i.mount.clone();m.stack=p.id.clone();
                        let same=|x:&Mount|x.stack==p.id&&x.service==m.service&&x.target==m.target;
                        if op=="detach"{
                            let old=v.mounts.iter().find(|x|same(x)).context("Mapping no longer exists")?.clone();
                            v.mounts.retain(|x|!same(x));
                            db.retired.push(old);
                        }else{
                            ensure!(r.admin || managed_directory(&v, &storage_root()),
                                "Attach a Directory under Default Storage. Other storage requires an administrator.");
                            ensure!(exists(&v,&inv)&&valid_name(&m.service)&&valid_path(&m.target)&&!["/proc","/sys","/dev","/var/run/docker.sock","/run/docker.sock"].iter().any(|x|overlap(x,&m.target)),"Check source, service and absolute container directory");
                            ensure!(valid_env(&m.host_env)&&valid_env(&m.app_env)&& (m.host_env.is_empty()||v.kind=="bind"&&m.app_env!=m.host_env),"Invalid path variable");
                            ensure!(v.sharing!="Read only"||m.readonly,"This volume requires read-only access");
                            ensure!(v.sharing!="Exclusive"||v.mounts.is_empty()&&inv.live.iter().filter(|l|matches(&v,l)).all(|l|l.project==p.project&&l.service==m.service&&l.target==m.target),"Volume in use by another mount");
                            ensure!(!db.volumes.iter().flat_map(|x|&x.mounts).any(|x|x.stack==p.id&& (x.service==m.service&&overlap(&m.target,&x.target)||!m.host_env.is_empty()&&m.host_env==x.host_env||!m.app_env.is_empty()&&m.app_env==x.app_env&&x.service==m.service)),"Detach the conflicting mapping first");
                            if !m.replace.is_empty(){ensure!(i.confirmation==v.name,"Confirm replacement by typing the new volume name");}
                            db.retired.retain(|x|!same(x));
                            v.mounts.push(m);
                        }
                    },
                    _=>bail!("Unsupported operation")
                }
                r.audit(&mut v,project);
                if op=="unregister"{db.volumes.remove(index);}else{db.volumes[index]=v;}
            }
        }
        save(&db)?;
        Ok(result.to_string())
    }
}

// Hold a shared lease through Compose up/run, so a mapping cannot change mid-build.
pub async fn prepare(stack:&mut Stack)->anyhow::Result<tokio::sync::RwLockReadGuard<'static,()>>{
    let lease=LOCK.read().await;
    let db=load()?;
    let pairs=db.volumes.iter().flat_map(|v|v.mounts.iter().map(move|m|(v,m))).filter(|(_,m)|m.stack==stack.id).collect::<Vec<_>>();
    if !pairs.is_empty(){
        let inv=inventory().await?;
        for (v,m) in pairs {
            ensure!(exists(v,&inv),"Volume {} is missing or its disk changed. Review Volumes.",v.name);
            if v.sharing=="Exclusive"{
                ensure!(inv.live.iter().filter(|l|matches(v,l)).all(|l|l.project==stack.project_name(false)&&l.service==m.service&&l.target==m.target),"Exclusive volume {} is in use",v.name);
            }
            if !m.host_env.is_empty(){
                ensure!(!stack.config.files_on_host,"Use a managed environment for volume variables");
                let mut lines=stack.config.environment.lines().filter(|l|!l.split_once('=').is_some_and(|(key,_)|key.trim()==m.host_env)).collect::<Vec<_>>().join("\n");
                lines.push_str(&format!("\n{}={}\n",m.host_env,v.source));
                stack.config.environment=lines;
            }
        }
    }
    Ok(lease)
}
pub fn apply(stack: &Stack, doc: &mut Value, restore: bool, storage_admin: bool) -> anyhow::Result<()> {
    let db = load()?;
    rewrite(&db, &stack.id, doc, restore)?;
    enforce_storage(&db, &stack.id, doc, storage_admin, &storage_root())
}

// Check the final Compose document after environment expansion, replacements
// and history reconciliation. A path prefix alone never grants access.
fn enforce_storage(db: &Registry, id: &str, doc: &mut Value, admin: bool, root: &str) -> anyhow::Result<()> {
    if admin { return Ok(()); }
    for (name, service) in doc["services"].as_object().context("Invalid Compose services")? {
        ensure!(service["volumes_from"].is_null() || service["volumes_from"].as_array().is_some_and(Vec::is_empty),
            "Service {name}: volumes_from is not allowed. Attach each directory in Volumes.");
        if service["volumes"].is_null() { continue; }
        for entry in service["volumes"].as_array().context("Invalid Compose volumes")? {
            if entry["type"] == "tmpfs" { continue; }
            let target = entry["target"].as_str().context("Missing container volume target")?;
            ensure!(entry["type"] == "bind" && db.volumes.iter().any(|v| {
                managed_directory(v, root) && entry["source"] == v.source && v.mounts.iter().any(|m|
                    m.stack == id && m.service == *name && m.target == target && entry["read_only"] == m.readonly)
            }), "Service {name} → {target}: unmanaged storage. Open Volumes, create or select a Directory under {root}, attach it to this service and target, then deploy again. Review existing data before replacing a source.");
        }
    }
    // No named mounts remain. Compose should not create unused project volumes.
    if let Some(map) = doc.as_object_mut() { map.remove("volumes"); }
    Ok(())
}
fn rewrite(db:&Registry,id:&str,doc:&mut Value,restore:bool)->anyhow::Result<()>{
    if restore {
        for old in db.retired.iter().filter(|m|m.stack==id){
            if let Some(mounts)=doc.get_mut("services").and_then(|s|s.get_mut(&old.service)).and_then(|s|s.get_mut("volumes")).and_then(Value::as_array_mut){
                mounts.retain(|x|x["target"]!=old.target);
            }
        }
    }
    for v in &db.volumes{
        for m in v.mounts.iter().filter(|m|m.stack==id){
            ensure!(doc["services"][&m.service].is_object(),"Volume service missing. Review Volumes.");
            let key=format!("dm_{}",v.id);
            let named=v.kind=="volume";
            let src=if named{&key}else{&v.source};
            let existing=doc["services"][&m.service]["volumes"].as_array().into_iter().flatten().find(|x|x["target"]==m.target);
            if let Some(x)=existing{
                let mut original=string(&x["source"]);
                if x["type"]=="volume"&&let Some(actual)=doc["volumes"][&original]["name"].as_str(){original=actual.to_owned();}
                ensure!(restore||original==v.source&&x["type"]==v.kind||!m.replace.is_empty()&&m.replace==original,"Compose source changed for {} at {}. Review and explicitly replace it in Volumes.",m.service,m.target);
                ensure!(restore||x["read_only"]!=true||m.readonly||!m.replace.is_empty(),"Explicit confirmation required to make a read-only mount writable");
            }
            if named{
                ensure!(doc["volumes"][&key].is_null()||doc["volumes"][&key]["name"]==v.source,"Volume name collision");
                doc["volumes"][&key]=json!({"external":true,"name":v.source});
            }
            let service=doc["services"].get_mut(&m.service).context("Volume service missing. Review Volumes.")?;
            if service["volumes"].is_null(){service["volumes"]=json!([]);}
            let mounts=service["volumes"].as_array_mut().context("Invalid service mounts")?;
            ensure!(!mounts.iter().any(|x|x["target"].as_str().is_some_and(|s|s!=m.target&&overlap(s,&m.target))),"Overlapping mount targets");
            mounts.retain(|x|x["target"]!=m.target);
            let mut entry=json!({"type":v.kind,"target":m.target,"source":src,"read_only":m.readonly});
            if !named{entry["bind"]=json!({"create_host_path":false});}
            mounts.push(entry);
            if !m.app_env.is_empty(){
                ensure!(service["environment"].is_null()||service["environment"].is_object(),"Invalid service environment");
                service["environment"][&m.app_env]=json!(m.target);
            }
        }
    }
    Ok(())
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]fn root_visibility_is_not_application_usage(){
        let mut labels=json!({"com.docker.compose.project":"servicemonitor-komodo","com.docker.compose.service":"periphery","komodo.skip":"true"});
        let root=json!({"Type":"bind","Source":"/data","Destination":"/data"});
        assert!(management_root(&labels,&root));
        labels["com.docker.compose.service"]=json!("web");
        assert!(!management_root(&labels,&root));
        assert!(overlap("/data","/data/app"));
    }
    #[test]fn paths(){
        for s in ["/","/data/../etc","/data//temp","/tmp/$var","not-absolute"]{assert!(!valid_path(s))}
        assert!(valid_path("/var/lib/postgresql"));
        assert!(overlap("/data/app","/data/app/db"));assert!(!overlap("/data/app","/data/app2"));
        assert!(!valid_env("COMPOSE_FILE"));assert!(!valid_env("DATA\nDIR"));
    }
    #[test]fn owner_scope_and_transfer(){
        let mut v:Volume=serde_json::from_value(json!({
            "id":"v","name":"existing","kind":"volume","source":"existing","device":0,"groups":["shared"],
            "sharing":"Exclusive","description":"","mounts":[],"history":[],"created":0
        })).unwrap();
        let mut r=Request{input:Input::default(),admin:false,actor:"u".into(),projects:vec![],groups:vec![
            Group{id:"team".into(),write:true,execute:true,admins:false,own_read:true,own_execute:false,own_write:false}
        ]};
        assert!(!r.allowed(&v,"list"));
        v.owner_group_id="team".into();
        assert!(r.allowed(&v,"list"));
        assert!(!r.allowed(&v,"refresh"));
        assert!(!r.allowed(&v,"attach"));
        r.groups[0].own_write=true;
        assert!(r.allowed(&v,"attach"));
        v.owner_group_id="other".into();
        assert!(!r.allowed(&v,"list"));
        assert!(!r.allowed(&v,"edit"));
        r.groups[0].id="shared".into();
        assert!(r.allowed(&v,"list"));
        r.groups.clear();
        r.admin=true;
        assert!(r.allowed(&v,"edit"));
    }
    #[test]
    fn strict_storage_checks_final_mounts() {
        let root = "/data/internal_service";
        let db = Registry::default();
        for entry in [
            json!({"type":"bind","source":"/data/app","target":"/app"}),
            json!({"type":"bind","source":"/data/internal_service/other","target":"/app","read_only":true}),
            json!({"type":"volume","source":"db","target":"/app"}),
            json!({"type":"volume","target":"/app"}),
        ] {
            let mut doc = json!({"services":{"web":{"volumes":[entry]}}});
            let err = enforce_storage(&db, "a", &mut doc, false, root).unwrap_err();
            assert!(err.to_string().contains("web → /app"));
            let before = doc.clone();
            enforce_storage(&db, "a", &mut doc, true, root).unwrap();
            assert_eq!(doc, before);
        }
        let mut doc = json!({"services":{"web":{"volumes_from":["other"]}}});
        assert!(enforce_storage(&db, "a", &mut doc, false, root).is_err());
        let mut doc = json!({"services":{"web":{},"cache":{"volumes":[{"type":"tmpfs","target":"/tmp"}]}}});
        enforce_storage(&db, "a", &mut doc, false, root).unwrap();
    }

    #[test]
    fn strict_mapping_requires_matching_registry_and_root_even_on_restore() {
        let mut db = Registry::default();
        let root = "/data/internal_service";
        let mut doc = json!({"services":{"db":{"volumes":[{"type":"volume","source":"pg","target":"/db"}]}},
                             "volumes":{"pg":{"name":"project_pg"}}});
        let mut v: Volume = serde_json::from_value(json!({
            "id":"abc","name":"pg","kind":"bind","source":"/data/internal_service/volumes/pg",
            "device":0,"sharing":"Exclusive","description":"","groups":[],"history":[],"created":0,
            "mounts":[{"stack":"a","service":"db","target":"/db","replace":"project_pg"}]
        })).unwrap();
        assert!(managed_directory(&v, root));
        assert!(!managed_directory(&v, "/data/internal"));
        db.volumes.push(v.clone());
        rewrite(&db, "a", &mut doc, false).unwrap();
        enforce_storage(&db, "a", &mut doc, false, root).unwrap();
        assert!(doc.get("volumes").is_none());
        assert!(enforce_storage(&db, "b", &mut doc, false, root).is_err());
        assert!(enforce_storage(&db, "a", &mut doc, false, "/mnt/new").is_err());
        v.source = "/data/internal_service_old/pg".into();
        db.volumes[0] = v;
        rewrite(&db, "a", &mut doc, true).unwrap();
        assert!(enforce_storage(&db, "a", &mut doc, false, root).is_err());
        enforce_storage(&db, "a", &mut doc, true, root).unwrap();
    }

    #[test]fn managed(){
        let m=Mount{stack:"a".into(),service:"db".into(),target:"/db".into(),app_env:"DB_DIR".into(),..Default::default()};
        let mut db=Registry::default();
        db.volumes.push(Volume{owner_group_id:"team".into(),id:"abc".into(),name:"pg".into(),kind:"bind".into(),source:"/data/pg".into(),device:0,sharing:"Exclusive".into(),description:String::new(),groups:vec![],mounts:vec![m],history:vec![],created:0,size:None});
        let mut doc=json!({"services":{"db":{"image":"db"}}});
        rewrite(&db,"a",&mut doc,false).unwrap();
        assert_eq!(doc["services"]["db"]["environment"]["DB_DIR"],"/db");
        assert_eq!(doc["services"]["db"]["volumes"][0]["bind"]["create_host_path"],false);
        db.volumes[0].kind="volume".into();db.volumes[0].source="new".into();
        assert!(rewrite(&db,"a",&mut doc,false).is_err());
        rewrite(&db,"a",&mut doc,true).unwrap();
        assert_eq!(doc["volumes"]["dm_abc"]["external"],true);
        assert_eq!(doc["services"]["db"]["volumes"].as_array().unwrap().len(),1);
        db.retired.push(db.volumes[0].mounts.remove(0));
        rewrite(&db,"a",&mut doc,true).unwrap();
        assert_eq!(doc["services"]["db"]["volumes"],json!([]));
    }
}
