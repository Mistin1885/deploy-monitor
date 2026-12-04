import { useState } from 'react';
import { Accordion, Alert, Badge, Button, Checkbox, Code, Divider, FileInput, Group, NumberInput, Paper, Select, SimpleGrid, Stack, Text, Textarea, TextInput } from '@mantine/core';
import { Server, ScanSearch, Download } from 'lucide-react';
import { ai } from '@/components/assistant/api';
import classes from './workflow.module.scss';

export const SCRIPT_ROOT = '.deploy-monitor/script/';
export const SCRIPT_SETUP = SCRIPT_ROOT + 'setup.json';
export const SCRIPT_GENERATOR_VERSION = 2;
type Input = { name: string; label: string; kind: 'text' | 'number' | 'integer' | 'choice' | 'boolean' | 'file'; required: boolean; default?: string | number | boolean | null; argument?: number; choices?: string[] };
type Output = { label: string; path?: string; argument?: number; key?: string };
export type ScriptConfig = { generator_version?: number; title: string; description: string; language: 'python' | 'bash'; mode: 'command' | 'function'; entry: string; function: string; args: string[]; inputs: Input[]; outputs: Output[]; requirements: string; no_dependencies: boolean; system_packages: string[]; port: number; timeout: number; concurrency: number; retention_hours: number };
export type ScriptPrepared = { config: ScriptConfig; files: { path: string; contents: string }[]; compose_path: string; fingerprint: string; commit: string; repo: string; branch: string; warnings: string[] };
type Inspection = { inspection: string; scripts: string[]; requirements: string[]; commit: string; setup?: ScriptConfig; truncated: boolean; author_help: string; blockers?: string[] };
type Evidence = { functions: { name: string; description: string; supported: boolean; inputs: Input[] }[]; arguments: { flags: string[]; choices?: string[] }[]; blockers: string[]; warnings: string[] };
export const emptyScript = (title = ''): ScriptConfig => ({ title, description: '', language: 'python', mode: 'command', entry: '', function: '', args: [], inputs: [], outputs: [], requirements: '', no_dependencies: false, system_packages: [], port: 7860, timeout: 300, concurrency: 1, retention_hours: 24 });
export function readScript(files?: { path: string; contents: string }[]): ScriptConfig | undefined {
  try { const f = files?.find(f => f.path === SCRIPT_SETUP); return f ? JSON.parse(f.contents) : undefined; } catch { return undefined; }
}
export function scriptPatch(result: ScriptPrepared, current?: { managed_files?: { path: string; contents: string }[]; config_files?: { path: string }[] }) {
  const files = [...(current?.managed_files ?? []).filter(f => !f.path.startsWith(SCRIPT_ROOT)), ...result.files];
  if (files.length > 12) throw new Error('This deployment already has too many managed files. Use a separate Script Web App deployment.');
  return { commit: result.commit, run_directory: '.', file_paths: [result.compose_path], managed_files: files,
    config_files: [...(current?.config_files ?? []).filter(f => !f.path.startsWith(SCRIPT_ROOT)), ...result.files.filter(f => f.path !== result.compose_path).map(f => ({ path: f.path }))], run_build: true };
}

