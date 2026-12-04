import { useState } from 'react';
import { Accordion, Alert, Badge, Button, Checkbox, Code, Divider, FileInput, Group, NumberInput, Paper, Select, SimpleGrid, Stack, Text, Textarea, TextInput } from '@mantine/core';
import { Server, ScanSearch, Download } from 'lucide-react';
import { ai } from '@/components/assistant/api';
import classes from './workflow.module.scss';

export const SCRIPT_ROOT = '.deploy-monitor/script/';
export const SCRIPT_SETUP = SCRIPT_ROOT + 'setup.json';
export const SCRIPT_GENERATOR_VERSION = 3;
type Input = { name: string; label: string; kind: 'text' | 'number' | 'integer' | 'choice' | 'boolean' | 'file'; required: boolean; default?: string | number | boolean | null; argument?: number; choices?: string[] };
type Output = { label: string; path?: string; argument?: number; key?: string };
export type ToolConfig = { id: string; enabled: boolean; title: string; description: string; language: 'python' | 'bash'; mode: 'command' | 'function'; entry: string; function: string; args: string[]; inputs: Input[]; outputs: Output[]; timeout: number };
export type ScriptConfig = { generator_version?: number; title: string; description: string; tools: ToolConfig[]; default_tool: string; requirements: string; no_dependencies: boolean; system_packages: string[]; port: number; concurrency: number; retention_hours: number };
export type ScriptPrepared = { config: ScriptConfig; files: { path: string; contents: string }[]; compose_path: string; fingerprint: string; commit: string; repo: string; branch: string; warnings: string[] };
type Inspection = { inspection: string; scripts: string[]; requirements: string[]; commit: string; setup?: ScriptConfig; truncated: boolean; author_help: string; blockers?: string[] };
type Evidence = { functions: { name: string; description: string; supported: boolean; inputs: Input[] }[]; arguments: { flags: string[]; choices?: string[] }[]; blockers: string[]; warnings: string[]; entry_evidence: string[] };
const emptyTool = (): ToolConfig => ({ id: 'tool-' + crypto.randomUUID().slice(0, 8), enabled: true, title: '', description: '', language: 'python', mode: 'command', entry: '', function: '', args: [], inputs: [], outputs: [], timeout: 300 });
export const emptyScript = (title = ''): ScriptConfig => ({ title, description: '', tools: [], default_tool: '', requirements: '', no_dependencies: false, system_packages: [], port: 7860, concurrency: 1, retention_hours: 24 });
function normalizeScript(value: ScriptConfig | (Omit<ScriptConfig, 'tools' | 'default_tool'> & ToolConfig)): ScriptConfig {
  if ('tools' in value) return value;
  const { title, description, requirements, no_dependencies, system_packages, port, concurrency, retention_hours, generator_version } = value;
  const { language, mode, entry, function: fn, args, inputs, outputs, timeout } = value;
  return { title, description, requirements, no_dependencies: !!no_dependencies, system_packages, port, concurrency, retention_hours, generator_version,
    tools: [{ id: 'main', enabled: true, title, description, language, mode, entry, function: fn, args, inputs, outputs, timeout }], default_tool: 'main' };
}
export function readScript(files?: { path: string; contents: string }[]): ScriptConfig | undefined {
  try { const f = files?.find(f => f.path === SCRIPT_SETUP); return f ? normalizeScript(JSON.parse(f.contents)) : undefined; } catch { return undefined; }
}
export function ScriptSummary({ config }: { config: ScriptConfig }) {
  return <Stack gap="xs"><Text fw={500}>{config.title} · port {config.port}</Text>{config.tools.map(t => <Text key={t.id} size="sm" className={classes.wrap}>{t.title}{!t.enabled ? ' (disabled)' : t.id === config.default_tool ? ' (default)' : ''} · {t.entry}{t.function ? ` → ${t.function}` : ''} · {t.inputs.length} inputs · {t.outputs.length} downloads</Text>)}</Stack>;
}
export function scriptPatch(result: ScriptPrepared, current?: { managed_files?: { path: string; contents: string }[]; config_files?: { path: string }[] }) {
  const files = [...(current?.managed_files ?? []).filter(f => !f.path.startsWith(SCRIPT_ROOT)), ...result.files];
  if (files.length > 12) throw new Error('This deployment already has too many managed files. Use a separate Script Web App deployment.');
  return { commit: result.commit, run_directory: '.', file_paths: [result.compose_path], managed_files: files,
    config_files: [...(current?.config_files ?? []).filter(f => !f.path.startsWith(SCRIPT_ROOT)), ...result.files.filter(f => f.path !== result.compose_path).map(f => ({ path: f.path }))], run_build: true };
}

