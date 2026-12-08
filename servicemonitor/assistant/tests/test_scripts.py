"""Contract tests for manual/model preparation; repository contents never execute."""
import copy
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import script_apps as scripts
from deployment import validate_files
from service import Assistant
from store import Store


def config(**kwargs):
    return dict(title='Log report', language='python', mode='command', entry='report.py',
                args=['--input', 'sample.txt', '--output', 'report.txt'],
                inputs=[dict(name='log', label='Log file', kind='file', argument=1)],
                outputs=[dict(label='Download report', argument=3, path='report.txt')],
                no_dependencies=True) | kwargs


class ScriptTests(unittest.TestCase):
    def test_single_command_and_shell_rejection(self):
        c=scripts.parse_command('bash tools/report.sh "value with spaces"')
        self.assertEqual(c['args'], ['value with spaces'])
        for value in ['bash -c whoami', 'python -c pass', 'python a.py && pwd', 'python a.py $(pwd)',
                      'python a.py | cat', 'python a.py > out', 'python ../a.py', 'sh a.sh']:
            with self.subTest(value=value), self.assertRaises(ValueError): scripts.parse_command(value)

    def test_ast_does_not_import_or_execute(self):
        source='raise RuntimeError("must not execute")\ndef report(path: str, count: int = 2):\n    """A report."""\n    return path\n'
        result=scripts.analyze('report.py',source)
        fn=result['functions'][0]
        self.assertTrue(fn['supported'])
        self.assertEqual(fn['inputs'][0]['kind'],'text')  # str is not proof of a file
        self.assertEqual(fn['inputs'][1]['default'],2)

    def test_interactive_and_unsupported_signatures(self):
        self.assertTrue(scripts.analyze('x.py','name=input("Name")')['blockers'])
        self.assertTrue(scripts.analyze('x.sh','read -p "Name" name')['blockers'])
        self.assertFalse(scripts.analyze('x.py','def main(*args): pass')['functions'][0]['supported'])
        self.assertFalse(scripts.analyze('x.py','@cache\ndef main(): pass')['functions'][0]['supported'])
        self.assertTrue(scripts.analyze('x.py','import win32com.client')['blockers'])

    def test_generated_bundle_immutable_and_compose_context(self):
        result=scripts.generate(config(),'a'*40)
        validate_files(result['files'])
        compose=json.loads(next(f['contents'] for f in result['files'] if f['path']==scripts.COMPOSE))
        build=compose['services']['tool']['build']
        self.assertEqual(build['context'],'../..')
        self.assertEqual(build['dockerfile'], scripts.ROOT+'/Dockerfile')
        self.assertNotIn('volumes',compose['services']['tool'])
        self.assertEqual(compose['services']['tool']['environment']['SERVICE_HUB_NOTIFY_TOKEN'], '${SERVICE_HUB_NOTIFY_TOKEN:-}')
        modified=copy.deepcopy(result['files']); modified[1]['contents']+='\nprint("changed")'
        with self.assertRaises(ValueError): validate_files(modified)
        with self.assertRaises(ValueError): validate_files(result['files'][1:])

    def test_generation_is_deterministic_and_source_pinned(self):
        first=scripts.generate(config(),'b'*40)
        self.assertEqual(first,scripts.generate(first['config'],'b'*40))
        self.assertNotEqual(first['fingerprint'],scripts.generate(config(),'c'*40)['fingerprint'])

    def test_input_output_and_dependencies_validation(self):
        for c in [config(no_dependencies=False), config(entry='../x.py'), config(system_packages=['jq;curl']),
                  config(outputs=[dict(label='Report',argument=1,path='report.txt')]),
                  config(outputs=[dict(label='Report',path='../secret')]), config(timeout=0),
                  config(inputs=[dict(name='a',label='A',kind='choice',argument=1,choices=[])]),
                  config(language='bash',mode='function',entry='a.sh',function='main')]:
            with self.subTest(config=c), self.assertRaises(ValueError): scripts.validate(c)

    def test_legacy_normalization_and_multi_tool_allowlist(self):
        c=scripts.validate(config())
        self.assertEqual(c['default_tool'],'main')
        self.assertEqual(c['tools'][0]['entry'],'report.py')
        self.assertNotIn('entry',c)
        self.assertEqual(c,scripts.validate(c))
        second={**c['tools'][0],'id':'bash','title':'Bash report','entry':'report.sh','language':'bash'}
        c['tools'].append(second)
        c['default_tool']='bash'
        validate_files(scripts.generate(c)['files'])
        for patcher in [lambda v: v.update(default_tool='missing'),
                        lambda v: v['tools'][1].update(id='main'),
                        lambda v: v['tools'][1].update(title='Log report'),
                        lambda v: v['tools'][1].update(enabled=False),
                        lambda v: v['tools'][1].update(port=9000),
                        lambda v: v.update(entry='unreviewed.py')]:
            bad=copy.deepcopy(c); patcher(bad)
            with self.assertRaises(ValueError): scripts.validate(bad)

    def test_ai_requires_human_feature_selection_and_exact_entries(self):
        with tempfile.TemporaryDirectory() as directory:
            store=Store(Path(directory)/'test.sqlite','a'*40); app=Assistant(store)
            core=Mock(); core.user={'id':'user','admin':False}
            inspection=dict(id='inspection',repo='owner/repo',branch='main',commit='a'*40,stack='',account='',paths=['report.py','helper.py'])
            session=dict(id='session',owner='user',messages=[],inspections={'inspection':inspection})
            store.put('session','session',session,'user')
            c=scripts.validate(config())
            with self.assertRaisesRegex(ValueError,'select_script_tools'): app.require_script_selection(session,inspection,c)
            candidate={k:c['tools'][0][k] for k in ('id','title','description','language','mode','entry','function')}
            gh=Mock(); gh.file.return_value='print("hello")'
            with patch.object(app,'github',return_value=(gh,{})):
                proposed=app.run_tool(core,session,'select_script_tools',dict(inspection='inspection',candidates=[candidate]))
            id=proposed['script_selection']
            with self.assertRaisesRegex(ValueError,'confirm'): app.require_script_selection(session,inspection,c)
            other=Mock(); other.user={'id':'other','admin':False}
            with self.assertRaises(PermissionError): app.confirm_script_selection(other,id,dict(selected=['main'],default_tool='main'))
            for selected,default in [([],''),(['fake'],'fake'),(['main'],'fake')]:
                with self.assertRaises(ValueError): app.confirm_script_selection(core,id,dict(selected=selected,default_tool=default))
            app.confirm_script_selection(core,id,dict(selected=['main'],default_tool='main'))
            app.require_script_selection(session,inspection,c)
            with self.assertRaises(ValueError): app.confirm_script_selection(core,id,dict(selected=['main'],default_tool='main'))
            changed=copy.deepcopy(c); changed['tools'][0]['entry']='helper.py'
            with self.assertRaisesRegex(ValueError,'exactly'): app.require_script_selection(session,inspection,changed)
            changed=copy.deepcopy(c); changed['tools'].append({**changed['tools'][0],'id':'helper','title':'Helper'})
            with self.assertRaisesRegex(ValueError,'exactly'): app.require_script_selection(session,inspection,changed)
            with self.assertRaises(ValueError): app.require_script_selection(session,{**inspection,'commit':'b'*40},c)
            # Repeated preparation reuses the confirmation; an explicit reselect revokes it.
            with patch.object(app,'github',return_value=(gh,{})):
                reused=app.run_tool(core,session,'select_script_tools',dict(inspection='inspection',candidates=[candidate]))
            self.assertTrue(reused['selection_confirmed'])
            app.require_script_selection(session,inspection,c)
            with patch.object(app,'github',return_value=(gh,{})):
                app.run_tool(core,session,'select_script_tools',dict(inspection='inspection',candidates=[candidate],reselect=True))
            with self.assertRaises(ValueError): app.require_script_selection(session,inspection,c)
            core.api.assert_not_called()

    def test_recovery_points_to_actual_setting_and_keeps_confirmed_choice(self):
        with tempfile.TemporaryDirectory() as directory:
            store=Store(Path(directory)/'test.sqlite','a'*40); app=Assistant(store)
            session=dict(id='s',owner='u',messages=[],inspections={'i':dict(repo='owner/repo',branch='main',commit='a'*40)},script_selection='r')
            store.put('session','s',session,'u')
            store.put('script_selection','r',dict(id='r',owner='u',session='s',status='confirmed',inspection='i',selected=['main'],default_tool='main',candidates=[dict(id='main',title='Report',entry='report.py',mode='command',function='')]),'u')
            issues=[dict(tool='create_deployment',error='Tool main: outputs[].path is required for command downloads.')]
            app.record_recovery('s',issues)
            current=store.get('session','s'); r=current['messages'][-1]['recovery']
            self.assertTrue(r['feature_selection_saved'])
            self.assertIn('Script Web App',r['location'])
            self.assertIn('summary.json',r['checks'][0])
            self.assertIn('file-output contract',r['prompt'])
            self.assertIn('README entry table',r['prompt'])
            self.assertIn('stdin closed',r['prompt'])
            for platform_instruction in ('Deploy Monitor', 'Continue repair', 'Pull & retry', 'outputs[].path', 'Settings', 'select_script_tools'):
                self.assertNotIn(platform_instruction,r['prompt'])
            self.assertIn('report.py',r['prompt'])
            self.assertEqual(store.get('script_selection','r')['status'],'confirmed')
            self.assertNotIn('arguments',current['repair_context'])
            app.event('s','progress','Choose a repository file using a relative path without spaces.')
            app.event('s','assistant','The automatic repair limit was reached. Review the retained draft and logs, or copy the deployment prompt for your development AI.')
            public=app.public_session(store.get('session','s'))
            self.assertEqual(public['messages'][-1]['kind'],'recovery')
            self.assertIn('Entry:',public['messages'][-1]['recovery']['checks'][0])

    def test_reinspection_reuses_only_the_same_pinned_source(self):
        with tempfile.TemporaryDirectory() as directory:
            store=Store(Path(directory)/'test.sqlite','a'*40); app=Assistant(store)
            core=Mock(); core.user={'id':'u','admin':False}
            session=dict(id='s',owner='u',messages=[],inspections={})
            store.put('session','s',session,'u')
            gh=Mock(); gh.repo='owner/repo'; gh.inspect.return_value=dict(commit='a'*40,paths=['report.py'])
            gh.branches.return_value=dict(default_branch='master',branches=['master'],has_more=False)
            gh.branch_head.return_value='a'*40
            with patch.object(app,'github',return_value=(gh,{'account':'','config':None})):
                card=app.run_tool(core,session,'inspect_repository',{'repo':'owner/repo'})
                gh.inspect.assert_not_called()
                app.confirm_branch_selection(core,card['branch_selection'],{'branch':'master'})
                first=app.run_tool(core,session,'inspect_repository',{'repo':'owner/repo'})
                second=app.run_tool(core,session,'inspect_repository',{'repo':'owner/repo'})
                self.assertEqual(first['inspection'],second['inspection'])
                gh.inspect.return_value=dict(commit='b'*40,paths=['report.py'])
                gh.branch_head.return_value='b'*40
                card=app.run_tool(core,session,'inspect_repository',{'repo':'owner/repo','reselect':True})
                app.confirm_branch_selection(core,card['branch_selection'],{'branch':'master'})
                third=app.run_tool(core,session,'inspect_repository',{'repo':'owner/repo'})
                self.assertNotEqual(first['inspection'],third['inspection'])

    def test_manual_setup_does_not_require_ai_or_budget(self):
        with tempfile.TemporaryDirectory() as directory:
            store=Store(Path(directory)/'test.sqlite','a'*40)
            store.save_config(store.config(private=True) | {'enabled':False})
            app=Assistant(store)
            core=Mock(); core.user={'id':'user','admin':False}
            with patch.object(app,'model',side_effect=AssertionError('Model must not run')):
                value=app.handle(core,'POST','scripts/command',{'command':'bash task.sh'})
                self.assertEqual(value['language'],'bash')
                core.context.return_value={'account':'','config':None,'token':''}
                source=dict(repo='owner/repo',commit='a'*40,paths=['report.py'],truncated=False)
                with patch('service.Github') as github:
                    github.return_value.repo='owner/repo'
                    github.return_value.inspect.return_value=source
                    github.return_value.file.return_value='print("hello")'
                    inspected=app.handle(core,'POST','scripts/inspect',{'repo':'owner/repo'})
                    result=app.handle(core,'POST','scripts/prepare',{'inspection':inspected['inspection'],'config':config()})
                    self.assertEqual(result['commit'],'a'*40)
                    source['script_blockers']=['Symbolic links need an author change.']
                    blocked=app.handle(core,'POST','scripts/inspect',{'repo':'owner/repo'})
                    self.assertTrue(blocked['blockers'])
                    with self.assertRaisesRegex(ValueError,'Symbolic links'):
                        app.handle(core,'POST','scripts/prepare',{'inspection':blocked['inspection'],'config':config()})
                    core.api.assert_not_called()  # preparation never writes or deploys
                    other=Mock(); other.user={'id':'other','admin':False}
                    with self.assertRaises(PermissionError):
                        app.handle(other,'POST','scripts/prepare',{'inspection':inspected['inspection'],'config':config()})


if __name__=='__main__': unittest.main()
