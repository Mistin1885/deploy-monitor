import base64
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from deployment import Github
from context_budget import inspection_context
from diagnostics import verification_report
from service import Assistant
from store import Store


class LargeRepositoryTests(unittest.TestCase):
    def test_nextcloud_sized_tree_keeps_deployment_and_submodule_evidence(self):
        paths = [f'apps/files/l10n/{i}.json' for i in range(15079)] + [
            'compose.test.yaml', 'deploy/test/Dockerfile', 'deploy/test/README.md', '.gitmodules', 'README.md']
        tree = dict(tree=[dict(path=p, mode='100644', type='blob') for p in paths] + [
            dict(path='3rdparty', mode='160000', type='commit', sha='b'*40)], truncated=False)
        gh = Github('o/r')
        with patch.object(gh, 'head', return_value='a'*40), patch.object(gh, 'request', return_value=tree), \
                patch.object(gh, 'file', side_effect=lambda path, commit: f'evidence: {path}'):
            result = gh.inspect('deploy-35.0.3')
        self.assertEqual(len(result['paths']), len(paths))
        self.assertFalse(result['truncated'])
        view = inspection_context(result)
        self.assertIn('compose.test.yaml', view['paths'])
        self.assertIn('deploy/test/README.md', [f['path'] for f in view['files']])
        self.assertIn('compose.test.yaml', [f['path'] for f in view['files']])
        self.assertEqual(view['submodules'], [dict(path='3rdparty', commit='b'*40)])
        self.assertGreater(view['paths_omitted'], 14000)
        self.assertIn('Pre Deploy', view['source_guidance'])

    def test_exact_read_uses_pinned_commit_and_retains_verified_path(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = Store(Path(tmp)/'db', 'x'*40)
            app = Assistant(store)
            self.addCleanup(app.pool.shutdown)
            i = dict(id='i', repo='o/r', stack='', account='', commit='a'*40, paths=[], truncated=True)
            session = dict(id='s', owner='u', messages=[], inspections={'i':i})
            store.put('session', 's', session, 'u')
            gh = Github('o/r')
            payload = dict(type='file', size=12, content=base64.b64encode(b'services: {}').decode())
            with patch.object(app, 'github', return_value=(gh, {})), patch.object(gh, 'request', return_value=payload) as request:
                result = app.run_tool(Mock(user={'id':'u'}), session, 'read_repository_file', dict(inspection='i', path='compose.test.yaml'))
                self.assertEqual(result['commit'], 'a'*40)
                request.assert_called_once_with('contents/compose.test.yaml?ref='+'a'*40)
                self.assertIn('compose.test.yaml', store.get('session','s')['inspections']['i']['paths'])
                for path in ('.env', '../secret', '.git/config', 'keys/private.pem'):
                    with self.assertRaises(ValueError):
                        app.run_tool(Mock(user={'id':'u'}), session, 'read_repository_file', dict(inspection='i', path=path))
                self.assertEqual(request.call_count, 1)

    def test_healthy_containers_do_not_prove_application_installation(self):
        report = verification_report([dict(service='app', container=dict(name='app-1', state='running', status='Up (healthy)'))])
        self.assertEqual(report['services'][0]['state'], 'running')
        self.assertEqual(report['services'][0]['status'], 'Up (healthy)')
        self.assertEqual(report['application_initialization'], 'unverified')
        self.assertEqual(report['http_login'], 'unverified')
        self.assertEqual(report['file_operations'], 'unverified')


if __name__ == '__main__':
    unittest.main()
