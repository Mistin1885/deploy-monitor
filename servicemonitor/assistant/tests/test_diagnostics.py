import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from diagnostics import failure_kind, failed_logs, needs_deploy, scan_ports, port_report
from service import Assistant
from store import Store, DEFAULTS, BudgetError

SOURCE='services:\n  web:\n    image: nginx:alpine\n    ports: ["${DEMO_PORT:-18081}:80"]\n'
USER=dict(id='u',username='tester',admin=True)
def stack():
    return dict(id='stack',name='demo',config=dict(repo='o/r',server_id='server',commit='sha',branch='main',file_paths=['compose.yaml'],environment='',port_overrides=[]),info=dict(remote_contents=[dict(path='compose.yaml',contents=SOURCE)]))
def container(port=18081,id='other'):
    return dict(id=id,name=id,state='running',ports=[{'PublicPort':port,'PrivatePort':80,'Type':'tcp','IP':'0.0.0.0'}])

class DiagnosticsTests(unittest.TestCase):
    def test_first_deploy_is_not_start(self):
        self.assertTrue(needs_deploy([]))
        self.assertTrue(needs_deploy([dict(service='web',container=None)]))
        self.assertFalse(needs_deploy([dict(container=container())]))
    def test_evidence_classification_does_not_invent_port_conflicts(self):
        self.assertEqual(failure_kind('Docker release operation failed (image)'),'image')
        self.assertEqual(failure_kind('Bind for 0.0.0.0:18081 failed: port is already allocated'),'port_conflict')
        self.assertEqual(failure_kind('invalid hostPort: abc'),'port_settings')
        self.assertEqual(failure_kind('no container found for project'),'no_containers')
    def test_only_failed_log_stage_is_forwarded(self):
        text=failed_logs(dict(logs=[dict(success=True,stage='Compose Config',stdout='SECRET=secret'),dict(success=False,stage='Compose Up',stderr='port is already allocated')]))
        self.assertNotIn('SECRET',text);self.assertIn('Compose Up',text)
    def test_scan_environment_and_override(self):
        s=stack();s['config']['environment']='DEMO_PORT=19000'
        self.assertEqual(scan_ports(s)[0][0]['published'],19000)
        s['config']['port_overrides']=[dict(service='web',target=80,protocol='tcp',published=20000)]
        self.assertEqual(scan_ports(s)[0][0]['published'],20000)
    def test_known_conflict_suggests_different_unclaimed_ports(self):
        result=port_report(stack(),[],[container(),container(18082,'b')])
        row=result['ports'][0]
        self.assertEqual(row['conflicts'],['other']);self.assertEqual(row['suggestions'],[18083,18084,18085])
        self.assertEqual(row['target'],80)
    def test_own_running_container_is_not_a_conflict(self):
        c=container();result=port_report(stack(),[dict(container=c)],[c])
        self.assertEqual(result['ports'][0]['conflicts'],[])
    def test_protocols_and_bound_addresses_are_distinct(self):
        s=stack();s['info']['remote_contents'][0]['contents']=SOURCE.replace('${DEMO_PORT:-18081}:80','127.0.0.1:18081:80/udp')
        self.assertEqual(port_report(s,[],[container()])['ports'][0]['conflicts'],[])
    def test_multifile_and_unresolved_input_require_manual_review(self):
        s=stack();s['config']['file_paths'].append('override.yaml')
        self.assertEqual(scan_ports(s)[0],[])
        s=stack();s['info']['remote_contents'][0]['contents']=SOURCE.replace(':-18081','')
        self.assertIn('Unresolved',scan_ports(s)[1][0])
    def test_unknown_inventory_is_not_reported_as_free(self):
        r=port_report(stack(),[],[],False)
        self.assertFalse(r['inventory_available']);self.assertTrue(any('unverified' in w for w in r['warnings']))

class WorkflowTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.store=Store(Path(self.temp.name)/'db','x'*40)
        self.store.save_config(DEFAULTS|dict(enabled=True,auto_debug=False))
        self.assistant=Assistant(self.store)
        from local_policy import report
        self.session=dict(id='s',owner='u',stack='stack',messages=[],inspections={'i':dict(id='i',repo='o/r',branch='main',commit='sha',local_policy=report([],checked=1))})
        self.store.put('session','s',self.session,'u')
        self.resource=stack();self.containers=[];self.services=[]
        self.core=Mock(user=USER,auth='auth')
        def api(kind,name,params=None):
            return {'GetStack':self.resource,'ListStackServices':self.services,'ListContainers':self.containers,'GetCoreInfo':{},'UpdateStack':self.resource}.get(name,{})
        self.core.api.side_effect=api
    def tearDown(self):self.assistant.pool.shutdown();self.temp.cleanup()
    def test_start_without_containers_proposes_deploy_at_current_commit(self):
        result=self.assistant.run_tool(self.core,self.session,'propose_operation',dict(stack='stack',operation='start'))
        action=self.store.get('action',result['action_id'])
        self.assertEqual(action['payload']['operation'],'redeploy');self.assertTrue(action['payload']['initial_deploy'])
        self.assertEqual(action['payload']['commit'],'sha')
        self.assertFalse(any(c.args[0] in ('write','execute') for c in self.core.api.call_args_list))
    def test_start_with_existing_container_stays_start(self):
        c=container();c['ports'][0]['IP']='127.0.0.1'
        self.services=[dict(container=c)]
        r=self.assistant.run_tool(self.core,self.session,'propose_operation',dict(stack='stack',operation='start'))
        self.assertEqual(self.store.get('action',r['action_id'])['payload']['operation'],'start')
    def test_port_conflict_prevents_operation_review(self):
        self.containers=[container()]
        r=self.assistant.run_tool(self.core,self.session,'propose_operation',dict(stack='stack',operation='start'))
        self.assertTrue(r['port_review']);self.assertEqual(self.store.list('action'),[])
    def test_port_change_is_a_review_not_a_write(self):
        r=self.assistant.propose_port(self.core,self.session,dict(stack='stack',service='web',target=80,protocol='tcp',published=18082))
        self.assertEqual(self.store.get('action',r['action_id'])['status'],'pending')
        self.assertFalse(any(c.args[0] in ('write','execute') for c in self.core.api.call_args_list))
    def test_confirmed_port_change_only_updates_override(self):
        self.resource['config']['port_overrides']=[dict(service='metrics',target=9000,protocol='tcp',published=19000)]
        r=self.assistant.propose_port(self.core,self.session,dict(stack='stack',service='web',target=80,protocol='tcp',published=18082))
        action=self.store.claim_action(r['action_id'],'u');task=self.assistant.new_task(USER,'s','operation')
        with patch('service.Core',return_value=self.core):self.assistant.execute_action(self.core,action,task)
        self.assertEqual(action['status'],'completed')
        calls=[c for c in self.core.api.call_args_list if c.args[0]=='write']
        self.assertEqual(len(calls),1)
        config=calls[0].args[2]['config'];self.assertEqual(set(config),{'port_overrides'});self.assertEqual(len(config['port_overrides']),2)
        self.assertFalse(any(c.args[0]=='execute' for c in self.core.api.call_args_list))
    def test_port_taken_after_review_blocks_change(self):
        r=self.assistant.propose_port(self.core,self.session,dict(stack='stack',service='web',target=80,protocol='tcp',published=18082))
        action=self.store.claim_action(r['action_id'],'u');task=self.assistant.new_task(USER,'s','operation');self.containers=[container(18082)]
        with patch('service.Core',return_value=self.core):self.assistant.execute_action(self.core,action,task)
        self.assertEqual(action['status'],'failed')
        self.assertFalse(any(c.args[0] in ('write','execute') for c in self.core.api.call_args_list))
    def test_known_port_error_prepares_suggestions_without_model(self):
        self.containers=[container()]
        with patch.object(self.assistant,'model') as model:
            self.assertTrue(self.assistant.diagnose_failure(self.core,'s','stack',dict(error='port is already allocated')))
            model.assert_not_called()
        self.assertEqual(self.store.get('session','s')['messages'][-1]['kind'],'ports')
    def test_stops_model_loop_as_soon_as_review_is_prepared(self):
        task=self.assistant.new_task(USER,'s','chat')
        call=dict(id='c',name='propose_operation',arguments=dict(stack='stack',operation='start'))
        with patch('service.Core',return_value=self.core),patch.object(self.assistant,'model',return_value=('',[call])) as model:
            self.assistant.run_chat(self.core,task)
        self.assertEqual(model.call_count,1);self.assertEqual(self.store.get('task',task['id'])['status'],'needs_input')
    def test_monthly_and_task_limits_have_different_explanations(self):
        cfg=DEFAULTS|dict(enabled=True,task_limit=1000,default_limit=10000)
        self.store.save_config(cfg)
        with self.assertRaisesRegex(BudgetError,'task reached'):self.store.reserve(USER,'t',cfg,1001)
        self.store.put('policy','u',dict(enabled=True,limit=10))
        with self.assertRaisesRegex(BudgetError,'Monthly'):self.store.reserve(USER,'t',cfg,11)

if __name__=='__main__':unittest.main()

class PortalNetworkTests(unittest.TestCase):
    def test_offline_hub_is_not_a_blocker(self):
        from diagnostics import network_report
        s=stack();s['config'].update(gateway_only=True,hub_notify_services=['web'])
        report=network_report(s,[])
        self.assertEqual(report['blockers'],[])
        self.assertEqual(report['hub_availability'],'not_required_or_probed')
        self.assertEqual(scan_ports(s)[0][0]['host_ip'],'127.0.0.1')
    def test_host_network_is_not_a_localhost_shortcut(self):
        from diagnostics import network_report
        s=stack();s['config']['gateway_only']=True
        s['info']['remote_contents'][0]['contents']='services:\n  web:\n    network_mode: host\n'
        self.assertTrue(network_report(s,[])['blockers'])
    def test_current_exposure_is_not_hidden_by_desired_gateway_setting(self):
        from diagnostics import network_report
        s=stack();s['config']['gateway_only']=True
        self.assertTrue(network_report(s,[dict(service='web',container=container())])['current_direct_exposure'])

class EnforcedNetworkTests(unittest.TestCase):
    def test_reserved_ports_are_not_suggested(self):
        s=stack();s['info']['remote_contents'][0]['contents']=SOURCE.replace('18081','8999')
        self.assertEqual(port_report(s,[],[])['ports'][0]['suggestions'],[9101,9102,9103])
    def test_reserved_host_port_is_a_blocker(self):
        from diagnostics import network_report
        s=stack();s['info']['remote_contents'][0]['contents']=SOURCE.replace('18081','9050')
        self.assertTrue(network_report(s,[])['blockers'])
        s['info']['remote_contents'][0]['contents']=SOURCE.replace(':80',':9050')
        self.assertFalse(network_report(s,[])['blockers'])
    def test_legacy_flag_does_not_disable_policy(self):
        from diagnostics import network_report
        s=stack();s['config']['gateway_only']=False
        self.assertTrue(network_report(s,[])['gateway_only_enforced'])
        self.assertEqual(scan_ports(s)[0][0]['host_ip'],'127.0.0.1')
