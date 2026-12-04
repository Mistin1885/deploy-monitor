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