function ToolEditor({ inspection, initial, onSaved, onCancel }: { inspection: Inspection; initial: ToolConfig; onSaved: (tool: ToolConfig) => void; onCancel: () => void }) {
  const [config, setConfig] = useState<ToolConfig>(initial);
  const [evidence, setEvidence] = useState<Evidence>();
  const [command, setCommand] = useState(initial?.entry && initial.mode === 'command' ? [initial.language === 'bash' ? 'bash' : 'python', initial.entry, ...initial.args.map(a => JSON.stringify(a))].join(' ') : '');
  const [route, setRoute] = useState(initial?.mode === 'function' ? 'function' : 'command');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const change = (patch: Partial<ToolConfig>) => setConfig(c => ({ ...c, ...patch }));
  const request = async (label: string, fn: () => Promise<void>) => {
    setBusy(label); setError(''); try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : 'Could not complete this step. Try again.'); } finally { setBusy(''); }
  };
  const analyze = async (entry: string, id = inspection?.inspection) => {
    const data = await ai<Evidence>('scripts/analyze', { inspection: id, entry }); setEvidence(data); return data;
  };
  const parse = () => request('command', async () => {
    const parsed = await ai<Pick<ToolConfig, 'language' | 'mode' | 'entry' | 'function' | 'args'>>('scripts/command', { command });
    if (!inspection?.scripts.includes(parsed.entry)) throw new Error('This script was not found in the scanned repository. Use its path relative to the repository root.');
    const data = await analyze(parsed.entry);
    if (data.blockers.length) throw new Error(data.blockers.join(' '));
    change({ ...parsed, inputs: [], outputs: [] });
  });
  const selectEntry = (entry: string | null) => entry && request('analyze', async () => {
    await analyze(entry); change({ entry, language: entry.endsWith('.sh') ? 'bash' : 'python', mode: route === 'function' ? 'function' : 'command', function: '', args: [], inputs: [], outputs: [] });
  });
  const selectFunction = (name: string | null) => {
    const fn = evidence?.functions.find(f => f.name === name); if (!fn) return;
    change({ mode: 'function', function: fn.name, args: [], inputs: fn.inputs, outputs: [] });
  };
  const mapArgument = (index: number, kind: string) => {
    const inputs = config.inputs.filter(f => f.argument !== index); const outputs = config.outputs.filter(o => o.argument !== index);
    const flag = config.args[index - 1];
    const label = flag?.startsWith('-') ? flag.replace(/^-+/, '').replace(/[-_]/g, ' ') : `Value ${index + 1}`;
    if (kind === 'download') outputs.push({ label: 'Download result', path: config.args[index].split('/').pop() || 'report.txt', argument: index });
    else if (kind !== 'fixed') inputs.push({ name: `value_${index}`, label: label.charAt(0).toUpperCase() + label.slice(1), kind: kind as Input['kind'], required: true, argument: index,
      default: kind === 'file' || kind === 'choice' ? null : kind === 'number' ? Number(config.args[index]) || 0 : config.args[index],
      choices: evidence?.arguments.find(a => a.flags.includes(flag))?.choices?.map(String) ?? [] });
    change({ inputs, outputs });
  };
  const editInput = (index: number, patch: Partial<Input>) => change({ inputs: config.inputs.map((f, i) => i === index ? { ...f, ...patch } : f) });
  return <Stack gap="lg" className={classes.root}>
    <Text fw={600}>{initial.entry ? 'Edit tool' : 'Add a tool'}</Text>
    <TextInput label="Tool name" description="A clear task name people can choose on the website, such as CSV report." value={config.title} onChange={e => change({ title: e.currentTarget.value })} required />
    <Textarea label="Tool instructions" description="Explain what this tool does and what users should provide." value={config.description} onChange={e => change({ description: e.currentTarget.value })} autosize minRows={2} />
    {error && <Alert color="red" title="This step needs attention">{error}<Group mt="sm"><Button variant="default" size="xs" onClick={() => navigator.clipboard.writeText(error + '\n\n' + (inspection?.author_help ?? 'Please provide a working command, sample input, expected output and package list.'))}>Copy for author</Button></Group></Alert>}
      <Select label="How do you run this tool?" value={route} allowDeselect={false} onChange={v => { setRoute(v!); setEvidence(undefined); change({ entry: '', function: '', inputs: [], outputs: [], args: [], mode: v === 'function' ? 'function' : 'command' }); }} data={[
        { value: 'command', label: 'Paste a working command' }, { value: 'script', label: 'Run a script without arguments' }, { value: 'function', label: 'Call a Python function (advanced)' }, { value: 'help', label: 'I’m not sure' },
      ]} />
      {route === 'command' && <Stack gap="sm"><TextInput label="Working command" description="Paste one command you already use. Use paths relative to the repository, without pipes or &&." placeholder="python tools/report.py --input sample.csv --output report.txt" value={command} onChange={e => { setCommand(e.currentTarget.value); change({ entry: '', inputs: [], outputs: [] }); }} />
        <Group><Button variant="default" disabled={!command || !!busy} loading={busy === 'command'} onClick={parse}>Read command</Button><Text size="sm">Also supports: bash tools/check.sh target-name</Text></Group></Stack>}
      {route !== 'command' && <Stack gap="sm">
        {route === 'help' && <Text size="sm">Ask the author for a working command or a function that completes the whole task. A callable helper is not necessarily a usable entry.</Text>}
        <Select label="Which file starts your tool?" description="Select the entry file, not every file in the project." searchable data={inspection.scripts.filter(p => route !== 'function' || p.endsWith('.py'))} value={config.entry || null} onChange={selectEntry} disabled={!!busy} placeholder="Choose a .py or .sh file" />
        {route === 'function' && !!evidence?.functions.length && <Select label="Which function should run?" description="Choose a function that completes the whole task. Internal helpers may also appear here; a supported signature does not prove this is the main entry." data={evidence.functions.map(f => ({ value: f.name, label: `${f.name} (${f.inputs.map(i => i.name).join(', ')})`, disabled: !f.supported }))} value={config.function || null} onChange={selectFunction} />}
        {route === 'function' && config.function && <Text size="sm">{evidence?.functions.find(f => f.name === config.function)?.description || 'No function description provided. Confirm its purpose with the author.'}</Text>}
        {!!evidence?.entry_evidence.length && <Text size="sm">{evidence.entry_evidence.join(' ')}</Text>}
        {config.entry && config.mode === 'command' && <Text size="sm">This will run the selected script without arguments. If it needs arguments, choose “Paste a working command”. A test after Deploy is still required.</Text>}
        <details className={classes.details}><summary>What should I ask the author?</summary><Text size="sm" mt="xs">{inspection.author_help}</Text><Button mt="sm" size="xs" variant="default" onClick={() => navigator.clipboard.writeText(inspection.author_help)}>Copy request for author</Button></details>
      </Stack>}
      {!!evidence?.blockers.length && <Alert color="orange" title="The script needs a change">{evidence.blockers.join(' ')}<Button display="block" mt="sm" variant="default" size="xs" onClick={() => navigator.clipboard.writeText(evidence.blockers.join('\n') + '\n' + inspection.author_help)}>Copy for author</Button></Alert>}
      {!!config.entry && !evidence?.blockers.length && <>
        <Group><Badge variant="light">{config.language === 'bash' ? 'Bash' : 'Python'}</Badge><Text size="sm" ff="monospace" className={classes.wrap}>{config.entry}{config.function ? ` · ${config.function}` : ''}</Text></Group>
        {!!config.args.length && <Stack gap="sm"><Text fw={500}>What should users provide?</Text><Text size="sm">Keep command flags fixed. For each value, choose whether users enter it, upload a file, or download the result.</Text>
          {config.args.map((arg, i) => <Paper key={i} withBorder p="sm" radius="sm"><SimpleGrid cols={{ base: 1, sm: 2 }}><Stack gap={2}><Text size="xs">Argument {i + 1}</Text><Code className={classes.wrap}>{arg || '(empty)'}</Code></Stack>
            <Select aria-label={`Use of argument ${i + 1}`} allowDeselect={false} value={config.outputs.some(o => o.argument === i) ? 'download' : config.inputs.find(f => f.argument === i)?.kind ?? 'fixed'} onChange={v => mapArgument(i, v!)} data={[
              { value: 'fixed', label: 'Keep this value' }, { value: 'text', label: 'Ask users for text' }, { value: 'number', label: 'Ask users for a number' }, { value: 'choice', label: 'Let users choose' }, { value: 'file', label: 'Upload a file' }, { value: 'download', label: 'Download the result' },
            ]} /></SimpleGrid></Paper>)}
        </Stack>}
        <SimpleGrid cols={{ base: 1, md: 2 }} spacing="lg">
          <Stack gap="md"><Text fw={500}>Website fields</Text>
            {!config.inputs.length && <Text size="sm">Your page will show a Run button and execution messages. Add input fields only when your tool needs them.</Text>}
            {config.inputs.map((field, i) => <Paper key={field.name} withBorder p="md" radius="sm"><Stack gap="sm">
              <TextInput label="Field label" value={field.label} onChange={e => editInput(i, { label: e.currentTarget.value })} />
              {config.mode === 'function' && <Select label="What does this input contain?" allowDeselect={false} value={field.kind} onChange={v => editInput(i, { kind: v as Input['kind'], default: null })} data={['text', 'number', 'integer', 'boolean', 'file', 'choice'].map(v => ({ value: v, label: ({ text: 'Text', number: 'Number', integer: 'Whole number', boolean: 'Yes / No', file: 'Uploaded file', choice: 'Choice' } as Record<string, string>)[v] }))} />}
              {field.kind === 'file' ? <Text size="sm">Files are uploaded to the server. Do not enter a path on your own computer.</Text> : field.kind === 'boolean' ? <Checkbox label="Checked by default" checked={field.default === true} onChange={e => editInput(i, { default: e.currentTarget.checked })} /> : field.kind === 'number' || field.kind === 'integer' ? <NumberInput label="Default value" value={typeof field.default === 'number' ? field.default : ''} onChange={v => editInput(i, { default: v === '' ? null : Number(v) })} /> : <TextInput label="Default value (optional)" value={typeof field.default === 'string' ? field.default : ''} onChange={e => editInput(i, { default: e.currentTarget.value || null })} />}
              {field.kind === 'choice' && <TextInput label="Allowed choices" description="Use the values supported by the script, separated by commas." value={(field.choices ?? []).join(', ')} onChange={e => editInput(i, { choices: e.currentTarget.value.split(',').map(v => v.trim()) })} />}
              <Checkbox label="Required" checked={field.required} onChange={e => editInput(i, { required: e.currentTarget.checked })} />
            </Stack></Paper>)}
            <Text fw={500}>Results</Text><Text size="sm">Execution messages and simple function return values appear automatically. Add downloads for generated files.</Text>
            {config.outputs.map((o, i) => <Paper key={i} withBorder p="md"><Stack gap="sm"><TextInput label="Download label" value={o.label} onChange={e => change({ outputs: config.outputs.map((v, j) => j === i ? { ...v, label: e.currentTarget.value } : v) })} />
              {config.mode === 'command' ? <TextInput label="Result filename" description="Relative to this job’s output folder, for example report.txt." value={o.path ?? ''} onChange={e => change({ outputs: config.outputs.map((v, j) => j === i ? { ...v, path: e.currentTarget.value } : v) })} /> : <TextInput label="Returned result key (optional)" description="For {'report': 'report.csv'}, enter report. Leave blank if the function returns the file path directly." value={o.key ?? ''} onChange={e => change({ outputs: config.outputs.map((v, j) => j === i ? { ...v, key: e.currentTarget.value } : v) })} />}
              <Button variant="subtle" size="xs" onClick={() => change({ outputs: config.outputs.filter((_, j) => j !== i) })}>Remove download</Button></Stack></Paper>)}
            <Button variant="default" size="sm" disabled={config.outputs.length >= 8} onClick={() => change({ outputs: [...config.outputs, config.mode === 'command' ? { label: 'Download report', path: 'report.txt' } : { label: 'Download report', key: '' }] })}>Add a download</Button>
          </Stack>
          <Paper withBorder p="lg" radius="sm" className={classes.scriptPreview}><Stack gap="md"><Group gap="xs"><Server size={22} /><Text>Deploy Monitor</Text></Group><Divider />
            <Text size="xl" fw={600} className={classes.wrap}>{config.title || 'Tool preview'}</Text><Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{config.description}</Text>
            <Badge variant="light">Preview — script has not run</Badge>
            {config.inputs.map(f => f.kind === 'file' ? <FileInput key={f.name} label={f.label} placeholder="Upload a file" disabled /> : f.kind === 'choice' ? <Select key={f.name} label={f.label} data={f.choices ?? []} placeholder="Choose a value" disabled /> : f.kind === 'boolean' ? <Checkbox key={f.name} label={f.label} checked={f.default === true} readOnly /> : <TextInput key={f.name} label={f.label} placeholder={f.default == null ? 'User input' : String(f.default)} readOnly />)}
            <Button disabled>Run</Button><Textarea label="Execution result" placeholder="Results appear after the tool runs." minRows={4} readOnly />{config.outputs.map((o, i) => <Button key={i} variant="default" leftSection={<Download size={16} />} disabled>{o.label}</Button>)}
          </Stack></Paper>
        </SimpleGrid>
        <NumberInput label="Time limit for this tool (seconds)" min={1} max={3600} value={config.timeout} onChange={v => change({ timeout: Number(v) })} />
        {!!evidence?.warnings.length && <details className={classes.details}><summary>Source notes</summary>{evidence.warnings.map(v => <Text key={v} size="sm" mt="xs">{v}</Text>)}</details>}
      </>}
      <Text size="sm">Adding a tool saves its settings in this draft. It does not execute the script. Only enabled tools appear on the website after Deploy.</Text>
      <Group justify="flex-end"><Button variant="default" onClick={onCancel}>Cancel tool edit</Button><Button disabled={route === 'help' || !!busy || !config.title.trim() || !config.entry || (config.mode === 'function' && !config.function) || !!evidence?.blockers.length} onClick={() => onSaved(config)}>Save tool</Button></Group>
  </Stack>;
}

