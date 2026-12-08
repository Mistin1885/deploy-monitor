import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from context_budget import ContextLimitError, inspection_context, request_budget
from deployment import Github
from providers import RemoteError
from service import Assistant
from store import Store, DEFAULTS, BudgetError, fingerprint


class ContextBranchTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.store = Store(Path(self.temp.name)/'db', 'x'*40)
        self.app = Assistant(self.store)
        self.addCleanup(self.app.pool.shutdown)
        self.user = dict(id='u', username='alice', admin=False)
        self.core = Mock(user=self.user)
        self.session = dict(id='s', owner='u', messages=[], inspections={})
        self.store.put('session', 's', self.session, 'u')
        self.cfg = DEFAULTS | dict(enabled=True, model='test', task_limit=1000000, default_limit=10000000)
        self.store.save_config(self.cfg)

    def test_context_setting_is_validated_and_old_config_gets_default(self):
        old = dict(self.cfg); old.pop('context_limit')
        self.store.save_config(old)
        self.assertEqual(self.store.config()['context_limit'], 200000)
        self.assertEqual(self.app.config_input({'context_limit':350000})['context_limit'], 350000)
        for invalid in (True, 31999, 1000001, '300000'):
            with self.assertRaisesRegex(ValueError, 'context_limit'):
                self.app.config_input({'context_limit':invalid})

    def test_context_increase_takes_effect_without_consuming_failed_reservation(self):
        history = [{'role':'user', 'content':'x'*220000}]
        with patch('service.providers.call', return_value=('OK', [], dict(input=10, output=5))) as provider:
            with self.assertRaisesRegex(ContextLimitError, '200,000'):
                self.app.model(self.user, 'task', self.cfg, 'system', history, [])
            provider.assert_not_called()
            self.assertEqual(self.store.usage(self.user)['reserved'], 0)
            self.store.save_config(self.app.config_input({'context_limit':300000}))
            self.assertEqual(self.app.model(self.user, 'task', self.store.config(True), 'system', history, []), ('OK', []))
            provider.assert_called_once()
            self.store.save_config(self.app.config_input({'task_limit':1000}))
            with self.assertRaises(BudgetError) as error:
                self.app.model(self.user, 'task2', self.cfg, 'system', history, [])
            self.assertNotIsInstance(error.exception, ContextLimitError)
            self.assertEqual(provider.call_count, 1)

    def save_limits(self, **limits):
        # Exercise the same config endpoint as the settings form with an already
        # tested model; no real provider credentials or calls are needed.
        cfg=self.store.config(True) | dict(api_key='test-key')
        cfg['tested']=fingerprint({key:cfg[key] for key in ('provider','model','api_key')})
        self.store.save_config(cfg)
        admin=Mock(user=self.user | {'admin':True})
        result=self.app.handle(admin,'POST','admin/config',limits)
        for key,value in limits.items(): self.assertEqual(result[key],value)
        return admin

    def test_saved_monthly_limit_is_the_boundary_and_changes_preserve_usage(self):
        self.save_limits(default_limit=2000000,task_limit=1000000)
        cfg=self.store.config(True)
        for task in ('one','two'):
            id=self.store.reserve(self.user,task,cfg,600000)
            self.store.settle(id,{'input':600000,'output':0},{})
        # Cross the former 1M default, but stop at the exact saved 2M boundary.
        id=self.store.reserve(self.user,'three',cfg,800000)
        with self.assertRaisesRegex(BudgetError,'Monthly'):
            self.store.reserve(self.user,'four',cfg,1)
        self.save_limits(default_limit=2200000)
        self.assertEqual(self.store.usage(self.user)['remaining'],200000)
        self.store.reserve(self.user,'four',cfg,200000)
        self.assertEqual(self.store.usage(self.user)['remaining'],0)
        self.assertEqual(self.store.usage(self.user)['used'],1200000)

    def test_saved_task_boundary_refreshes_even_with_stale_call_configuration(self):
        self.save_limits(task_limit=1000)
        with patch('service.providers.call',return_value=('OK',[],dict(input=900,output=0))) as provider:
            with self.assertRaisesRegex(BudgetError,'task reached'):
                self.app.model(self.user,'same-task',self.cfg,'',[],[])
            provider.assert_not_called()
            self.save_limits(task_limit=7000)
            self.app.model(self.user,'same-task',self.cfg,'',[],[])
            with self.assertRaisesRegex(BudgetError,'task reached'):
                self.app.model(self.user,'same-task',self.cfg,'',[],[])
            self.save_limits(task_limit=8000)
            self.app.model(self.user,'same-task',self.cfg,'',[],[])
            self.assertEqual(provider.call_count,2)

    def test_custom_user_allowance_is_explicit_and_can_return_to_default(self):
        admin=self.save_limits(default_limit=2000000)
        admin.api.return_value=[{'id':'u','username':'alice'}]
        self.store.put('policy','u',{'limit':500,'threshold':10},'u')
        self.assertEqual(self.store.usage(self.user)['limit_source'],'user')
        self.assertEqual(self.store.usage(self.user)['limit'],500)
        self.app.handle(admin,'POST','admin/users/u',{'use_default':True,'enabled':True})
        self.assertEqual(self.store.usage(self.user)['limit_source'],'default')
        self.assertEqual(self.store.usage(self.user)['limit'],2000000)
        self.assertEqual(self.store.usage(self.user)['threshold'],10)
        self.save_limits(default_limit=3000000)
        self.assertEqual(self.store.usage(self.user)['limit'],3000000)

    def test_large_inspection_is_bounded_without_losing_retained_evidence(self):
        source = dict(paths=[f'apps/app{i}/file.php' for i in range(15079)],
            symlinks=[dict(path=f'links/{i}', status='uninspected', evidence='x'*2000) for i in range(116)],
            script_blockers=['blocker '*100 for i in range(116)])
        original = json.dumps(source)
        view = inspection_context(source)
        self.assertEqual(json.dumps(source), original)
        self.assertEqual(view['paths_count'], 15079)
        self.assertEqual(view['symlink_summary'], dict(total=116, statuses={'uninspected':116}, omitted=104))
        self.assertEqual(len(view['symlinks']), 12)
        self.assertNotIn('evidence', view['symlinks'][0])
        self.assertLess(request_budget(json.dumps(view), [], [], 8192), 40000)
        self.assertIn('not verified safe', view['evidence_note'])

    def test_card_requires_confirmation_and_validates_exact_branch_before_inspection(self):
        gh = Mock(repo='owner/repo')
        gh.branches.return_value = dict(default_branch='master', branches=['master','deploy-35.0.3'], has_more=False)
        gh.branch_head.return_value = 'a'*40
        gh.inspect.return_value = dict(commit='a'*40, paths=['compose.yaml'])
        with patch.object(self.app, 'github', return_value=(gh, {'account':'', 'config':None})):
            result = self.app.run_tool(self.core, self.session, 'inspect_repository', {'repo':'owner/repo'})
            card = self.store.get('branch_selection', result['branch_selection'])
            self.assertEqual(card['requested_branch'], 'master')
            gh.inspect.assert_not_called()
            self.app.event('s', 'user', 'yes use main')
            again = self.app.run_tool(self.core, self.session, 'inspect_repository', {'repo':'owner/repo'})
            self.assertEqual(again, result)
            gh.inspect.assert_not_called()
            with patch.object(gh, 'branch_head', side_effect=ValueError('Branch not available')):
                with self.assertRaisesRegex(ValueError, 'Branch not available'):
                    self.app.confirm_branch_selection(self.core, card['id'], {'branch':'main'})
            self.assertEqual(self.store.get('branch_selection', card['id'])['status'], 'pending')
            self.app.confirm_branch_selection(self.core, card['id'], {'branch':'deploy-35.0.3'})
            gh.branch_head.assert_called_with('deploy-35.0.3')
            # Repeated pre-confirmation model arguments must not create a loop.
            self.app.run_tool(self.core, self.session, 'inspect_repository', {'repo':'owner/repo','branch':'deploy-35.0.3','reselect':True})
            gh.inspect.assert_called_once_with('a'*40)
            self.assertEqual(self.store.get('branch_selection',card['id'])['status'],'confirmed')
            self.assertTrue(self.store.get('branch_selection',card['id'])['inspected'])
            self.core.api.assert_not_called()

    def test_branch_confirmation_is_owned_and_rejects_changed_settings(self):
        gh = Mock(repo='owner/repo')
        gh.branches.return_value = dict(default_branch='main', branches=['main'], has_more=False)
        context = {'account':'', 'config':{'branch':'main', 'commit':'pinned'}}
        with patch.object(self.app, 'github', return_value=(gh, context)):
            review = self.app.repository_branch(self.core, self.session, gh, context, {'stack':'stack'})
            with self.assertRaises((PermissionError, ValueError)):
                self.app.confirm_branch_selection(Mock(user={'id':'other'}), review['id'], {'branch':'main'})
            context['config']['commit'] = 'changed'
            with self.assertRaisesRegex(ValueError, 'changed'):
                self.app.confirm_branch_selection(self.core, review['id'], {'branch':'main'})
            gh.branch_head.assert_not_called()
            context['config']['commit'] = 'pinned'
            gh.head.return_value = 'b'*40
            result = self.app.confirm_branch_selection(self.core, review['id'], {'branch':'main'})
            gh.head.assert_called_once_with('pinned')
            self.assertEqual(result['commit'], 'b'*40)

    def test_github_branch_errors_are_actionable_and_branch_names_are_encoded(self):
        gh = Github('owner/repo', '')
        with patch.object(gh, 'request', return_value={'commit':{'sha':'a'*40}}) as request:
            self.assertEqual(gh.branch_head('release/35'), 'a'*40)
            request.assert_called_once_with('branches/release%2F35')
        for status in (404,422):
            with patch.object(gh, 'request', side_effect=RemoteError('GitHub failed', status=status)):
                with self.assertRaisesRegex(ValueError, 'create a branch in your fork'):
                    gh.branch_head('v35.0.3')


if __name__ == '__main__':
    unittest.main()
