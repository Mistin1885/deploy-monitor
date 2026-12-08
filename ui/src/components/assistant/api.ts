import { KOMODO_BASE_URL } from '@/main';
import { MoghAuth } from 'komodo_client';
import { useQuery } from '@tanstack/react-query';
import { useUser } from '@/lib/hooks';

export async function ai<T = any>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${KOMODO_BASE_URL}/ai/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', authorization: MoghAuth.LOGIN_TOKENS.jwt() || '' },
    body: body === undefined ? undefined : JSON.stringify(body), credentials: 'include',
  });
  const value = await response.json().catch(() => ({ error: 'Assistant is unavailable' }));
  if (response.status === 401) throw new Error('Your session expired. Sign in again, then reopen this conversation. Saved drafts and reviews are retained; an already submitted deployment may still be running.');
  if (!response.ok) throw new Error(value.error || 'Assistant request failed');
  return value;
}
export type Usage = { enabled: boolean; limit: number; limit_source: 'user' | 'default'; used: number; reserved: number; remaining: number; remaining_percent: number; threshold: number; period: string; calls: number; cost: number | null; timezone: string };
export type Status = { enabled: boolean; provider: string; model: string; usage: Usage; fallback_prompt: string };
export type SourceFile = { path: string; contents: string };
export type Draft = { id: string; name: string; summary: string; files: SourceFile[]; before: Record<string, string | null>; inspection: { repo: string; branch: string; commit: string }; compose_path: string };
export type Action = { id: string; kind: string; status: string; confirm_text: string; summary: string; expires: number; error?: string; result?: any; payload: any };
export type Message = { recovery?: import('./recovery').Recovery; selection?: string; report?: import('./ports').PortReport; stack?: string; id: string; kind: string; text: string; action?: string; draft?: string; result?: any };
export type Task = { id: string; status: string; kind: string; cancel: boolean; error?: string };
export type Session = { workflow?: { engine: string; phase: string; version: number }; branch_selections?: import('./branch-selection').BranchSelection[]; script_selections?: import('./script-selection').ScriptSelection[]; id: string; title: string; stack: string; messages: Message[]; actions: Action[]; drafts: Draft[]; tasks: Task[] };

export function useAIStatus() {
  const user = useUser().data;
  return useQuery({ queryKey: ['ai-status', user?._id?.$oid], queryFn: () => ai<Status>('status'), enabled: !!user, refetchInterval: 15000 });
}
export const DEFAULT_PROMPT = `Prepare this GitHub repository for Deploy Monitor, using Docker Compose on a Linux LAN server.
Inspect the real code and preserve application behavior. Add/update Dockerfile, compose.yaml and .dockerignore at explicit repository-relative paths. Install language dependencies from manifests and lockfiles. Use a production start command and listen on 0.0.0.0 inside the container. Document the container port and a configurable published port.
Keep build context/COPY paths inside the repository. Avoid privileged mode, host networking, Docker socket mounts and dependencies on the developer's machine. Prefer named volumes; preserve a specifically requested host data path and explain its bind mount/ownership needs. Administrators can review exact /data/<directory> mappings. Never commit secrets or production data. Provide .env.example placeholders, distinguishing public build-time variables from server-only secrets. Preserve safe internal relative symlinks; request review of exact broken/external/cyclic links before changing source. Inspect Compose services before choosing a test/development stack for deployment.
Require all core runtime dependencies and persistent data to be on premises. Replace hosted Supabase/Firebase/Neon/Atlas databases and cloud storage/auth/cache/queues/search/vector/required inference with suitable self-hosted services. Preserve data and behavior; Supabase Auth/RLS/Storage/Realtime need separate migration plans, not just a PostgreSQL URL change. Optional cloud integrations must be disabled by default and unnecessary for core functionality. Do not reset data, credentials or schemas; review migration and backup/restore plans. Verify core operation with runtime Internet access blocked; report incomplete evidence instead of claiming readiness.
Validate Docker Compose configuration, build, startup and HTTP behavior. Report which checks actually ran.
Return the exact Deploy Monitor settings: branch, run directory, Compose path, Dockerfile path, build context, environment variable names, port mappings and volumes. Commit reviewed files or provide their contents so I can add them myself, refresh the source and deploy again.`;
export const count = (n: number) => new Intl.NumberFormat('en').format(n || 0);
export const cost = (n: number | null | undefined) => n == null ? 'Not priced' : `$${n.toFixed(4)}`;
