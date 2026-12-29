import json
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch, Mock
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from store import Store, DEFAULTS, fingerprint
from deployment import Github, FALLBACK_PROMPT, repo_name, validate_files, safe_path, redact
from providers import normalize_usage, initial_history, append_results, call
from service import Assistant, Core, resource_id, merge_file_settings

USER={'id':'u1','username':'alice','admin':False}
FILES=[{'path':'Dockerfile','contents':'FROM nginx:alpine\nCOPY index.html /usr/share/nginx/html/index.html\n'},
       {'path':'compose.yaml','contents':'services:\n  web:\n    build: .\n    ports: ["18080:80"]\n'}]

class StoreTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(); self.store=Store(Path(self.temp.name)/'db','x'*40)
        self.cfg=DEFAULTS|dict(enabled=True,model='test',api_key='private-api-key',default_limit=1000,task_limit=1000)
        self.store.save_config(self.cfg)
    def tearDown(self): self.temp.cleanup()
    def test_key_is_encrypted_and_not_returned(self):
        self.assertNotIn('api_key',self.store.config())
        self.assertEqual(self.store.config(True)['api_key'],'private-api-key')
        self.assertNotIn(b'private-api-key',Path(self.store.path).read_bytes())
    def test_atomic_concurrent_reservations(self):
        successes=[]
        def reserve():
            try: successes.append(self.store.reserve(USER,str(time.time_ns()),self.cfg,600))
            except ValueError: pass
        threads=[threading.Thread(target=reserve) for _ in range(8)]
        for t in threads:t.start()
        for t in threads:t.join()
        self.assertEqual(len(successes),1)
        self.assertEqual(self.store.usage(USER)['remaining'],400)
    def test_unknown_usage_keeps_reservation(self):
        id=self.store.reserve(USER,'t',self.cfg,700);self.store.uncertain(id)
        self.assertEqual(self.store.usage(USER)['reserved'],700)
        with self.assertRaises(ValueError): self.store.reserve(USER,'next',self.cfg,400)
    def test_settlement_does_not_double_count_or_change_history(self):
        id=self.store.reserve(USER,'t',self.cfg,700)
        usage=dict(input=100,output=50,cached=20,cache_write=0,reasoning=30)
        rates=dict(input_rate=1,output_rate=2,cached_rate=.5,cache_write_rate=None)
        self.store.settle(id,usage,rates)
        self.store.settle(id,usage|{'input':999},rates)
        u=self.store.usage(USER)
        self.assertEqual(u['used'],150);self.assertEqual(u['reserved'],0)
        self.assertAlmostEqual(u['cost'],.00019)
    def test_unpriced_is_not_free(self):
        id=self.store.reserve(USER,'t',self.cfg,700)
        self.store.settle(id,dict(input=5,output=3),{})
        row=self.store.report()['users'][0]
        self.assertIsNone(row['cost']);self.assertEqual(row['unpriced_calls'],1)
    def test_task_report_separates_tests_debug_and_unknown_reservations(self):
        self.store.put('task','debug1',dict(kind='debug',status='needs_input',error='private detail'),'u1')
        for task in ['debug1','debug1','test-probe']:
            id=self.store.reserve(USER,task,self.cfg,100)
            self.store.settle(id,dict(input=20,output=10),{})
        id=self.store.reserve(USER,'debug1',self.cfg,100); self.store.uncertain(id)
        report=self.store.report()
        rows={r['task']:r for r in report['task_usage']}
        self.assertEqual((rows['debug1']['calls'],rows['debug1']['tokens'],rows['debug1']['reserved']),(3,60,100))
        self.assertEqual(rows['debug1']['kind'],'debug')
        self.assertEqual(rows['debug1']['status'],'needs_input')
        self.assertEqual(rows['test-probe']['kind'],'connection_test')
        self.assertNotIn('private detail',json.dumps(report))
        self.assertEqual(self.store.report('1999-01')['task_usage'],[])
    def test_monthly_and_task_caps_apply(self):
        cfg=self.cfg|dict(task_limit=100)
        with self.assertRaises(ValueError): self.store.reserve(USER,'t',cfg,101)
        self.store.put('policy','u1',dict(enabled=False,limit=1000))
        with self.assertRaises(ValueError):self.store.reserve(USER,'t',self.cfg,1)
    def test_confirmation_is_single_use_and_owned(self):
        a=dict(id='a',owner='u1',status='pending',expires=time.time()+60)
        self.store.put('action','a',a,'u1')
        with self.assertRaises(ValueError):self.store.claim_action('a','u2')
        self.assertEqual(self.store.claim_action('a','u1')['status'],'running')
        with self.assertRaises(ValueError):self.store.claim_action('a','u1')
    def test_expired_action_cannot_run(self):
        self.store.put('action','a',dict(owner='u1',status='pending',expires=time.time()-1),'u1')
        with self.assertRaises(ValueError):self.store.claim_action('a','u1')

