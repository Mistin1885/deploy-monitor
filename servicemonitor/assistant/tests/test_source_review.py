import base64
import json
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from deployment import Github, host_mounts, redact, validate_files
from source_review import inspect_links, prepare_repairs, commit_repairs, source_path
from service import Assistant
from store import Store, DEFAULTS, fingerprint

USER = dict(id='u', username='tester', admin=True)
COMPOSE = [dict(path='compose.yaml', contents='services:\n  app:\n    image: nginx:alpine\n    volumes: ["/data/filebrowser:/persist"]\n')]


class SourceTests(unittest.TestCase):
    def source(self, target='fixtures/file.txt'):
        tree = dict(tree=[dict(path='fixtures', type='tree', mode='040000', sha='dir'),
                          dict(path='fixtures/file.txt', type='blob', mode='100644', sha='file'),
                          dict(path='link with spaces', type='blob', mode='120000', sha='link')])
        gh = Mock(spec=Github)
        def request(path, *args):
            if path.startswith('git/blobs/'):
                return dict(size=len(target), content=base64.b64encode(target.encode()).decode())
            if path.startswith('git/trees/'):
                return tree
            if path == 'git/commits/old': return dict(tree=dict(sha='old-tree'))
            if path == 'git/trees': return dict(sha='new-tree')
            if path == 'git/commits': return dict(sha='new-commit')
            return {}
        gh.request.side_effect=request
        gh.head.return_value='old'
        gh.file.return_value='original text\n'
        return gh, tree

    def test_internal_link_is_evidence_not_blocker(self):
        gh, tree=self.source()
        links=inspect_links(gh, tree)
        self.assertEqual(links[0]['status'],'safe')
        self.assertEqual(links[0]['resolved'],'fixtures/file.txt')
        gh.file.assert_not_called()

    def test_broken_external_cyclic_and_metadata_links(self):
        for target, status in [('missing','broken'),('/etc/passwd','external'),('../outside','external'),
                               ('link with spaces','cyclic'),('.git/config','external'),('fixtures/../../secret','external')]:
            gh, tree=self.source(target)
            self.assertEqual(inspect_links(gh,tree)[0]['status'],status,target)

    def test_linked_parent_escape_is_detected(self):
        gh, tree=self.source('../outside')
        tree['tree'].append(dict(path='alias',type='blob',mode='120000',sha='alias'))
        def blobs(path):
            text='link with spaces/file' if path.endswith('alias') else '../outside'
            return dict(size=len(text),content=base64.b64encode(text.encode()).decode())
        gh.request.side_effect=blobs
        self.assertTrue(all(x['status']=='external' for x in inspect_links(gh,tree)))

    def test_truncated_tree_does_not_claim_missing_target(self):
        gh, tree=self.source('missing'); tree['truncated']=True
        self.assertEqual(inspect_links(gh,tree)[0]['status'],'uninspected')

    def test_repairs_are_derived_from_inspected_links_not_model_code(self):
        gh,tree=self.source()
        inspection=dict(commit='old',symlinks=inspect_links(gh,tree))
        change=dict(path='link with spaces',operation='materialize',reason='Tool requires a regular text file')
        result=prepare_repairs(gh,inspection,[change])
        self.assertEqual(result[0]['contents'],'original text\n')
        with self.assertRaises(ValueError): prepare_repairs(gh,inspection,[change|dict(contents='injected')])
        with self.assertRaises(ValueError): prepare_repairs(gh,inspection,[change|dict(path='fixtures/file.txt')])
        with self.assertRaises(ValueError): prepare_repairs(gh,inspection,[change,change])
        with self.assertRaises(ValueError): source_path('../.git/config')

    def test_remove_only_deletes_reviewed_link_and_never_force_pushes(self):
        gh,tree=self.source('missing')
        inspection=dict(commit='old',symlinks=inspect_links(gh,tree))
        changes=prepare_repairs(gh,inspection,[dict(path='link with spaces',operation='remove',reason='Reviewed obsolete fixture')])
        self.assertEqual(commit_repairs(gh,'main','old',changes),'new-commit')
        write=next(c for c in gh.request.call_args_list if c.args[0]=='git/trees')
        self.assertEqual(write.args[1]['tree'],[dict(path='link with spaces',type='blob',mode='120000',sha=None)])
        self.assertEqual(gh.request.call_args.args[1],dict(sha='new-commit',force=False))

    def test_branch_drift_stops_before_writing(self):
        gh,_=self.source();gh.head.return_value='different'
        with self.assertRaisesRegex(ValueError,'changed'):commit_repairs(gh,'main','old',[])
        gh.request.assert_not_called()

    def test_tampered_replacement_is_not_committed(self):
        gh,tree=self.source()
        changes=prepare_repairs(gh,dict(commit='old',symlinks=inspect_links(gh,tree)),
            [dict(path='link with spaces',operation='materialize',reason='Reviewed')])
        changes[0]['contents']='injected'
        with self.assertRaisesRegex(ValueError,'evidence changed'):commit_repairs(gh,'main','old',changes)
        self.assertFalse(any(c.args[0]=='git/trees' for c in gh.request.call_args_list))


class HostReviewTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.store=Store(Path(self.temp.name)/'db','x'*40)
        self.store.save_config(DEFAULTS|dict(auto_debug=False))
        self.app=Assistant(self.store)
        self.store.put('session','s',dict(id='s',owner='u',messages=[],inspections={}), 'u')
        self.core=Mock(user=USER,auth='private')

    def tearDown(self):self.app.pool.shutdown();self.temp.cleanup()

    def action(self, **extra):
        a=dict(id='a',owner='u',session='s',kind='create',status='pending',confirm_text='demo',expires=time.time()+900,
               summary='Create',payload=dict(name='demo',config=dict(managed_files=COMPOSE),host_mounts=host_mounts(COMPOSE)))
        a.update(extra);self.store.put('action','a',a,'u');return a

    def test_drafts_allow_only_explicit_data_directory(self):
        with self.assertRaises(ValueError):validate_files(COMPOSE)
        self.assertEqual(validate_files(COMPOSE,allow_bind_mounts=True),COMPOSE)
        for source in ['/','/etc','/data/../etc','/data','/data/app/../../etc','/data/.git/config','${ROOT}/data','./data','/data/app/docker.sock']:
            file=dict(path='compose.yaml',contents=json.dumps(dict(services=dict(app=dict(image='nginx',volumes=[source+':/persist'])))))
            with self.assertRaises(ValueError,msg=source):validate_files([file],allow_bind_mounts=True)

    def test_long_mounts_capture_read_only_and_reject_driver_options(self):
        data=dict(services=dict(app=dict(image='nginx',volumes=[dict(type='bind',source='/data/app',target='/srv',read_only=True)])))
        files=[dict(path='compose.yaml',contents=json.dumps(data))]
        validate_files(files,allow_bind_mounts=True)
        self.assertEqual(host_mounts(files),[dict(service='app',source='/data/app',target='/srv',read_only=True)])
        data['services']['app']['volumes'][0]['bind']=dict(propagation='rshared')
        with self.assertRaises(ValueError):validate_files([dict(path='compose.yaml',contents=json.dumps(data))],allow_bind_mounts=True)

    def test_missing_or_changed_mount_consent_cannot_claim_action(self):
        self.action()
        for approval in [None,[],[dict(source='/data/other')]]:
            with self.assertRaises(PermissionError):self.app.handle(self.core,'POST','actions/a/confirm',dict(confirm_text='demo',approve_host_mounts=approval))
        self.assertEqual(self.store.get('action','a')['status'],'pending')
        self.core.api.assert_not_called()

    def test_non_admin_cannot_approve_host_access(self):
        a=self.action();self.core.user=USER|dict(admin=False)
        with self.assertRaises(PermissionError):self.app.handle(self.core,'POST','actions/a/confirm',dict(confirm_text='demo',approve_host_mounts=a['payload']['host_mounts']))

    def test_execution_rechecks_revoked_admin_role(self):
        a=self.action(status='running',approved_host_mounts=host_mounts(COMPOSE))
        self.core.user=USER|dict(admin=False);self.core.api.return_value={}
        task=self.app.new_task(USER,'s','operation')
        with patch('service.Core',return_value=self.core):self.app.execute_action(self.core,a,task)
        self.assertEqual(a['status'],'failed')
        self.assertFalse(any(c.args[0]=='write' for c in self.core.api.call_args_list))

    def test_source_repair_needs_explicit_review_and_no_model_approval(self):
        a=self.action(kind='source_repair',payload=dict(repo='o/r',changes=[]))
        with self.assertRaisesRegex(ValueError,'explicitly approve'):
            self.app.handle(self.core,'POST','actions/a/confirm',dict(confirm_text='demo'))
        self.assertEqual(self.store.get('action','a')['status'],'pending')

    def test_source_repair_proposal_is_read_only(self):
        inspection=dict(id='i',repo='o/r',branch='main',commit='old',account='',symlinks=[dict(path='old-link',sha='blob',target='missing',status='broken',resolved='missing')])
        with patch.object(self.app,'inspection',return_value=inspection),patch.object(self.app,'github',return_value=(Mock(),{})):
            result=self.app.run_tool(self.core,dict(id='s'),'propose_source_repair',dict(inspection='i',changes=[dict(path='old-link',operation='remove',reason='Reviewed obsolete fixture')]))
        action=self.store.get('action',result['action_id'])
        self.assertEqual(action['kind'],'source_repair')
        self.assertEqual(action['status'],'pending')
        self.core.api.assert_not_called()

    def test_read_inspected_source_with_spaces_preserves_exact_path(self):
        path='docs/file with spaces.md'
        inspection=dict(id='i',stack='',repo='o/r',account='',commit='old',paths=[path])
        gh=Mock(); gh.file.return_value='source evidence'
        with patch.object(self.app,'inspection',return_value=inspection),patch.object(self.app,'github',return_value=(gh,{})):
            result=self.app.run_tool(self.core,dict(id='s'),'read_repository_file',dict(inspection='i',path=path))
            self.assertEqual(result,dict(path=path,commit='old',contents='source evidence'))
            gh.file.assert_called_once_with(path,'old')
            gh.file.reset_mock()
            for rejected in ['../outside','docs/uninspected.md','.git/config']:
                with self.assertRaises(ValueError):
                    self.app.run_tool(self.core,dict(id='s'),'read_repository_file',dict(inspection='i',path=rejected))
            gh.file.assert_not_called()

    def test_read_only_git_access_cannot_execute_source_repair(self):
        a=self.action(kind='source_repair',status='running',approved_source_changes=True,
            payload=dict(repo='o/r',branch='main',commit='old',changes=[]))
        self.core.api.return_value={}
        task=self.app.new_task(USER,'s','operation')
        with patch('service.Core',return_value=self.core),patch.object(self.app,'github',side_effect=PermissionError('Contents write denied')),patch('service.commit_repairs') as commit:
            self.app.execute_action(self.core,a,task)
        self.assertEqual(a['status'],'failed');commit.assert_not_called()
        self.assertFalse(any(c.args[0]=='write' for c in self.core.api.call_args_list))

    def test_successful_source_repair_does_not_repin_or_deploy(self):
        a=self.action(kind='source_repair',status='running',approved_source_changes=True,
            payload=dict(repo='o/r',branch='main',commit='old',changes=[]))
        self.core.api.return_value={};gh=Mock(repo='o/r')
        task=self.app.new_task(USER,'s','operation')
        with patch('service.Core',return_value=self.core),patch.object(self.app,'github',return_value=(gh,{})),patch('service.commit_repairs',return_value='new-sha'):
            self.app.execute_action(self.core,a,task)
        self.assertEqual(a['status'],'completed');self.assertEqual(a['result']['commit'],'new-sha')
        self.assertFalse(any(c.args[0] in ('write','execute') for c in self.core.api.call_args_list))

    def test_refresh_expired_review_is_not_execution_and_drops_consent(self):
        self.action(expires=time.time()-1,approved_host_mounts=host_mounts(COMPOSE))
        result=self.app.handle(self.core,'POST','actions/a/refresh',{})
        fresh=self.store.get('action',result['action_id'])
        self.assertEqual(fresh['status'],'pending')
        self.assertNotIn('approved_host_mounts',fresh)
        self.assertEqual(self.store.get('action','a')['status'],'superseded')
        self.core.api.assert_not_called()

    def test_refresh_rejects_configuration_drift(self):
        self.action(expires=time.time()-1,payload=dict(stack='stack'),snapshot=fingerprint({}))
        self.core.api.return_value=dict(config=dict(changed=True))
        with self.assertRaisesRegex(ValueError,'changed'):self.app.handle(self.core,'POST','actions/a/refresh',{})

    def test_generated_bootstrap_password_is_redacted_before_model(self):
        text='Generated initial admin password for user "admin" (set auth.methods.password.adminPassword in config to override): secret-initial-value'
        self.assertNotIn('secret-initial-value',redact(text))


if __name__=='__main__':unittest.main()