export default function ScriptSetup({ source, title, initial, onPrepared }: {
  source: { stack?: string; repo?: string; branch?: string; account?: string };
  title: string; initial?: ScriptConfig; onPrepared: (result: ScriptPrepared) => void;
}) {
  const [config, setConfig] = useState<ScriptConfig>(initial ? normalizeScript(initial) : emptyScript(title));
  const [inspection, setInspection] = useState<Inspection>();
  const [editing, setEditing] = useState<ToolConfig>();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [preview, setPreview] = useState('');
  const change = (patch: Partial<ScriptConfig>) => setConfig(c => ({ ...c, ...patch }));
  const request = async (label: string, fn: () => Promise<void>) => {
    setBusy(label); setError(''); try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : 'Could not complete this step.'); } finally { setBusy(''); }
  };
  const updateTools = (tools: ToolConfig[]) => change({ tools, default_tool: tools.some(t => t.enabled && t.id === config.default_tool) ? config.default_tool : tools.find(t => t.enabled)?.id ?? '' });
  const scan = () => request('scan', async () => {
    const data = await ai<Inspection>('scripts/inspect', source); setInspection(data);
    if (!initial && !config.tools.length && data.setup) setConfig(normalizeScript(data.setup));
    else if (!config.requirements && !config.no_dependencies && data.requirements.length === 1) change({ requirements: data.requirements[0] });
  });
  const move = (index: number, offset: number) => { const tools = [...config.tools]; [tools[index], tools[index + offset]] = [tools[index + offset], tools[index]]; updateTools(tools); };
  const enabled = config.tools.filter(t => t.enabled);
  const shown = enabled.find(t => t.id === preview) ?? enabled.find(t => t.id === config.default_tool);
  return <Stack gap="lg" className={classes.root}>
    <Group justify="space-between"><Stack gap={2}><Text fw={600}>Set up your script website</Text><Text size="sm">Choose which tools people can run. All tools share one repository, container and service port.</Text></Stack><Button variant="default" leftSection={<ScanSearch size={16} />} disabled={!!busy || !!editing} loading={busy === 'scan'} onClick={scan}>{inspection ? 'Scan again' : 'Scan source'}</Button></Group>
    {error && <Alert color="red" title="This step needs attention">{error}<Button display="block" variant="default" size="xs" mt="sm" onClick={() => navigator.clipboard.writeText(error + '\n\n' + (inspection?.author_help ?? 'Please provide a working command, sample input, expected output and package list.'))}>Copy for author</Button></Alert>}
    {!inspection && <Text size="sm">Scan reads source files only. It does not run scripts or automatically expose functions.</Text>}
    {inspection && <>
      <Group gap="xs"><Badge variant="light">Source checked</Badge><Code>{inspection.commit.slice(0, 12)}</Code><Text size="sm">{inspection.scripts.length} script files</Text></Group>
      {inspection.truncated && <Text size="sm">The candidate list may be incomplete for this large repository.</Text>}
      {!!inspection.blockers?.length && <Alert color="orange" title="Source needs changes">{inspection.blockers.join(' ')}<Button display="block" mt="sm" variant="default" onClick={() => navigator.clipboard.writeText(inspection.blockers!.join('\n'))}>Copy for author</Button></Alert>}
      {editing ? <Paper withBorder p="md"><ToolEditor key={editing.id} inspection={inspection} initial={editing} onCancel={() => setEditing(undefined)} onSaved={tool => { updateTools(config.tools.some(t => t.id === tool.id) ? config.tools.map(t => t.id === tool.id ? tool : t) : [...config.tools, tool]); setEditing(undefined); }} /></Paper> : <>
        <Group justify="space-between"><Text fw={600}>Available tools</Text><Button variant="default" disabled={config.tools.length >= 12 || !!busy || !!inspection.blockers?.length} onClick={() => setEditing(emptyTool())}>Add tool</Button></Group>
        <Text size="sm">Add only entries that complete a whole task. Internal helper functions are never added automatically. Up to 12 tools can share this website.</Text>
        {!config.tools.length && <Text size="sm">Start with Add tool, then paste a working Python or Bash command. If unsure, ask the author for a command, sample input and expected result.</Text>}
        {config.tools.map((tool, index) => <Paper key={tool.id} withBorder p="md" radius="sm"><Stack gap="sm">
          <Group justify="space-between"><Checkbox label={tool.title} checked={tool.enabled} onChange={e => updateTools(config.tools.map(t => t.id === tool.id ? { ...t, enabled: e.currentTarget.checked } : t))} /><Badge variant="light">{!tool.enabled ? 'Disabled' : tool.id === config.default_tool ? 'Default' : 'Enabled'}</Badge></Group>
          <Text size="sm" className={classes.wrap}>{tool.entry}{tool.function ? ` → ${tool.function}` : ''} · {tool.language === 'bash' ? 'Bash' : tool.mode === 'function' ? 'Python function' : 'Python command'}</Text>
          {tool.description && <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{tool.description}</Text>}
          <Group gap="xs"><Button size="xs" variant="default" onClick={() => setEditing(tool)}>Edit {tool.title}</Button><Button size="xs" variant="default" aria-label={`Move ${tool.title} up`} disabled={index === 0} onClick={() => move(index, -1)}>Move up</Button><Button size="xs" variant="default" aria-label={`Move ${tool.title} down`} disabled={index === config.tools.length - 1} onClick={() => move(index, 1)}>Move down</Button><Button size="xs" variant="subtle" onClick={() => updateTools(config.tools.filter(t => t.id !== tool.id))}>Remove</Button></Group>
        </Stack></Paper>)}
        <Select label="Default tool" description="The form shown when someone opens the website." placeholder="Add and enable a tool first" data={enabled.map(t => ({ value: t.id, label: t.title }))} value={config.default_tool || null} allowDeselect={false} onChange={v => change({ default_tool: v ?? '' })} />
        <Divider /><Text fw={600}>Packages & website</Text>
        <SimpleGrid cols={{ base: 1, sm: 2 }}><TextInput label="Website title" description="The title shown above the tool selector." inputWrapperOrder={['label', 'input', 'description', 'error']} value={config.title} onChange={e => change({ title: e.currentTarget.value })} required /><NumberInput label="Service port" description="All tools use this port. Choose another if it is occupied." inputWrapperOrder={['label', 'input', 'description', 'error']} min={1024} max={65535} value={config.port} onChange={v => change({ port: Number(v) })} /></SimpleGrid>
        <Textarea label="Website instructions (optional)" value={config.description} onChange={e => change({ description: e.currentTarget.value })} autosize minRows={2} />
        <Select label="Shared Python package list" description="Choose requirements.txt covering every enabled tool. Conflicting package versions need separate Deployments. Packages are installed inside the container; Gradio has a separate environment." data={inspection.requirements} searchable clearable placeholder="Choose requirements.txt" value={config.requirements || null} onChange={v => change({ requirements: v ?? '', no_dependencies: false })} />
        {!config.requirements && <Checkbox label="None of these tools need extra Python packages" description="Confirm with the author if unsure; Bash tools may still need system packages below." checked={config.no_dependencies} onChange={e => change({ no_dependencies: e.currentTarget.checked })} />}
        <TextInput label="Shared system tools (optional)" description="Debian package names supplied by the author, separated by commas. Example: jq, curl. Do not paste commands." value={config.system_packages.join(', ')} onChange={e => change({ system_packages: e.currentTarget.value.split(',').map(v => v.trim()).filter(Boolean) })} />
        <Accordion variant="contained"><Accordion.Item value="advanced"><Accordion.Control>Advanced settings</Accordion.Control><Accordion.Panel><Stack>
          <SimpleGrid cols={{ base: 1, sm: 2 }}><NumberInput label="Simultaneous jobs across all tools" min={1} max={4} value={config.concurrency} onChange={v => change({ concurrency: Number(v) })} /><NumberInput label="Keep results (hours)" min={1} max={168} value={config.retention_hours} onChange={v => change({ retention_hours: Number(v) })} /></SimpleGrid>
          <Text size="sm">Each run has its own process and folder. Tools share 1 CPU, 1 GB memory and 512 MB job storage. Limits: 50 MB per upload/download and 20 waiting jobs. Results are cleared on container restart. Split tools with different trust or system permissions into separate Deployments.</Text>
          <Text size="sm">The published port accepts ordinary connections, including Cloudflared and reverse proxies. Manage service access separately from Deploy Monitor.</Text>
          <Group><Button variant="default" onClick={() => { const url = URL.createObjectURL(new Blob([JSON.stringify(config, null, 2)], { type: 'application/json' })); const link = document.createElement('a'); link.href = url; link.download = 'script-setup.json'; link.click(); URL.revokeObjectURL(url); }}>Export settings</Button><FileInput aria-label="Import saved tool settings" placeholder="Import saved settings" accept=".json" onChange={file => file && request('import', async () => { if (file.size > 64000) throw new Error('Choose a settings file smaller than 64 KB.'); setConfig(await ai<ScriptConfig>('scripts/validate', { config: JSON.parse(await file.text()) })); })} /></Group>
        </Stack></Accordion.Panel></Accordion.Item></Accordion>
        {shown && <Paper withBorder p="lg" radius="sm"><Stack gap="md"><Group gap="xs"><Server size={22} /><Text>Deploy Monitor</Text><Badge variant="light">Preview — scripts have not run</Badge></Group><Text size="xl" fw={600}>{config.title}</Text><Text style={{ whiteSpace: 'pre-wrap' }}>{config.description}</Text>
          {enabled.length > 1 && <Select label="Tool" value={shown.id} data={enabled.map(t => ({ value: t.id, label: t.title }))} onChange={v => setPreview(v ?? '')} allowDeselect={false} />}
          {(enabled.length > 1 || shown.title !== config.title || shown.description !== config.description) && <><Text fw={600}>{shown.title}</Text><Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{shown.description}</Text></>}
          {shown.inputs.map(f => f.kind === 'file' ? <FileInput key={shown.id + f.name} label={f.label} placeholder="Upload a file" disabled /> : f.kind === 'choice' ? <Select key={shown.id + f.name} label={f.label} data={f.choices ?? []} disabled /> : f.kind === 'boolean' ? <Checkbox key={shown.id + f.name} label={f.label} checked={f.default === true} readOnly /> : <TextInput key={shown.id + f.name} label={f.label} value={f.default == null ? '' : String(f.default)} readOnly />)}
          <Button disabled>Run</Button><Textarea label="Execution result" placeholder="Results appear here after running this tool." readOnly />{shown.outputs.map((o, i) => <Button key={i} variant="default" disabled>{o.label}</Button>)}
        </Stack></Paper>}
        <Text size="sm">Preparation checks settings and source signatures; it does not prove the tool works. After Deploy, test each enabled tool with sample data. Running a script can affect external systems it connects to.</Text>
        <Group justify="flex-end"><Button disabled={!!busy || !enabled.length || !!inspection.blockers?.length} loading={busy === 'prepare'} onClick={() => request('prepare', async () => onPrepared(await ai<ScriptPrepared>('scripts/prepare', { inspection: inspection.inspection, config })))}>Prepare & review</Button></Group>
      </>}
    </>}
  </Stack>;
}