class ProviderTests(unittest.TestCase):
    def test_usage_openai(self):
        u=normalize_usage('openai',dict(usage=dict(input_tokens=100,output_tokens=50,input_tokens_details={'cached_tokens':30},output_tokens_details={'reasoning_tokens':40})))
        self.assertEqual(u['input']+u['output'],150)
    def test_usage_claude(self):
        u=normalize_usage('claude',{'usage':dict(input_tokens=20,cache_read_input_tokens=60,cache_creation_input_tokens=20,output_tokens=50)})
        self.assertEqual(u['input']+u['output'],150)
    def test_usage_gemini(self):
        u=normalize_usage('gemini',{'usageMetadata':dict(promptTokenCount=100,cachedContentTokenCount=20,candidatesTokenCount=15,thoughtsTokenCount=35,totalTokenCount=150)})
        self.assertEqual(u['input']+u['output'],150)
    @patch('providers.request_json')
    def test_openai_native_calls(self,m):
        m.return_value={'output':[{'type':'function_call','call_id':'c','name':'probe','arguments':'{"a":1}'}],'usage':{'input_tokens':10,'output_tokens':5}}
        history=[]; _,calls,u=call(DEFAULTS|dict(provider='openai',api_key='key'),'',history,[])
        self.assertEqual(calls[0]['arguments'],{'a':1})
        append_results('openai',history,[(calls[0],{'ok':True})])
        self.assertEqual(history[-1]['call_id'],'c')
        self.assertFalse(m.call_args.args[1]['store'])
    @patch('providers.request_json')
    def test_claude_native_calls(self,m):
        m.return_value={'content':[{'type':'tool_use','id':'c','name':'probe','input':{'a':1}}],'usage':{'input_tokens':10,'output_tokens':5}}
        history=[]; _,calls,_=call(DEFAULTS|dict(provider='claude',api_key='key'),'',history,[])
        append_results('claude',history,[(calls[0],{'ok':True})])
        self.assertEqual(history[-1]['content'][0]['tool_use_id'],'c')
    @patch('providers.request_json')
    def test_gemini_preserves_signature_and_call_id(self,m):
        content={'role':'model','parts':[{'thoughtSignature':'opaque','functionCall':{'id':'c','name':'probe','args':{'a':1}}}]}
        m.return_value={'candidates':[{'content':content}],'usageMetadata':{'promptTokenCount':10,'candidatesTokenCount':5,'totalTokenCount':15}}
        history=[]; _,calls,_=call(DEFAULTS|dict(provider='gemini',api_key='key'),'',history,[dict(name='probe',description='probe',parameters={'type':'object'})])
        self.assertEqual(history[0],content)
        self.assertIn('parametersJsonSchema',m.call_args.args[1]['tools'][0]['functionDeclarations'][0])
        append_results('gemini',history,[(calls[0],{'ok':True})])
        self.assertEqual(history[-1]['parts'][0]['functionResponse']['id'],'c')

