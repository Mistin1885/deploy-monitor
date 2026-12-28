import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Group, Modal, Alert, Button, SimpleGrid, MultiSelect, Select, Stack, Table, Text, TextInput } from '@mantine/core';
import { Section } from 'mogh_ui';
import { notifications } from '@mantine/notifications';
import { Types } from 'komodo_client';
import { access, useAccess, roleOptions, extraOptions } from './access-api';
import { useUser } from '@/lib/hooks';

function useSave() {
 const qc=useQueryClient(); const [busy,setBusy]=useState(false);
 const save=async(path:string,body:unknown)=>{setBusy(true);try{await access(path,body);await qc.invalidateQueries();notifications.show({message:'Group access updated',color:'green'});return true;}catch(e){notifications.show({message:String(e),color:'red'});return false;}finally{setBusy(false);}};
 return {save,busy};
}
export function MigrationReview() {
 const {data:status}=useAccess();const [open,setOpen]=useState(false); const [confirmation,setConfirmation]=useState('');const {save,busy}=useSave();
 const preview=useQuery({queryKey:['access-migration'],queryFn:()=>access('migration'),enabled:open&&!status?.active});
 if(status?.active)return <Text>Group access is active. Permissions from all member groups are combined. No grant means no access.</Text>;
 return <Section title="Group access migration" withBorder>
  <Stack><Text>Review existing permissions before switching to group-only access. Running services and data are preserved.</Text>
   <Button variant="default" onClick={()=>{setOpen(true);preview.refetch();}}>Review migration</Button>
   {preview.error&&<Alert color="red">{String(preview.error)}</Alert>}
   {open&&preview.data&&<><Stack gap="xs">{preview.data.changes.map((s:string)=><Text key={s}>{s}</Text>)}</Stack>
    <Text fw={600}>Admins: {preview.data.plan.admins.map((a:any)=>`${a.name}${a.was_super_admin?'':' (will also manage Admins membership)'}`).join(', ')}</Text>
    <Text>{preview.data.plan.grants.filter((g:any)=>g.user_target.type==='User').length} individual grants will stop applying. No Legacy groups will be created. Existing explicit group grants remain.</Text>
    <Table.ScrollContainer minWidth={500}><Table><Table.Thead><Table.Tr><Table.Th>Resource</Table.Th><Table.Th>Type</Table.Th><Table.Th>Owner after migration</Table.Th></Table.Tr></Table.Thead><Table.Tbody>{preview.data.plan.resources.map((r:any)=><Table.Tr key={r.id}><Table.Td>{r.name}</Table.Td><Table.Td>{r.type==='Stack'?'Deployment':r.type}</Table.Td><Table.Td>{r.owner_group_id||'Admins'}</Table.Td></Table.Tr>)}</Table.Tbody></Table></Table.ScrollContainer>
    <Table.ScrollContainer minWidth={600}><Table><Table.Thead><Table.Tr><Table.Th>Existing grant</Table.Th><Table.Th>Resource</Table.Th><Table.Th>Role / additional permissions</Table.Th><Table.Th>After migration</Table.Th></Table.Tr></Table.Thead><Table.Tbody>{preview.data.plan.grants.map((g:any,i:number)=><Table.Tr key={i}><Table.Td>{g.user_target.type}: {preview.data.plan.users.find((u:any)=>u.id===g.user_target.id)?.name??preview.data.plan.groups.find((x:any)=>x._id?.$oid===g.user_target.id)?.name??g.user_target.id}</Table.Td><Table.Td>{preview.data.plan.resources.find((r:any)=>r.id===g.resource_target.id)?.name??g.resource_target.id}</Table.Td><Table.Td>{g.level} · {g.specific.join(', ')||'No additional permissions'}</Table.Td><Table.Td>{g.user_target.type==='User'?'Inactive':'Retained'}</Table.Td></Table.Tr>)}</Table.Tbody></Table></Table.ScrollContainer>
    <details><summary>Existing global and Everyone grants</summary><Text component="pre" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{JSON.stringify({groups:preview.data.plan.groups.map((g:any)=>({name:g.name,everyone:g.everyone,all:g.all})),users:preview.data.plan.users.filter((u:any)=>Object.keys(u.all).length),transparent_mode:preview.data.plan.transparent_mode},null,2)}</Text></details>
    <TextInput label="Type ENABLE GROUP ACCESS to confirm" value={confirmation} onChange={e=>setConfirmation(e.currentTarget.value)}/>
    <Button color="orange" loading={busy} disabled={confirmation!=='ENABLE GROUP ACCESS'} onClick={()=>save('migration',{snapshot:preview.data.snapshot,confirmation})}>Enable group access</Button>
   </>}
  </Stack>
 </Section>;
}
export function GroupPolicy({group}:{group:Types.UserGroup}) {
 const {data:status}=useAccess();const [create,setCreate]=useState<string[]>(group.create??[]);const owned = typeof group.owned === 'string' ? {level:group.owned,specific:[]} : group.owned;const [level,setLevel]=useState<string>(owned?.level??'None');const [specific,setSpecific]=useState<string[]>(owned?.specific??[]);const [confirmation,setConfirmation]=useState('');const {save,busy}=useSave();
 const [gitAccounts,setGitAccounts]=useState((group.git_accounts??[]).join(', ')); const [gitWrite,setGitWrite]=useState((group.git_write_accounts??[]).join(', '));
 if(!status?.active)return null;
 if(group.system==='admins')return <Text>Default Admins group · All resources and platform settings · Keep at least one enabled member.</Text>;
 return <Section title="Owned resources and creation" withBorder><Stack>
  <Text>Members receive this role on resources owned by this group. Shared-resource grants are configured separately below.</Text>
  <MultiSelect label="Members may create" data={[{value:'Stack',label:'Deployment'},{value:'Server',label:'Server'},{value:'Procedure',label:'Procedure'},{value:'Alerter',label:'Alerter'}]} value={create} onChange={setCreate}/>
  <SimpleGrid cols={{base:1,sm:2}}><Select label="Role on owned resources" data={roleOptions} value={level} onChange={v=>v&&setLevel(v)}/><MultiSelect label="Additional permissions" data={extraOptions} value={specific} onChange={setSpecific}/></SimpleGrid>
  <TextInput label="GitHub accounts for clone / inspection (comma separated usernames)" value={gitAccounts} onChange={e=>setGitAccounts(e.currentTarget.value)}/>
  <TextInput label="GitHub accounts for reviewed repository writes" value={gitWrite} onChange={e=>setGitWrite(e.currentTarget.value)}/>
  <TextInput label={`Type ${group.name} to confirm`} value={confirmation} onChange={e=>setConfirmation(e.currentTarget.value)}/>
  <Button loading={busy} disabled={confirmation!==group.name} onClick={()=>save('group',{id:group._id?.$oid,create,owned:{level,specific},git_accounts:gitAccounts.split(",").map(s=>s.trim()).filter(Boolean),git_write_accounts:gitWrite.split(",").map(s=>s.trim()).filter(Boolean),confirmation})}>Save group policy</Button>
 </Stack></Section>;
}
export function EffectiveAccess({userId}:{userId:string}) {
 const status=useAccess().data;
 const query=useQuery({queryKey:['effective-access',userId],queryFn:()=>access('effective',{user_id:userId}),enabled:!!status?.active});
 if(!status?.active)return null;
 return <Section title="Effective access" withBorder><Stack><Text>Highest role and combined additional permissions from all groups. A lower role in another group does not remove access.</Text>{query.error&&<Alert color="red">{String(query.error)}</Alert>}
 <SimpleGrid cols={{base:1,sm:3}}>{Object.entries(query.data?.page_access??{}).map(([page,level])=><Text key={page}>{page}: {level==='None'?'No access':roleOptions.find(p=>p.value===level)?.label??'—'}</Text>)}</SimpleGrid>
 <Table.ScrollContainer minWidth={650}><Table><Table.Thead><Table.Tr>{['Resource','Role','Additional permissions','Granted by'].map(s=><Table.Th key={s}>{s}</Table.Th>)}</Table.Tr></Table.Thead><Table.Tbody>{query.data?.resources.map((r:any)=><Table.Tr key={r.target.id}><Table.Td>{r.name}</Table.Td><Table.Td>{roleOptions.find(p=>p.value===r.permission.level)?.label}</Table.Td><Table.Td>{r.permission.specific.join(', ')||'—'}</Table.Td><Table.Td>{r.sources.join(', ')}</Table.Td></Table.Tr>)}</Table.Tbody></Table></Table.ScrollContainer>
 {!query.isPending&&!query.data?.resources.length&&<Text>No resource access granted.</Text>}</Stack></Section>;
}
export function DeploymentOwner({id,name}:{id:string;name:string}) {
 const active=useAccess().data?.active;
 const admin=useUser().data?.admin;
 const {data,error}=useQuery({queryKey:['resource-access','Stack',id],queryFn:()=>access('resource',{target:{type:'Stack',id}}),enabled:!!active});
 const [opened,setOpened]=useState(false);
 const [next,select]=useState<string|null>(null);
 const [confirmation,confirm]=useState('');
 const {save,busy}=useSave();
 if(!active)return null;
 if(error)return <Text px="md" size="sm" c="red">Unable to load Owner Group</Text>;
 if(!data)return null;
 const groups:Types.UserGroup[]=data.groups;
 const owner=groups.find(g=>g._id?.$oid===data.owner_group_id);
 const choices=groups.filter(g=>g._id?.$oid!==data.owner_group_id).map(g=>({value:g._id!.$oid,label:g.name}));
 const ready=choices.some(g=>g.value===next)&&confirmation===name;
 return <Group px="md" gap="xs">
  <Text size="sm">Owner Group</Text><Text size="sm" fw={500}>{owner?.name??'Restricted group'}</Text>
  {admin&&data.can_manage&&<>
    <Button variant="subtle" size="compact-xs" aria-label="Change Owner Group" onClick={()=>{select(null);confirm('');setOpened(true)}}>Change</Button>
    <Modal opened={opened} onClose={()=>!busy&&setOpened(false)} title="Change Owner Group" centered>
      <Stack>
        <Text>{name} · {owner?.name??'Restricted group'}</Text>
        <Select label="New Owner Group" placeholder="Select a group" searchable required data={choices} value={next} onChange={v=>{select(v);confirm('')}} nothingFoundMessage="No other groups available"/>
        <Text size="sm">Members of the previous group may lose access. Explicit shares and volume ownership stay unchanged. This does not restart the deployment.</Text>
        <TextInput label={`Type ${name} to confirm`} value={confirmation} onChange={e=>confirm(e.currentTarget.value)}/>
        <Group justify="flex-end">
          <Button variant="default" disabled={busy} onClick={()=>setOpened(false)}>Cancel</Button>
          <Button loading={busy} disabled={!ready} onClick={async()=>{
            if(ready&&await save('grant',{target:{type:'Stack',id},group_id:next,owner:true,permission:{level:'None',specific:[]},confirmation}))setOpened(false);
          }}>Change Owner Group</Button>
        </Group>
      </Stack>
    </Modal>
  </>}
 </Group>;
}