export default function ScriptSetup({ source, title, initial, onPrepared }: {
  source: { stack?: string; repo?: string; branch?: string; account?: string };
  title: string; initial?: ScriptConfig; onPrepared: (result: ScriptPrepared) => void;
}) {
  const [config, setConfig] = useState<ScriptConfig>(initial ?? emptyScript(title));
  const [inspection, setInspection] = useState<Inspection>();
  const [evidence, setEvidence] = useState<Evidence>();
  const [command, setCommand] = useState(initial?.mode === 'command' ? [initial.language === 'bash' ? 'bash' : 'python', initial.entry, ...initial.args.map(a => JSON.stringify(a))].join(' ') : '');
  const [route, setRoute] = useState(initial?.mode === 'function' ? 'function' : 'command');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const change = (patch: Partial<ScriptConfig>) => setConfig(c => ({ ...c, ...patch }));
  const request = async (label: string, fn: () => Promise<void>) => {
    setBusy(label); setError(''); try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : 'Could not complete this step. Try again.'); } finally { setBusy(''); }
  };
  const scan = () => request('scan', async () => {
    const data = await ai<Inspection>('scripts/inspect', source); setInspection(data); setEvidence(undefined);
    if (data.setup) { setConfig(data.setup); setRoute(data.setup.mode === 'function' ? 'function' : 'command'); }
    else if (data.requirements.length === 1) change({ requirements: data.requirements[0] });
  });
  const analyze = async (entry: string, id = inspection?.inspection) => {
    const data = await ai<Evidence>('scripts/analyze', { inspection: id, entry }); setEvidence(data); return data;
  };
  const parse = () => request('command', async () => {
    const parsed = await ai<Pick<ScriptConfig, 'language' | 'mode' | 'entry' | 'function' | 'args'>>('scripts/command', { command });
    if (!inspection?.scripts.includes(parsed.entry)) throw new Error('This script was not found in the scanned repository. Use its path relative to the repository root.');
    const data = await analyze(parsed.entry);
    if (data.blockers.length) throw new Error(data.blockers.join(' '));
    change({ ...parsed, inputs: [], outputs: [] });
  });
  const selectEntry = (entry: string | null) => entry && request('analyze', async () => {
    await analyze(entry); change({ entry, language: entry.endsWith('.sh') ? 'bash' : 'python', mode: 'command', function: '', args: [], inputs: [], outputs: [] });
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
  const exportSettings = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(config, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = 'script-setup.json'; link.click(); URL.revokeObjectURL(url);
  };
  return <Stack gap="lg" className={classes.root}>
    <Group justify="space-between"><Stack gap={2}><Text fw={600}>Set up your tool</Text><Text size="sm">Turn a working Python or Bash tool into a website. No AI or Docker files required.</Text></Stack>
      <Button variant="default" leftSection={<ScanSearch size={16} />} loading={busy === 'scan'} disabled={!!busy} onClick={scan}>{inspection ? 'Scan again' : 'Scan source'}</Button></Group>
    {error && <Alert color="red" title="This step needs attention">{error}<Group mt="sm"><Button variant="default" size="xs" onClick={() => navigator.clipboard.writeText(error + '\n\n' + (inspection?.author_help ?? 'Please provide a working command, sample input, expected output and package list.'))}>Copy for author</Button></Group></Alert>}
    {!inspection && <Text size="sm">Scan the repository to find scripts and package settings. This reads files only; it does not execute your tool.</Text>}
    {inspection && <>
      <Group gap="xs"><Badge variant="light">Source checked</Badge><Code>{inspection.commit.slice(0, 12)}</Code><Text size="sm">{inspection.scripts.length} script files</Text></Group>
      {inspection.truncated && <Text size="sm">This is a large repository; the candidate list may be incomplete.</Text>}
      {!!inspection.blockers?.length && <Alert color="orange" title="Source needs changes">{inspection.blockers.join(' ')}<Group mt="sm"><Button variant="default" size="xs" onClick={() => navigator.clipboard.writeText(inspection.blockers!.join('\n'))}>Copy for author</Button></Group></Alert>}
      <Select label="How do you run this tool?" value={route} allowDeselect={false} onChange={v => { setRoute(v!); setEvidence(undefined); change({ entry: '', function: '', inputs: [], outputs: [], args: [], mode: 'command' }); }} data={[
        { value: 'command', label: 'Paste a working command' }, { value: 'function', label: 'Choose a script or function' }, { value: 'help', label: 'I’m not sure' },
      ]} />
      {route === 'command' && <Stack gap="sm"><TextInput label="Working command" description="Paste one command you already use. Use paths relative to the repository, without pipes or &&." placeholder="python tools/report.py --input sample.csv --output report.txt" value={command} onChange={e => { setCommand(e.currentTarget.value); change({ entry: '', inputs: [], outputs: [] }); }} />
        <Group><Button variant="default" disabled={!command || !!busy} loading={busy === 'command'} onClick={parse}>Read command</Button><Text size="sm">Also supports: bash tools/check.sh target-name</Text></Group></Stack>}
      {route !== 'command' && <Stack gap="sm">
        {route === 'help' && <Text size="sm">Choose a file to see its available functions. If you do not know how to run it, send the checklist below to its author.</Text>}
        <Select label="Which file starts your tool?" description="Select the entry file, not every file in the project." searchable data={inspection.scripts} value={config.entry || null} onChange={selectEntry} disabled={!!busy} placeholder="Choose a .py or .sh file" />
        {!!evidence?.functions.length && <Select label="Which function should run?" description="Simple Python functions can be called directly. Functions with unsupported signatures are disabled." data={evidence.functions.map(f => ({ value: f.name, label: `${f.name} (${f.inputs.map(i => i.name).join(', ')})`, disabled: !f.supported }))} value={config.function || null} onChange={selectFunction} />}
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
            <Text size="xl" fw={600} className={classes.wrap}>{config.title || title}</Text><Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{config.description}</Text>
            <Badge variant="light">Preview — script has not run</Badge>
            {config.inputs.map(f => f.kind === 'file' ? <FileInput key={f.name} label={f.label} placeholder="Upload a file" disabled /> : f.kind === 'choice' ? <Select key={f.name} label={f.label} data={f.choices ?? []} placeholder="Choose a value" disabled /> : f.kind === 'boolean' ? <Checkbox key={f.name} label={f.label} checked={f.default === true} readOnly /> : <TextInput key={f.name} label={f.label} placeholder={f.default == null ? 'User input' : String(f.default)} readOnly />)}
            <Button disabled>Run</Button><Textarea label="Execution result" placeholder="Results appear after the tool runs." minRows={4} readOnly />{config.outputs.map((o, i) => <Button key={i} variant="default" leftSection={<Download size={16} />} disabled>{o.label}</Button>)}
          </Stack></Paper>
        </SimpleGrid>
        <Divider /><Text fw={500}>Packages & website</Text>
        <SimpleGrid cols={{ base: 1, sm: 2 }}><TextInput label="Website title" description="The title people see when they open your tool." inputWrapperOrder={['label', 'input', 'description', 'error']} value={config.title} onChange={e => change({ title: e.currentTarget.value })} required /><NumberInput label="Service port" description="Use this port in the service URL. Choose another if it is already occupied." inputWrapperOrder={['label', 'input', 'description', 'error']} min={1024} max={65535} value={config.port} onChange={v => change({ port: Number(v) })} /></SimpleGrid>
        <Textarea label="Instructions for users (optional)" value={config.description} onChange={e => change({ description: e.currentTarget.value })} autosize minRows={2} />
        <Select label="Python package list" description="Packages are installed inside this tool’s container, never on the host. Gradio is installed separately." data={inspection.requirements} searchable clearable placeholder="Choose requirements.txt if the tool needs Python packages" value={config.requirements || null} onChange={v => change({ requirements: v ?? '', no_dependencies: false })} />
        {!config.requirements && <Checkbox label="The tool needs no extra Python packages" description="Only select this if the author confirms it. For missing package lists, ask the author for requirements.txt." checked={config.no_dependencies} onChange={e => change({ no_dependencies: e.currentTarget.checked })} />}
        <TextInput label="Extra system tools (optional)" description="Debian package names supplied by the author, separated by commas. Example: jq, curl. Do not paste install commands." value={config.system_packages.join(', ')} onChange={e => change({ system_packages: e.currentTarget.value.split(',').map(v => v.trim()).filter(Boolean) })} />
        <Accordion variant="contained"><Accordion.Item value="advanced"><Accordion.Control>Advanced settings</Accordion.Control><Accordion.Panel><Stack>
          <Text size="sm">Each run has its own folder. Scripts must write results to that folder or TOOL_OUTPUT_DIR. Files are temporary and are cleared when the container restarts.</Text>
          <SimpleGrid cols={{ base: 1, sm: 3 }}><NumberInput label="Time limit (seconds)" min={1} max={3600} value={config.timeout} onChange={v => change({ timeout: Number(v) })} /><NumberInput label="Simultaneous jobs" min={1} max={4} value={config.concurrency} onChange={v => change({ concurrency: Number(v) })} /><NumberInput label="Keep results (hours)" min={1} max={168} value={config.retention_hours} onChange={v => change({ retention_hours: Number(v) })} /></SimpleGrid>
          <Text size="sm">Default limits: 1 CPU, 1 GB memory, 512 MB shared job storage, 50 MB per upload/download, 20 waiting jobs. The service accepts connections on its published port, including reverse proxies and Cloudflared. Access controls are managed separately from Deploy Monitor.</Text>
          <Group><Button variant="default" onClick={exportSettings}>Export settings</Button><FileInput aria-label="Import saved tool settings" placeholder="Import saved settings" accept=".json" onChange={file => file && request('import', async () => { if (file.size > 64000) throw new Error('Choose a settings file smaller than 64 KB.'); const parsed = JSON.parse(await file.text()); const validated = await ai<ScriptConfig>('scripts/validate', { config: parsed }); setConfig(validated); setRoute(validated.mode === 'function' ? 'function' : 'command'); setCommand([validated.language === 'bash' ? 'bash' : 'python', validated.entry, ...validated.args.map(a => JSON.stringify(a))].join(' ')); setEvidence(undefined); })} /></Group>
        </Stack></Accordion.Panel></Accordion.Item></Accordion>
        {!!evidence?.warnings.length && <details className={classes.details}><summary>Source notes</summary>{evidence.warnings.map(v => <Text key={v} size="sm" mt="xs">{v}</Text>)}</details>}
        <Text size="sm">Preparation saves a draft only. Deploy builds the container. Then open the website to test with sample data; running a script can affect external systems it connects to.</Text>
        <Group justify="flex-end"><Button disabled={!!busy || !!inspection.blockers?.length} loading={busy === 'prepare'} onClick={() => request('prepare', async () => {
          const prepared = await ai<ScriptPrepared>('scripts/prepare', { inspection: inspection.inspection, config }); onPrepared(prepared);
        })}>Prepare & review</Button></Group>
      </>}
    </>}
  </Stack>;
}
