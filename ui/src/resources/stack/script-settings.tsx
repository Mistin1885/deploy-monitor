import { useState } from 'react';
import { Alert, Badge, Button, Group, Modal, Paper, Stack, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useRead, useWrite } from '@/lib/hooks';
import { Types } from 'komodo_client';
import ScriptSetup, { readScript, ScriptPrepared, scriptPatch, SCRIPT_GENERATOR_VERSION } from './script-setup';
import classes from './workflow.module.scss';

export default function ScriptSettings({ id, name, config, disabled }: { id: string; name: string; config: Types.StackConfig; disabled: boolean }) {
  const saved = readScript(config.managed_files);
  const [opened, setOpened] = useState(false);
  const [prepared, setPrepared] = useState<ScriptPrepared>();
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState('');
  const [snapshot, setSnapshot] = useState('');
  const { mutateAsync: update, isPending } = useWrite('UpdateStack');
  const { refetch } = useRead('GetStack', { stack: id });
  const supported = config.repo && config.git_provider === 'github.com' && !config.linked_repo && !config.files_on_host && !config.swarm_id && ['', '.'].includes(config.run_directory ?? '');
  const open = () => { setOpened(true); setPrepared(undefined); setConfirmation(''); setError(''); setSnapshot(JSON.stringify(config)); };
  const save = async () => {
    if (!prepared) return;
    try {
      const latest = await refetch();
      if (!latest.data || JSON.stringify(latest.data.config) !== snapshot) throw new Error('Deployment settings changed. Close this window and review the latest settings.');
      await update({ id, config: scriptPatch(prepared, config) });
      setOpened(false); notifications.show({ message: 'Script settings saved. Choose Deploy, then open the service link to test your tool.', color: 'green' });
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save the settings.'); }
  };
  return <>
    <Paper withBorder p="md" radius="sm" mb="lg" className={classes.root}><Group justify="space-between" align="center"><Stack gap={4}>
      <Group gap="xs"><Text fw={500}>Deployment type</Text><Badge variant="light">{saved ? 'Script Web App' : 'Application'}</Badge></Group>
      <Text size="sm">{saved ? `${saved.title} · ${saved.language === 'bash' ? 'Bash' : 'Python'} · ${saved.inputs.length} input fields` : 'Use a guided setup to turn a Python or Bash tool into a website.'}</Text>
      {saved && (saved.generator_version ?? 1) < SCRIPT_GENERATOR_VERSION && <Text size="sm">Runtime update available. Open Edit tool setup, scan the source, prepare and save, then Deploy to apply the latest fixes.</Text>}
      {saved && <Text size="sm">These are the saved settings for the next build. History restores the settings baked into that version’s image.</Text>}
    </Stack><Button variant="default" disabled={disabled || !supported} onClick={open}>{saved ? 'Edit tool setup' : 'Set up Script Web App'}</Button></Group>
      {!supported && <Text size="sm" mt="sm">Script setup needs a direct GitHub repository with run directory “.”. Use repository-relative script paths in a separate Deployment.</Text>}
    </Paper>
    <Modal opened={opened} onClose={() => setOpened(false)} title={saved ? 'Edit tool setup' : 'Set up Script Web App'} size="min(1100px, 96vw)">
      {error && <Alert color="red" mb="md">{error}</Alert>}
      {!prepared ? <ScriptSetup source={{stack:id}} title={name} initial={saved} onPrepared={setPrepared} /> : <Stack>
        <Text fw={600}>Review Script Web App</Text><Text>{prepared.config.title} · {prepared.config.entry}</Text>
        <Text size="sm">{prepared.config.inputs.length} input fields · {prepared.config.outputs.length} downloads · port {prepared.config.port}</Text>
        {!saved && <Alert color="orange" title="Review the conversion">This replaces the deployment’s Compose entry with a generated script service on the next Deploy. Existing containers are not changed by saving. For a separate tool, create a new Deployment instead.</Alert>}
        <Text size="sm">Original scripts are unchanged. Generated files are stored in the platform; no Git write permission is needed. Save does not deploy.</Text>
        <details className={classes.details}><summary>Generated files ({prepared.files.length})</summary>{prepared.files.map(f => <details key={f.path}><summary>{f.path}</summary><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{f.contents}</pre></details>)}</details>
        <TextInput label={`Type ${name} to save`} value={confirmation} onChange={e => setConfirmation(e.currentTarget.value)} />
        <Group justify="end"><Button variant="default" onClick={() => setPrepared(undefined)}>Back</Button><Button disabled={disabled || confirmation !== name} loading={isPending} onClick={save}>Save settings</Button></Group>
      </Stack>}
    </Modal>
  </>;
}