export function ResourceGroupAccess({type,id,name}:{type:Types.ResourceTarget['type'];id:string;name:string}) {
 const status=useAccess().data;const user=useUser().data;
 const query=useQuery({queryKey:['resource-access',type,id],queryFn:()=>access('resource',{target:{type,id}}),enabled:!!status?.active});
 const [groupId,setGroupId]=useState<string|null>(null);const [level,setLevel]=useState<string>('Read');const [specific,setSpecific]=useState<string[]>([]);const [confirmation,setConfirmation]=useState('');const [mode,setMode]=useState<string>('grant');const {save,busy}=useSave();
 if(!status?.active)return null;
 const data=query.data;const groups:Types.UserGroup[]=data?.groups??[];
 const owner=groups.find(g=>g._id?.$oid===data?.owner_group_id);
 return <Section title="Group access" withBorder><Stack>{query.error&&<Alert color="red">{String(query.error)}</Alert>}
 <Text>Owner Group: {owner?.name??'Restricted group'} · Your role: {roleOptions.find(p=>p.value===data?.effective.level)?.label??'—'}</Text>
 <Table.ScrollContainer minWidth={450}><Table><Table.Thead><Table.Tr><Table.Th>Shared group</Table.Th><Table.Th>Role</Table.Th><Table.Th>Additional permissions</Table.Th></Table.Tr></Table.Thead><Table.Tbody>{data?.grants.filter((g:any)=>g.level!=='None'||g.specific.length).map((g:any)=><Table.Tr key={g.user_target.id}><Table.Td>{groups.find(x=>x._id?.$oid===g.user_target.id)?.name??'Restricted group'}</Table.Td><Table.Td>{roleOptions.find(p=>p.value===g.level)?.label}</Table.Td><Table.Td>{g.specific.join(', ')||'—'}</Table.Td></Table.Tr>)}</Table.Tbody></Table></Table.ScrollContainer>
 {data?.can_manage&&<>
  {type!=="Stack"&&user?.admin&&<Select label="Change" data={[{value:'grant',label:'Grant or update shared access'},{value:'owner',label:'Transfer ownership'}]} value={mode} onChange={v=>v&&setMode(v)}/>}
  <Select label="Group" searchable data={groups.filter(g=>mode==='owner'||g.system!=='admins').map(g=>({value:g._id!.$oid,label:g.name}))} value={groupId} onChange={value=>{setGroupId(value);const grant=data.grants.find((g:any)=>g.user_target.id===value);setLevel(grant?.level??'Read');setSpecific(grant?.specific??[]);}}/>
  {mode==='grant'&&<SimpleGrid cols={{base:1,sm:2}}><Select label="Role" data={roleOptions} value={level} onChange={v=>v&&setLevel(v)}/><MultiSelect label="Additional permissions" data={extraOptions} value={specific} onChange={setSpecific}/></SimpleGrid>}
  <Text size="sm">No role with no additional permissions removes this grant. Other group grants continue to apply.</Text>
  <TextInput label={`Type ${name} to confirm`} value={confirmation} onChange={e=>setConfirmation(e.currentTarget.value)}/>
  <Button loading={busy} disabled={!groupId||confirmation!==name} onClick={async()=>{if(await save('grant',{target:{type,id},group_id:groupId,permission:{level,specific},owner:mode==='owner',confirmation}))setConfirmation('');}}>Confirm access change</Button>
 </>}
 </Stack></Section>;
}

