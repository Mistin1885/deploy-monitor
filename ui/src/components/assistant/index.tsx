import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ActionIcon, Alert, Button, Group, Loader, Modal, Select, Stack, Text, Textarea, Tooltip } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { Bot, ChevronRight, Maximize2, Minimize2, Plus, Send, Settings, Square, Gauge } from 'lucide-react';
import { useRead, useSettingsView, useUser } from '@/lib/hooks';
import NewProviderAccount from '@/pages/settings/providers/new';
import SourceCopyButton from '@/resources/stack/source-copy-button';
import { ai, count, DEFAULT_PROMPT, Session, useAIStatus } from './api';
import AssistantUsage from './usage';
import DraftCard from './files';
import ActionCard from './actions';
import PortSuggestions from './ports';
import AssistantMessage from './message';
import RecoveryCard from './recovery';
import ScriptSelectionCard from './script-selection';
import BranchSelectionCard from './branch-selection';
import classes from './panel.module.scss';

export default function AssistantPanel() {
  const user = useUser().data;
  const userId = user?._id?.$oid || '';
  const status = useAIStatus();
  const [open, setOpen] = useState(false);
  const [wide, setWide] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [stackId, setStackId] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [, setSettingsView] = useSettingsView();
  const qc = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  const end = useRef<HTMLDivElement>(null);
  const current = location.pathname.match(/^\/deployments\/([^/]+)/)?.[1];
  const deployments = useRead('ListStacks', { limit: 100 }, { enabled: open });
  const sessions = useQuery({ queryKey: ['ai-sessions', userId], queryFn: () => ai<{ id: string; title: string; stack: string }[]>('sessions'), enabled: open && !!user, refetchInterval: open ? 5000 : false });
  const session = useQuery({ queryKey: ['ai-session', userId, sessionId], queryFn: () => ai<Session>(`sessions/${sessionId}`), enabled: !!sessionId && open, refetchInterval: open && sessionId ? 1500 : false });
  const running = session.data?.tasks.find(t => ['running', 'queued'].includes(t.status));
  const disabled = !status.data?.enabled || !status.data?.usage.enabled || !status.data?.usage.remaining;
  const refresh = () => { qc.invalidateQueries({ queryKey: ['ai-session'] }); qc.invalidateQueries({ queryKey: ['ai-status'] }); qc.invalidateQueries({ queryKey: ['ListStacks'] }); qc.invalidateQueries({ queryKey: ['GetStack'] }); };
  useEffect(() => { setSessionId(null); setStackId(null); setInput(''); setError(''); }, [userId]);
  useEffect(() => { if (open) end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [session.data?.messages.length, open]);
  useEffect(() => {
    const u = status.data?.usage;
    if (!u || !u.enabled || !status.data?.enabled || !u.limit || !u.threshold) return;
    const key = `ai-usage-warning-${userId}-${u.period}-${u.threshold}`;
    if (u.remaining_percent > u.threshold) { localStorage.removeItem(key); return; }
    if (!localStorage.getItem(key)) {
      localStorage.setItem(key, 'shown');
      notifications.show({ title: 'AI allowance is running low', message: `${count(u.remaining)} tokens remaining (${Math.floor(u.remaining_percent)}%).`, color: 'orange', autoClose: 10000 });
    }
  }, [status.data?.usage.remaining, status.data?.usage.threshold, userId]);
  if (!user) return null;
  const send = async (message = input) => {
    if (!message.trim() || sending || running || disabled) return;
    setSending(true); setError('');
    try {
      const result = await ai<{ session: string }>('chat', { message, session: sessionId, stack: stackId || '' });
      setSessionId(result.session); setInput(''); refresh(); qc.invalidateQueries({ queryKey: ['ai-sessions'] });
    } catch (e) { setError((e as Error).message); } finally { setSending(false); }
  };
  const compactCount = (n: number) => new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
  const selected = session.data?.stack || stackId;
  const selectedName = deployments.data?.find(d => d.id === selected)?.name || selected;
  return <>
    {!open && <Tooltip label="AI Assistant" position="left"><ActionIcon className={classes.launcher} aria-label="Open AI Assistant" size={48} radius="xl" variant="default" onClick={() => setOpen(true)}><Bot size={23} /></ActionIcon></Tooltip>}
    {open && <aside className={`${classes.panel} ${wide ? classes.wide : ''}`} aria-label="AI Assistant">
      <Group p="md" justify="space-between" wrap="nowrap" className={classes.header}>
        <Group gap="xs" wrap="nowrap"><Bot size={20} /><Text fw={600}>AI Assistant</Text></Group>
        <Group gap={4} wrap="nowrap">
          <Tooltip label="Your usage"><ActionIcon variant="subtle" color="gray" aria-label="Your AI usage" onClick={() => setUsageOpen(true)}><Gauge size={18} /></ActionIcon></Tooltip>
          {user.admin && <Tooltip label="Assistant settings"><ActionIcon variant="subtle" color="gray" aria-label="AI settings" onClick={() => { setSettingsView('AI Assistant'); navigate('/settings'); setOpen(false); }}><Settings size={18} /></ActionIcon></Tooltip>}
          <ActionIcon variant="subtle" color="gray" aria-label={wide ? 'Narrow assistant' : 'Widen assistant'} onClick={() => setWide(!wide)}>{wide ? <Minimize2 size={17} /> : <Maximize2 size={17} />}</ActionIcon>
          <ActionIcon variant="subtle" color="gray" aria-label="Collapse assistant" onClick={() => setOpen(false)}><ChevronRight size={19} /></ActionIcon>
        </Group>
      </Group>
      <Stack p="sm" gap="xs" className={classes.context}>
        <Group wrap="nowrap" gap="xs"><Select aria-label="Conversation" placeholder="New conversation" value={sessionId} data={(sessions.data || []).map(s => ({ value: s.id, label: s.title }))} onChange={v => { setSessionId(v); setError(''); }} style={{ flex: 1, minWidth: 0 }} searchable /><ActionIcon variant="default" style={{ flexShrink: 0 }} aria-label="New conversation" onClick={() => { setSessionId(null); setStackId(current || null); setInput(''); setError(''); }}><Plus size={18} /></ActionIcon></Group>
        {sessionId ? <Text size="sm">{selectedName ? `Deployment: ${selectedName}` : 'No deployment selected'}</Text> : <Select label="Deployment context" placeholder="New deployment / no selection" searchable clearable value={stackId} onChange={setStackId} data={(deployments.data || []).map(d => ({ value: d.id, label: d.name }))} />}
        {session.data?.workflow && <Text size="xs" role="status">{({
          checking_context: 'Checking saved context', reasoning: 'Understanding your request', checking_tools: 'Checking source and settings',
          waiting_features: 'Waiting for feature selection', waiting_action: 'Waiting for action review', waiting_draft: 'Waiting for file review',
          waiting_ports: 'Waiting for port selection', waiting_repository: 'Waiting for repository changes — push fixes, then Pull & retry',
          waiting_budget: 'Paused — check your AI allowance', waiting_limit: 'Paused at the step limit — send a message to continue',
          waiting_context: 'Paused — check Context budget per call, then continue here', waiting_branch: 'Waiting for branch confirmation',
          review_updated: 'Review updated — check its result below; send a message to continue', completed: 'Context saved', cancelled: 'Stopped — context saved', interrupted: 'Interrupted — context saved; send a message to continue',
        } as Record<string, string>)[session.data.workflow.phase] || 'Context saved'}</Text>}
        {current && selected !== current && <Button size="xs" variant="default" onClick={() => { setSessionId(null); setStackId(current); setInput(''); }}>New chat for this deployment</Button>}
      </Stack>
      <div className={classes.messages}>
        {!sessionId && <Stack gap="md">
          <Text fw={500}>Prepare, manage and troubleshoot deployments.</Text>
          <Text size="sm">I can inspect GitHub source, prepare deployment files and diagnose errors. Changes run only after you review and confirm them.</Text>
          <Group gap="xs">{['Deploy a GitHub repository', 'Check this deployment', 'Investigate a deployment error'].map(t => <Button key={t} variant="default" size="xs" onClick={() => setInput(t)}>{t}</Button>)}</Group>
          {user.admin && <NewProviderAccount type="GitProvider" defaultDomain="github.com" />}
        </Stack>}
        {session.data?.messages.map(m => <div key={m.id} className={m.kind === 'user' ? classes.userMessage : classes.message}>
          {['recovery', 'handoff'].includes(m.kind) && m.recovery ? <RecoveryCard recovery={m.recovery} busy={!!running || sending || disabled} session={sessionId!} message={m.id} refresh={refresh} /> :
           m.kind === 'branch_selection' ? (() => { const r = session.data.branch_selections?.find(r => r.id === m.selection); return r && <BranchSelectionCard review={r} busy={!!running || sending} refresh={refresh} continueChat={send} />; })() :
           m.kind === 'script_selection' ? (() => { const r = session.data.script_selections?.find(r => r.id === m.selection); return r && <ScriptSelectionCard review={r} busy={!!running || sending} refresh={refresh} continueChat={send} />; })() :
           m.kind === 'ports' && m.report ? <PortSuggestions report={m.report} stack={m.stack || ''} session={sessionId!} refresh={refresh} /> :
           m.kind === 'assistant' ? <AssistantMessage text={m.text} /> :
           m.kind === 'action' ? (() => { const a = session.data.actions.find(a => a.id === m.action); return a && <ActionCard action={a} refresh={refresh} busy={!!running} />; })() :
           m.kind === 'draft' ? (() => { const d = session.data.drafts.find(d => d.id === m.draft); return d && <DraftCard draft={d} refresh={refresh} />; })() :
           m.kind === 'error' ? <Alert color="orange">{m.text}</Alert> :
           m.kind === 'handoff' ? <Stack className="bordered-light" p="sm" bdrs="md"><Text fw={500}>Instructions for your development AI</Text><Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{m.text}</Text><SourceCopyButton content={m.text} label="development AI instructions" /></Stack> :
           <Text size={m.kind === 'progress' ? 'xs' : 'sm'} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{m.kind === 'progress' ? '• ' : ''}{m.text}</Text>}
        </div>)}
        {(sending || running) && <Group gap="xs" mt="sm"><Loader size="xs" /><Text size="sm">{running?.kind === 'operation' ? 'Following the confirmed platform job…' : 'Working…'}</Text></Group>}
        {(error || session.error) && <Alert mt="sm" color="red">{error || session.error?.message}</Alert>}
        {disabled && <Stack mt="md" gap="xs" className="bordered-light" p="sm" bdrs="md"><Text fw={500}>Use your own development AI</Text><Text size="sm">{status.error ? 'The assistant is unavailable.' : !status.data?.enabled ? 'The assistant has not been enabled.' : !status.data?.usage.enabled ? 'Your account does not have AI access.' : 'Your AI allowance has been used.'} You can still prepare files and deploy manually.</Text><SourceCopyButton label="default deployment prompt" content={status.data?.fallback_prompt || DEFAULT_PROMPT} /></Stack>}
        <div ref={end} />
      </div>
      <Stack p="sm" gap="xs" className={classes.composer}>
        <Textarea aria-label="Message AI assistant" placeholder="Ask about a repository or deployment…" value={input} onChange={e => setInput(e.currentTarget.value)} minRows={2} maxRows={6} autosize maxLength={12000} disabled={disabled} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }} />
        <Group justify="space-between" wrap="nowrap">
          <Button variant="subtle" color="gray" size="compact-xs" onClick={() => setUsageOpen(true)}>{status.data ? `${compactCount(status.data.usage.remaining)} / ${compactCount(status.data.usage.limit)} tokens available` : 'Usage unavailable'}</Button>
          {running ? <Button size="xs" variant="default" leftSection={<Square size={14} />} disabled={running.cancel} onClick={async () => { await ai(`tasks/${running.id}/cancel`, {}); refresh(); }}>Stop AI</Button> : <Button size="xs" aria-label="Send message" leftSection={<Send size={14} />} loading={sending} disabled={disabled || !input.trim()} onClick={() => void send()}>Send</Button>}
        </Group>
      </Stack>
    </aside>}
    <Modal opened={usageOpen} onClose={() => setUsageOpen(false)} title="AI usage & notifications" size="lg"><AssistantUsage /></Modal>
  </>;
}
