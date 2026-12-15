import contextlib
import io
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from verify_automation import verify_automation
from verify_portal import verify_portal


class VerifyAccessTests(unittest.TestCase):
    def portal_probe(self, access):
        config = {'services': {'core': {'environment': {}}, 'assistant': {'image': 'test-image'}}}
        auth = {'Authorization': 'test-session'}
        created = []

        def request(path, port, body=None, headers=None):
            if path == '/api/portal/catalog':
                if headers is None:
                    return 401, {}
                if headers == auth:
                    return 401, {}
                return 200, {'complete': True, 'deployments': []}
            if path == '/write/CreateStack':
                created.append(body)
                return 400, {}  # Stop before resources are created.
            return {
                '/read/ListStacks': (403, {}),
                '/access/targets': (200, [{'id': 'local', 'name': 'Local'}]),
                '/access/storage': (200, {'servers': [{'id': 'local'}], 'rows': []}),
                '/read/GetServerState': (200, {'status': 'Ok'}),
                '/access/status': (200, access),
            }[path]

        with patch('verify_portal.subprocess.run', return_value=subprocess.CompletedProcess([], 0, stdout='')), \
             contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaisesRegex(RuntimeError, 'Portal probe /write/CreateStack: HTTP 400'):
                verify_portal(config, 9120, auth, request, lambda _, actual, expected: self.assertEqual(actual, expected))
        return created[0]

    def test_portal_creates_probe_without_owner_on_fresh_install(self):
        payload = self.portal_probe({'active': False, 'groups': []})
        self.assertNotIn('owner_group_id', payload)

    def test_portal_uses_admin_owner_when_group_access_is_active(self):
        payload = self.portal_probe({'active': True, 'groups': [{'id': 'admins', 'platform_admin': True}]})
        self.assertEqual(payload['owner_group_id'], 'admins')

    def test_scheduled_group_actor_probe_requires_group_access(self):
        def request(path, *args):
            self.assertEqual(path, '/access/status')
            return 200, {'active': False, 'groups': []}

        with contextlib.redirect_stdout(io.StringIO()) as output:
            verify_automation(9120, {}, request, None)
        self.assertIn('SKIP: Scheduled group-actor probe requires active group access', output.getvalue())

    def test_active_group_access_with_no_admin_group_still_fails(self):
        with self.assertRaisesRegex(RuntimeError, 'requires a platform administrator group'):
            verify_automation(9120, {}, lambda *args: (200, {'active': True, 'groups': []}), None)
