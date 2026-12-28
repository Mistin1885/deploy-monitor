import { KOMODO_BASE_URL } from '@/main';
import { MoghAuth, Types } from 'komodo_client';
import { useQuery } from '@tanstack/react-query';
export async function access<T = any>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${KOMODO_BASE_URL}/access/${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type':'application/json', authorization:MoghAuth.LOGIN_TOKENS.jwt() || '' }, body:body === undefined ? undefined : JSON.stringify(body), credentials:'include' });
  const value = await response.json(); if (!response.ok) throw new Error(value.error || 'Access request failed'); return normalize(value);
}
export type AccessStatus = { active:boolean; groups:Types.UserGroup[]; page_access?:Record<string,Types.PermissionLevel> };
export function useAccess() { return useQuery({queryKey:['access-status'], queryFn:()=>access<AccessStatus>('status'), enabled:!!MoghAuth.LOGIN_TOKENS.jwt(), refetchInterval:15000}); }
export const roleOptions = [{value:'None',label:'No role'}, {value:'Read',label:'Viewer'}, {value:'Execute',label:'Operator'}, {value:'Write',label:'Maintainer'}];
export const extraOptions = ['Logs','Inspect','Terminal','Attach','Processes','Delete','ManageAccess'];

function normalize(value: any): any {
 if(Array.isArray(value)) return value.map(normalize);
 if(value&&typeof value==='object') return Object.fromEntries(Object.entries(value).map(([key,v])=>[key, ['owned','effective','permission'].includes(key)&&typeof v==='string'?{level:v,specific:[]}:normalize(v)]));
 return value;
}

export type AccessPage = 'Dashboard' | 'Containers' | 'Terminals' | 'Volumes' | 'Images';
export function usePageAccess(page: AccessPage) {
 const {data:status}=useAccess();
 const level = status?.active === false && page !== 'Volumes' && page !== 'Images' ? 'Write' : status?.page_access?.[page] ?? 'None';
 return {ready:!!status,level,canRead:level!=='None',canExecute:level==='Execute'||level==='Write',canWrite:level==='Write'};
}