export function PageAccessPolicy({group}:{group:Types.UserGroup}) {
 const status=useAccess().data;
 const [pages,setPages]=useState<Record<string,string>>(group.pages??{});
 const [confirmation,setConfirmation]=useState('');const {save,busy}=useSave();
 if(!status?.active)return null;
 const protectedGroup=group.system==='admins';
 return <Section title="Page access" withBorder><Stack>
  <Text>These levels limit feature access. Members must also have permission on each target resource. No access hides the navigation entry and blocks direct access. Permissions from multiple groups are combined.</Text>
  {(['Dashboard','Containers','Terminals','Volumes','Images'] as const).map(page=><SimpleGrid key={page} cols={{base:1,sm:2}}>
   <Select label={page} disabled={protectedGroup} data={roleOptions.filter(o=>page!=='Dashboard'||['None','Read'].includes(o.value)).map(o=>o.value==='None'?{...o,label:'No access'}:o)} value={pages[page]??'None'} onChange={level=>level&&setPages({...pages,[page]:level})}/>
   <Text size="sm" pt={{base:0,sm:27}}>{page==='Dashboard'?'Viewer: view summaries and charts for authorized resources.':page==='Images'?'Viewer: list server images. Operator: add tags. Maintainer: also pull new tags, delete unused images and prune dangling images. Server write access is required for changes.':page==='Volumes'?'Owned volumes also require the corresponding role on owned resources. Maintainers can attach with deployment write access.':page==='Containers'?'Viewer: view containers. Operator: start, stop, restart or pause. Maintainer: also destroy and prune.':'Viewer: list sessions only. Operator: create and connect. Maintainer: also recreate and delete sessions.'}</Text>
  </SimpleGrid>)}
  {!protectedGroup&&<><TextInput label={`Type ${group.name} to save page access`} value={confirmation} onChange={e=>setConfirmation(e.currentTarget.value)}/><Button loading={busy} disabled={confirmation!==group.name} onClick={async()=>{if(await save('pages',{id:group._id?.$oid,pages,confirmation}))setConfirmation('');}}>Save page access</Button></>}
 </Stack></Section>;
}
