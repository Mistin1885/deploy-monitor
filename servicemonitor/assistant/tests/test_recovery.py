"""Repository handoff and branch-head retry contracts, without remote mutations."""
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from service import Assistant
from store import Store


class RecoveryTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.store = Store(Path(self.tmp.name) / 'test.sqlite', 'a' * 40)
        self.app = Assistant(self.store)
        self.addCleanup(self.app.pool.shutdown)
        self.core = Mock(user={'id': 'u', 'admin': False})
        self.source = dict(id='i', repo='owner/repo', branch='main', commit='a'*40,
                           stack='', account='', paths=['task.py'])
        self.session = dict(id='s', owner='u', messages=[], inspections={'i': self.source})
        self.store.put('session', 's', self.session, 'u')
        self.app.record_recovery('s', [dict(tool='analyze_script', error='Entry is ambiguous')])
        self.card = self.store.get('session', 's')['messages'][-1]
        self.body = dict(session='s', message=self.card['id'])
        self.gh = Mock(repo='owner/repo')
        self.gh.inspect.return_value = dict(commit='a'*40, paths=['task.py'])
        self.github = patch.object(self.app, 'github', return_value=(self.gh, {'account': '', 'config': None}))
        self.github.start()
        self.addCleanup(self.github.stop)

    def test_unchanged_head_does_not_start_model_or_modify_platform(self):
        with patch.object(self.app, 'start_chat') as chat:
            result = self.app.handle(self.core, 'POST', 'recovery/pull-retry', self.body)
        self.assertEqual(result['status'], 'unchanged')
        self.assertIn('Commit and push', result['message'])
        self.gh.inspect.assert_called_once_with('main')
        chat.assert_not_called()
        self.core.api.assert_not_called()
        self.assertNotIn('s', self.app.running)

    def test_new_head_is_pinned_and_old_preparation_is_rejected(self):
        self.gh.inspect.return_value = dict(commit='b'*40, paths=['task.py', 'README.md'])
        with patch.object(self.app, 'start_chat', return_value=dict(session='s', task={'id': 't'})) as chat:
            result = self.app.pull_retry(self.core, self.body)
        self.assertEqual(result['status'], 'retry_started')
        current = self.store.get('session', 's')
        new_id = current['retry_inspection']
        self.assertEqual(current['inspections'][new_id]['commit'], 'b'*40)
        self.assertEqual(current['inspections']['i']['commit'], 'a'*40)
        self.assertIn(new_id, chat.call_args.args[1]['message'])
        for tool in ('prepare_script_app', 'prepare_files', 'create_deployment', 'select_script_tools'):
            with self.subTest(tool=tool), self.assertRaisesRegex(ValueError, 'latest source'):
                self.app.run_tool(self.core, current, tool, {'inspection': 'i'})
        details = self.app.recovery_details(current, [dict(tool='analyze_script', error='entry')])
        self.assertEqual(details['source']['commit'], 'b'*40)
        with patch.object(self.app, 'start_chat') as chat:
            self.assertEqual(self.app.pull_retry(self.core, self.body)['status'], 'unchanged')
            chat.assert_not_called()
        self.core.api.assert_not_called()

    def test_failed_fetch_or_budget_can_be_retried(self):
        self.gh.inspect.side_effect = ValueError('Network unavailable')
        with self.assertRaisesRegex(ValueError, 'Network'):
            self.app.pull_retry(self.core, self.body)
        self.assertNotIn('s', self.app.running)
        self.gh.inspect.side_effect = None
        self.gh.inspect.return_value = dict(commit='b'*40, paths=['task.py'])
        with patch.object(self.app, 'start_chat', side_effect=ValueError('AI budget unavailable')):
            with self.assertRaisesRegex(ValueError, 'budget'):
                self.app.pull_retry(self.core, self.body)
        self.assertNotIn('s', self.app.running)
        self.assertNotIn('retry_source', self.store.get('session', 's'))
        with patch.object(self.app, 'start_chat', return_value=dict(task={'id': 't'})):
            self.assertEqual(self.app.pull_retry(self.core, self.body)['status'], 'retry_started')

    def test_owner_busy_and_source_drift_are_rejected(self):
        with self.assertRaises(PermissionError):
            self.app.pull_retry(Mock(user={'id': 'other'}), self.body)
        self.app.running.add('s')
        with self.assertRaisesRegex(ValueError, 'current task'):
            self.app.pull_retry(self.core, self.body)
        self.app.running.clear()
        self.gh.repo = 'different/repo'
        with self.assertRaisesRegex(ValueError, 'repository or branch changed'):
            self.app.pull_retry(self.core, self.body)
        self.gh.inspect.assert_not_called()
        self.assertNotIn('s', self.app.running)

    def test_prompt_is_repository_only_and_legacy_card_upgrades(self):
        prompt = self.card['recovery']['prompt']
        for required in ('task.py', 'entry ambiguity', 'README entry table', 'stdin closed', 'requirements.txt'):
            self.assertIn(required, prompt)
        for excluded in ('Deploy Monitor', 'Pull & retry', 'Settings', 'select_script_tools', 'Continue repair'):
            self.assertNotIn(excluded, prompt)
        current = self.store.get('session', 's')
        current['messages'][-1]['recovery'].update(version=1, prompt='Continue repair in Deploy Monitor')
        upgraded = self.app.public_session(current)['messages'][-1]['recovery']
        self.assertEqual(upgraded['version'], 2)
        self.assertNotIn('Continue repair', upgraded['prompt'])
