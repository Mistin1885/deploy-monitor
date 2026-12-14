"""Harmless scheduled-run regression probes; only touches resources created here."""
import time


def verify_automation(port, auth, request, expect):
    def api(path, body=None):
        status, data = request(path, port, body, auth)
        if status != 200:
            raise RuntimeError(f'Automation probe {path} returned HTTP {status}')
        return data

    def identity(resource):
        return resource.get('id') or resource['_id']['$oid']

    access = api('/access/status')
    if not access['active']:
        print('SKIP: Scheduled group-actor probe requires active group access')
        return
    owner = next((group for group in access['groups'] if group.get('platform_admin')), None)
    if owner is None:
        raise RuntimeError('Scheduled group-actor probe requires a platform administrator group when group access is active')
    owner_id = identity(owner)
    suffix = str(time.time_ns())
    created = []
    try:
        for broken in (False, True):
            name = 'cicd-automation-' + ('error-' if broken else 'ok-') + suffix
            action = api('/write/CreateAction', {
                'name': name, 'owner_group_id': owner_id,
                'config': {
                    'file_contents': 'console.log("CI scheduled Action", (await komodo.read("GetVersion", {})).version);',
                    'arguments_format': 'json', 'arguments': '{invalid' if broken else '{}',
                    'failure_alert': False, 'schedule_enabled': False, 'run_at_startup': False,
                },
            })
            action_id = identity(action)
            created.append(('Action', action_id))
            procedure = api('/write/CreateProcedure', {
                'name': name, 'owner_group_id': owner_id,
                'config': {
                    'stages': [{'name': 'Read-only CI check', 'enabled': True, 'executions': [{
                        'enabled': True, 'execution': {'type': 'RunAction', 'params': {'action': action_id, 'args': {}}},
                    }]}],
                    'failure_alert': False, 'schedule_alert': False,
                    'schedule': '*/30 * * * * *', 'schedule_format': 'Cron',
                    'schedule_timezone': 'UTC', 'schedule_enabled': True,
                },
            })
            created.append(('Procedure', identity(procedure)))
        deadline = time.monotonic() + 100
        pending = {id for kind, id in created if kind == 'Procedure'}
        completed = {}
        while pending and time.monotonic() < deadline:
            for id in list(pending):
                updates = api('/read/ListUpdates', {'query': {'target.type': 'Procedure', 'target.id': id, 'operation': 'RunProcedure'}})['updates']
                done = next((u for u in reversed(updates) if u['status'] == 'Complete'), None)
                if done:
                    completed[id] = api('/read/GetUpdate', {'id': done['id']})
                    expect('Scheduled group actor is displayed', done['username'], 'Group: ' + owner['name'])
                    api('/write/UpdateProcedure', {'id': id, 'config': {'schedule_enabled': False}})
                    pending.remove(id)
            if pending:
                time.sleep(1)
        expect('Scheduled procedures completed without restart', len(pending), 0)
        for index, (kind, id) in enumerate(created):
            if kind != 'Procedure':
                continue
            update = completed[id]
            expect('Scheduled execution has end time', bool(update.get('end_ts')), True)
            expect('Scheduled execution preserves group identity', update['operator'], 'group:' + owner_id)
            expect('Scheduled execution result', update['success'], index == 1)
        broken_action = created[2][1]
        update = api('/read/ListUpdates', {'query': {'target.type': 'Action', 'target.id': broken_action, 'operation': 'RunAction'}})['updates'][0]
        detail = api('/read/GetUpdate', {'id': update['id']})
        expect('Early Action failure completes immediately', detail['status'], 'Complete')
        expect('Early Action failure records end time', bool(detail.get('end_ts')), True)
        expect('Early Action failure retains actual parse error', any('Failed to parse default Action arguments' in log.get('stderr', '') for log in detail['logs']), True)
        expect('No misleading shutdown diagnosis', any('shutdown' in log.get('stage', '').lower() for log in detail['logs']), False)
        label = api('/read/GetUsername', {'user_id': 'group:' + owner_id})
        expect('Group actor detail label', label['username'], 'Group: ' + owner['name'])
    finally:
        # Disable schedules first, even if a probe failed. Never touch pre-existing resources.
        for kind, id in reversed(created):
            if kind == 'Procedure':
                api('/write/UpdateProcedure', {'id': id, 'config': {'schedule_enabled': False}})
            api('/write/Delete' + kind, {'id': id})
        print('PASS: Temporary automation resources removed')