class DeploymentTests(unittest.TestCase):
    def test_source_url_is_fixed_to_github(self):
        self.assertEqual(repo_name('https://github.com/user/repo.git'),'user/repo')
        for repo in ['https://localhost/a/b','https://github.com@evil.com/u/r','https://github.com/u/r?token=x','../repo']:
            with self.assertRaises(ValueError):repo_name(repo)
    def test_path_and_scope_restrictions(self):
        for p in ['/tmp/Dockerfile','../Dockerfile','.git/config','a/../../Dockerfile','a\\b']:
            with self.assertRaises(ValueError):safe_path(p)
        with self.assertRaises(ValueError):validate_files([dict(path='src/app.py',contents='x')])
        self.assertEqual(validate_files(FILES),FILES)
    def test_host_access_is_rejected(self):
        for spec in ['env_file: /etc/passwd','privileged: true','network_mode: host','volumes: ["/var/run/docker.sock:/var/run/docker.sock"]','volumes: [{type: bind, source: /, target: /host}]']:
            with self.assertRaises(ValueError):validate_files([dict(path='compose.yaml',contents='services:\n  web:\n    image: nginx\n    '+spec+'\n')])
    def test_redaction(self):
        value=redact('password=verysecret\nhttps://user:verysecret@host\nghp_123456789012345678901', ['verysecret'])
        self.assertNotIn('verysecret',value);self.assertNotIn('ghp_',value)
    def test_default_prompt_is_available_without_ai(self):
        for text in ['Dockerfile','Default to docker-compose.yml','Preserve any existing configured Compose path','20080','9000–9100','Supabase','production','lockfiles']:
            self.assertIn(text,FALLBACK_PROMPT)
    @patch.object(Github,'request')
    def test_concurrent_branch_update_blocks_commit(self,m):
        m.return_value={'sha':'new'}
        with self.assertRaises(ValueError):Github('owner/repo').commit('main','old',FILES,'prepare')
        self.assertEqual(m.call_count,1)
    @patch.object(Github,'request')
    def test_multi_file_commit_never_force_pushes(self,m):
        m.side_effect=[{'sha':'old'},{'tree':{'sha':'tree'}},{'sha':'tree2'},{'sha':'new'},{}]
        self.assertEqual(Github('owner/repo').commit('main','old',FILES,'prepare'),'new')
        self.assertEqual(m.call_args.args[1],{'sha':'new','force':False})
        self.assertEqual(len(m.call_args_list[2].args[1]['tree']),2)

class ServiceTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.store=Store(Path(self.temp.name)/'db','x'*40);self.assistant=Assistant(self.store)
    def tearDown(self):self.assistant.pool.shutdown(wait=True);self.temp.cleanup()
    def core(self):
        class FakeCore:
            user=USER
        return FakeCore()
    def test_admin_settings_are_rejected_for_non_admin(self):
        with self.assertRaises(PermissionError):self.assistant.handle(self.core(),'POST','admin/config',{'enabled':True})
    def test_saving_disabled_connection_does_not_bypass_probe(self):
        core=Mock(user=USER|{'admin':True})
        body=dict(provider='openai',model='test',api_key='test-key',enabled=False)
        self.assistant.handle(core,'POST','admin/config',body)
        with self.assertRaisesRegex(ValueError,'Test this model'):
            self.assistant.handle(core,'POST','admin/config',body|{'enabled':True})
    def test_user_can_only_change_own_warning(self):
        result=self.assistant.handle(self.core(),'POST','preferences',{'threshold':30,'limit':99999999,'enabled':False,'id':'u2'})
        self.assertEqual(result['threshold'],30);self.assertEqual(result['limit'],1000000);self.assertTrue(result['enabled'])
        self.assertIsNone(self.store.get('policy','u2'))
    def test_other_users_sessions_are_not_readable(self):
        self.store.put('session','private',dict(owner='u2'),'u2')
        with self.assertRaises(PermissionError):self.assistant.handle(self.core(),'GET','sessions/private',{})
    def test_mongo_user_id(self):
        self.assertEqual(resource_id({'_id':{'$oid':'abc'}}),'abc')
    def test_invalid_threshold(self):
        with self.assertRaises(ValueError):self.assistant.handle(self.core(),'POST','preferences',{'threshold':101})
    def test_create_requires_owner_selection_when_two_groups(self):
        core=Mock(user=USER)
        core.access.side_effect=lambda path: [{'id':'server'}] if path=='targets' else {'active':True,'groups':[{'_id':{'$oid':g},'name':g,'create':['Stack']} for g in ('a','b')]}
        with patch.object(self.assistant,'inspection',return_value={}):
            result=self.assistant.run_tool(core,{'id':'s'},'create_deployment',dict(inspection='i',name='demo',server_id='server',compose_path='compose.yaml',files=[]))
        self.assertIn('needs_input',result)
        core.api.assert_not_called()
    def test_repo_write_checks_group_write_permission_at_bridge(self):
        core=Mock(user=USER)
        core.context.side_effect=PermissionError('Group does not grant repository writes')
        with self.assertRaises(PermissionError):self.assistant.github(core,'stack',write=True)
        core.context.assert_called_once_with('stack','',write=True)

    def test_missing_compose_blocks_creation_even_without_drafts(self):
        core=Mock(user=USER)
        session={'id':'s'}
        core.access.side_effect=lambda path: [{'id':'server'}] if path=='targets' else {'active':False,'groups':[]}
        inspection=dict(paths=[],repo='o/r',branch='main',commit='sha',account='')
        with patch.object(self.assistant,'inspection',return_value=inspection):
            with self.assertRaisesRegex(ValueError,'Compose path'):
                self.assistant.run_tool(core,session,'create_deployment',dict(inspection='i',name='demo',server_id='server',compose_path='compose.yaml',files=[]))
        self.assertFalse(any(c.args[0]=='write' for c in core.api.call_args_list))
    def test_file_settings_preserve_overlays_and_other_managed_files(self):
        old=dict(file_paths=['compose.yaml','compose.prod.yaml'],config_files=[dict(path='nginx.conf',requires=['web'])],managed_files=[dict(path='.dockerignore',contents='old')])
        draft=dict(compose_path='compose.yaml',files=FILES)
        config=merge_file_settings(old,draft,'platform')
        self.assertEqual(config['file_paths'],old['file_paths'])
        self.assertIn(old['config_files'][0],config['config_files'])
        self.assertEqual(len(config['managed_files']),3)
        config=merge_file_settings(config,draft,'repo')
        self.assertEqual(config['managed_files'],old['managed_files'])
    def execution_fixture(self):
        self.store.save_config(DEFAULTS|dict(auto_debug=False))
        self.store.put('session','s',dict(id='s',owner='u1',messages=[],inspections={}), 'u1')
        action=dict(id='a',owner='u1',session='s',kind='operation',status='running',snapshot=fingerprint({}),payload=dict(stack='stack',operation='stop'))
        task=self.assistant.new_task(USER,'s','operation')
        core=Mock(user=USER,auth='private-auth')
        return core,action,task
    def test_changed_configuration_blocks_execution(self):
        core,action,task=self.execution_fixture()
        core.api.side_effect=[{},dict(config={'changed':True})]
        with patch('service.Core',return_value=core): self.assistant.execute_action(core,action,task)
        self.assertEqual(action['status'],'failed')
        self.assertFalse(any(c.args[0] in ('write','execute') for c in core.api.call_args_list))
    def test_operation_waits_for_job_completion(self):
        core,action,task=self.execution_fixture()
        core.api.side_effect=[{},dict(config={}),dict(_id={'$oid':'job'}),dict(status='Complete',success=True),[]]
        with patch('service.Core',return_value=core): self.assistant.execute_action(core,action,task)
        self.assertEqual(action['status'],'completed')
        self.assertEqual(action['result']['update_id'],'job')
        self.assertIn('HTTP',action['result']['message'])
    def test_successful_git_commit_is_retained_when_stack_update_fails(self):
        core,action,task=self.execution_fixture()
        draft=dict(id='d',owner='u1',compose_path='compose.yaml',files=FILES)
        self.store.put('draft','d',draft,'u1')
        action.update(kind='files',payload=dict(stack='stack',draft='d',mode='repo',branch='main',commit='old',commit_message='reviewed'))
        core.api.side_effect=[{},dict(config={}),ValueError('write failed')]
        gh=Mock();gh.commit.return_value='new-sha'
        with patch('service.Core',return_value=core),patch.object(self.assistant,'github',return_value=(gh,{})):
            self.assistant.execute_action(core,action,task)
        self.assertEqual(action['status'],'failed')
        self.assertEqual(self.store.get('action','a')['result']['commit'],'new-sha')
        gh.commit.assert_called_once()
    def test_restart_keeps_mutation_unknown(self):
        self.store.put('action','a',dict(id='a',owner='u1',status='running'),'u1')
        second=Assistant(self.store)
        self.assertEqual(self.store.get('action','a')['status'],'unknown');second.pool.shutdown()

if __name__=='__main__':unittest.main()
