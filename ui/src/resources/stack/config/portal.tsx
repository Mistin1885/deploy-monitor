import { ActionIcon, Anchor, Badge, Button, Checkbox, Code, Group, MultiSelect, Select, SimpleGrid, Stack, Switch, Text, TextInput } from '@mantine/core';
import { Plus, Trash2 } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { Types, MoghAuth } from 'komodo_client';
import { KOMODO_BASE_URL } from '@/main';
import { useUser } from '@/lib/hooks';
import { parseDocument } from 'yaml';
import { scanPorts } from '../port-mapping';

export async function portalRequest<T = any>(path: string): Promise<T> {
  const response = await fetch(`${KOMODO_BASE_URL}/api/portal/${path}`, { headers: { authorization: MoghAuth.LOGIN_TOKENS.jwt() || '' }, credentials:'include' });
  if (!response.ok) throw new Error('Portal settings could not be read');
  return response.json();
}
export function usePortalSettings() {
  return useQuery({ queryKey:['portal-settings'], queryFn:()=>portalRequest<{base_domain:string|null;notification_url:string}>('settings'), staleTime:60000 });
}
export function PortalLiveLinks({id}: {id:string}) {
  const {data} = useQuery({queryKey:['portal-preview',id],queryFn:()=>portalRequest(`preview/${encodeURIComponent(id)}`),refetchInterval:30000});
  if (!data) return null;
  return <Stack gap="xs">
    <Group gap="xs"><Text fw={500} size="sm">Network policy</Text><Badge variant="light">Gateway only · enforced</Badge></Group>
    <Text size="sm" c={data.network_status === 'direct_exposure_detected' ? 'orange' : undefined}>Observed containers: {data.network_status?.replaceAll('_',' ')}. Saved settings do not prove current bindings.</Text>
    {data.portal_enabled && <Text fw={500} size="sm">Portal links</Text>}
    {(data.portal_enabled ? data.endpoints ?? [] : []).map((ep:any)=><Group key={ep.endpoint_id} gap="xs" wrap="wrap">
      {ep.public_url ? <Anchor href={ep.public_url} target="_blank" rel="noopener noreferrer" size="sm">{ep.public_url}</Anchor> : <Text size="sm">{ep.name || ep.service}: sub-domain or base domain not configured</Text>}
      <Badge variant="light" color="gray">{ep.access_mode}</Badge><Text size="xs">{ep.route_status.replaceAll('_',' ')}</Text>
    </Group>)}
    {data.portal_enabled && !data.endpoints?.length && <Text size="sm">No website endpoint configured.</Text>}
    <Text size="xs" c="dimmed">Requested routes only. Cloudflare and gateway availability are not verified here.</Text>
  </Stack>;
}
export default function PortalSettings({config,contents,disabled,set}: {config:Types.StackConfig;contents?:string;disabled:boolean;set:(patch:Partial<Types.StackConfig>)=>void}) {
  const admin=useUser().data?.admin ?? false;
  const {data:settings}=usePortalSettings();
  const endpoints=config.portal_endpoints ?? [];
  const ports=scanPorts(contents || '',config.environment).ports.filter(p=>p.protocol==='tcp');
  let services:string[]=[];let hostServices:string[]=[];
  try {
    const doc=parseDocument(contents || '').toJS({maxAliasCount:100});
    services=Object.keys(doc?.services ?? {});
    hostServices=services.filter(name=>doc.services[name]?.network_mode && doc.services[name]?.network_mode !== "none");
  } catch { /* The existing Compose scan displays errors. */ }
  const known=[...new Set([...services,...(config.hub_notify_services ?? [])])];
  const update=(index:number,patch:Partial<Types.PortalEndpoint>)=>set({portal_endpoints:endpoints.map((ep,i)=>i===index?{...ep,...patch}:ep)});
  return <Stack gap="md" className="bordered-light" p="md" bdrs="md">
    <Text fw={600}>Service Hub &amp; network access</Text>
    <Group gap="xs"><Badge variant="light">Gateway only · enforced</Badge><Text size="sm">Host ports 9000–9100 are reserved</Text></Group>
    <Text size="sm">On the next Deploy, all published ports bind to 127.0.0.1. Applications stay on bridge networks; the separate Nginx gateway uses host networking. Public portal routes also keep loopback bindings.</Text>
    <Text size="sm">Policy applies to every Deploy and History restore. Existing containers must be reviewed and redeployed; Start and Restart cannot repair old bindings.</Text>
    {!!hostServices.length && <Text size="sm" c="orange">Network mode needs review: {hostServices.join(', ')}. Host/shared networking is prohibited. Networkless services cannot send notifications.</Text>}
    <MultiSelect label="Services allowed to send Hub notifications" description="Adds a private Docker network and SERVICE_HUB_NOTIFY_URL on the next Deploy. Hub may be offline or not installed. Configure a separate service token in Environment when Hub is available." data={known} value={config.hub_notify_services ?? []} onChange={hub_notify_services=>set({hub_notify_services})} disabled={disabled} searchable clearable />
    <Code style={{whiteSpace:"normal",overflowWrap:"anywhere"}}>{settings?.notification_url || 'http://service-hub-notify:8080/api/v1/notifications'}</Code>
    <Switch label="Show this deployment in Service Hub" checked={config.portal_enabled ?? false} disabled={disabled} onChange={e=>set({portal_enabled:e.currentTarget.checked})}/>
    <TextInput label="Gateway upload limit" description="Maximum request body across this deployment’s websites. Clearing the field uses 1g. Use k, m or g (1k–100g). Save applies after gateway sync without redeploy. Cloudflare and application limits still apply." placeholder="1g" value={config.portal_max_body_size ?? '1g'} disabled={disabled} onChange={e=>set({portal_max_body_size:e.currentTarget.value})}/>
    <Text size="sm">Base domain: {settings?.base_domain || 'Not configured — set PORTAL_BASE_DOMAIN in .env'}. Portal settings never control deployment readiness.</Text>
    {endpoints.map((ep,index)=>{
      const key=`${ep.service}:${ep.target_port}`;
      const choices=ports.map(p=>({value:`${p.service}:${p.target}`,label:`${p.service} · ${p.target}/tcp`}));
      const data=Array.from(new Map(choices.map(p=>[p.value,p])).values());
      if(ep.service && !data.some(p=>p.value===key)) data.push({value:key,label:`${key} (not in current preview)`});
      const url=settings?.base_domain && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(ep.subdomain) ? `https://${ep.subdomain}.${settings.base_domain}` : null;
      return <Stack key={ep.endpoint_id || index} gap="sm" className="bordered-light" p="sm" bdrs="sm">
        <Group justify="space-between"><Text size="sm" fw={500}>{ep.name || `Website ${index+1}`}</Text><ActionIcon aria-label={`Remove portal endpoint ${index+1}`} color="red" variant="subtle" disabled={disabled} onClick={()=>set({portal_endpoints:endpoints.filter((_,i)=>i!==index)})}><Trash2 size={16}/></ActionIcon></Group>
        <SimpleGrid cols={{base:1,md:2}}>
          <TextInput label="Link name" value={ep.name} disabled={disabled} onChange={e=>update(index,{name:e.currentTarget.value})}/>
          <Select label="Website service and container port" data={data} value={ep.service?key:null} disabled={disabled} onChange={value=>{const p=ports.find(p=>`${p.service}:${p.target}`===value);if(p)update(index,{service:p.service,target_port:p.target});}}/>
          <TextInput label="Sub-domain" placeholder="report" value={ep.subdomain || ''} disabled={disabled} onChange={e=>update(index,{subdomain:e.currentTarget.value.toLowerCase()})}/>
          <Select label="Upstream protocol" data={['http','https']} value={ep.scheme} disabled={disabled} onChange={value=>update(index,{scheme:value || 'http'})}/>
          <Select label="Requested access mode" data={[{value:'private',label:'Private — GitHub organization'},{value:'public',label:'Public — no organization check'}]} value={ep.access_mode} disabled={disabled || !admin} onChange={value=>update(index,{access_mode:value==='public'?'public':'private'})}/>
          <Checkbox label="Primary website" checked={ep.primary} disabled={disabled} onChange={e=>{const checked=e.currentTarget.checked;set({portal_endpoints:endpoints.map((v,i)=>({...v,primary:i===index?checked:false}))});}}/>
        </SimpleGrid>
        <Text size="sm">Public URL: {url || 'Complete sub-domain and base domain settings'}</Text>
      </Stack>;
    })}
    <Button variant="light" w="fit-content" leftSection={<Plus size={16}/>} disabled={disabled || endpoints.length>=32} onClick={()=>set({portal_endpoints:[...endpoints,{endpoint_id:'',name:'',service:ports[0]?.service || '',target_port:ports[0]?.target || 80,scheme:'http',subdomain:'',access_mode:'private',primary:!endpoints.length}]})}>Add portal link</Button>
    <Text size="xs" c="dimmed">Save route metadata for Hub synchronization. Network changes require Deploy. Public mode requires a matching Cloudflare Access exception; saving here does not create one.</Text>
  </Stack>;
}
