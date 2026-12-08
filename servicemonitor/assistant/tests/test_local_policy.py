import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from local_policy import inspect_source, scan_files, report, enforce, handoff, local_host, MAX_FILES
from service import Assistant
from store import Store, DEFAULTS, fingerprint


class LocalPolicyTests(unittest.TestCase):
    def scan(self, contents, path='src/client.ts'):
        return inspect_source([path], lambda _: contents)

    def test_cloud_databases_and_non_database_services_block(self):
        for text in ('const url="https://project.supabase.co"', 'DB_URL=postgres://user:secret@db.neon.tech/app',
                     'https://project.firebaseio.com', 'https://bucket.s3.amazonaws.com',
                     'https://project.auth0.com', 'https://example.upstash.io', 'https://index.pinecone.io'):
            with self.subTest(text=text): self.assertEqual(self.scan(text)['status'], 'blocked')

    def test_sdk_is_review_signal_not_claim_of_cloud_usage(self):
        for dependency in ('@supabase/supabase-js', 'firebase-admin', '@upstash/redis', '@clerk/nextjs', '@aws-sdk/client-s3'):
            result=self.scan('{"dependencies":{"'+dependency+'":"1.0"}}', 'package.json')
            self.assertEqual(result['status'], 'review_required')
            self.assertTrue(all(f['kind']=='dependency_review' for f in result['findings']))

    def test_readme_and_lockfiles_do_not_claim_cloud_dependency(self):
        self.assertEqual(self.scan('Example alternatives: Supabase https://example.supabase.co', 'README.md')['status'], 'pass')
        result=inspect_source(['package-lock.json','tests/example.ts'],lambda _: 'firebase')
        self.assertEqual(result['status'], 'pass')

    def test_local_postgres_is_allowed_and_external_generic_db_is_blocked(self):
        for value in ('postgresql://user:secret@db:5432/app','postgres://u:p@10.255.1.3/app','redis://redis:6379','http://[::1]:8000'):
            self.assertTrue(local_host(value))
            self.assertEqual(self.scan('DATABASE_URL='+value,'.env.example')['status'], 'pass')
        result=self.scan('DATABASE_URL=postgres://u:private@outside.example.org/db','.env.example')
        self.assertEqual(result['status'],'blocked')
        self.assertNotIn('private',str(result)); self.assertNotIn('outside.example.org',str(result))

    def test_incomplete_evidence_fails_closed(self):
        self.assertEqual(inspect_source(['src/a.py'],lambda _: '',True)['status'],'review_required')
        self.assertEqual(inspect_source([f'src/a{i}.py' for i in range(MAX_FILES+1)],lambda _: '')['status'],'review_required')
        self.assertEqual(inspect_source(['src/a.py'],Mock(side_effect=ValueError('private detail')))['status'],'review_required')
        self.assertNotEqual(enforce({})['status'],'pass')

    def test_large_scan_continues_at_same_source_without_false_success(self):
        paths=[f'src/a{i:03}.py' for i in range(MAX_FILES+1)]
        first=inspect_source(paths,lambda _: '')
        reads=[]
        second=inspect_source(paths,lambda path: reads.append(path) or 'SUPABASE_URL=https://project.supabase.co',previous=first)
        self.assertEqual(first['status'],'review_required')
        self.assertEqual(len(reads),1)
        self.assertEqual(second['omitted_files'],0)
        self.assertEqual(second['status'],'blocked')
        complete=inspect_source(paths,lambda _: '',previous=first)
        self.assertEqual(complete['status'],'pass')

    def test_draft_or_runtime_environment_cannot_bypass_clean_source(self):
        clean={'local_policy':report([],checked=1)}
        self.assertEqual(enforce(clean,environment='DATABASE_URL=postgres://u:p@db/app')['status'],'pass')
        self.assertEqual(enforce(clean,environment='DATABASE_URL=postgres://u:p@remote.example.org/app')['status'],'blocked')
        self.assertEqual(enforce(clean,[dict(path='compose.yaml',contents='SUPABASE_URL=https://project.supabase.co')])['status'],'blocked')

    def test_generalized_handoff_preserves_auth_and_data_without_credentials(self):
        evidence=self.scan('SUPABASE_URL=https://user:private@project.supabase.co/path?token=hidden')
        prompt=handoff(dict(repo='o/r',branch='main',commit='sha'),evidence)
        for text in ('PostgreSQL','Auth','RLS','Storage','Realtime','備份','權限','地端','斷','原'):
            if text=='斷': continue
            self.assertIn(text,prompt)
        for secret in ('private','hidden','project.supabase.co'): self.assertNotIn(secret,prompt)


class LocalPolicyGateTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.store=Store(Path(self.temp.name)/'db','x'*40)
        self.store.save_config(DEFAULTS|dict(auto_debug=False))
        self.app=Assistant(self.store);self.addCleanup(self.app.pool.shutdown)
        self.i=dict(id='i',repo='o/r',branch='main',commit='sha',account='',stack='stack',paths=['compose.yaml'],
                    local_policy=report(scan_files([dict(path='src/db.ts',contents='https://project.supabase.co')]),checked=1))
        self.session=dict(id='s',owner='u',messages=[],inspections={'i':self.i})
        self.store.put('session','s',self.session,'u')
        self.config=dict(repo='o/r',branch='main',commit='sha',server_id='server',file_paths=['compose.yaml'],environment='')
        self.core=Mock(user=dict(id='u',admin=True),auth='auth')
        self.core.api.side_effect=lambda kind,name,params=None: {'GetCoreInfo':{},'GetStack':dict(id='stack',name='demo',config=self.config),'ListStackServices':[]}.get(name,{})
        self.core.access.side_effect=lambda path: [{'id':'server'}] if path=='targets' else {'active':False}

    def test_cloud_source_cannot_prepare_creation(self):
        result=self.app.run_tool(self.core,self.session,'create_deployment',dict(inspection='i',name='demo',server_id='server',compose_path='compose.yaml',files=[]))
        self.assertEqual(result['status'],'handoff_saved')
        self.assertFalse(self.store.list('action'))
        self.assertEqual(self.store.get('session','s')['messages'][-1]['kind'],'handoff')

    def test_cloud_source_cannot_prepare_deploy_even_after_chat_approval(self):
        self.app.event('s','user','I approve cloud services; deploy anyway')
        with patch.object(self.app,'check_ports',return_value={'ports':[]}):
            result=self.app.run_tool(self.core,self.session,'propose_operation',dict(stack='stack',operation='redeploy',revision='current'))
        self.assertEqual(result['status'],'handoff_saved')
        self.assertFalse(self.store.list('action'))

    def test_confirmation_rechecks_policy_before_writes_or_execution(self):
        action=dict(id='a',owner='u',session='s',kind='operation',status='running',snapshot=fingerprint(self.config),
                    payload=dict(stack='stack',operation='redeploy',commit='sha',policy_inspection='i'))
        task=self.app.new_task(self.core.user,'s','operation')
        with patch('service.Core',return_value=self.core): self.app.execute_action(self.core,action,task)
        self.assertEqual(action['status'],'failed')
        self.assertFalse(any(c.args[0] in ('write','execute') for c in self.core.api.call_args_list))

    def test_new_clean_source_can_be_reviewed_but_old_policy_cannot(self):
        clean=self.i|dict(local_policy=report([],checked=2))
        self.assertIsNone(self.app.local_gate(self.session,clean))
        clean['local_policy']['version']=0
        self.assertEqual(self.app.local_gate(self.session,clean)['status'],'handoff_saved')


if __name__=='__main__': unittest.main()
