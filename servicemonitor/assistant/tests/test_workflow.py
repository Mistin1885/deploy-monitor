"""Real local LangGraph checkpoint/interrupt tests; models and platform are fakes."""
import json
import os
import socket
import sqlite3
import sys
import tempfile
import unittest
from dataclasses import dataclass
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from store import Store, DEFAULTS, BudgetError
from service import Assistant
from context_budget import ContextLimitError
from workflow import Workflow, PrivateSerializer, PrivateSqliteSaver, bounded_blocks, thread_id

USER = dict(id='alice', username='alice', admin=False)


@dataclass
class UnexpectedCheckpointType:
    value: str


class WorkflowTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.store = Store(Path(self.temp.name)/'assistant.sqlite', 'x'*40)
        self.store.save_config(DEFAULTS | dict(enabled=True, provider='openai', model='test', api_key='private-model-key'))
        self.app = Assistant(self.store)
        self.addCleanup(self.app.pool.shutdown)
        self.core = Mock(user=USER, auth='private-bearer-token')
        self.store.put('session', 's', dict(id='s', owner='alice', messages=[], inspections={}), 'alice')
        self.app.event('s', 'user', 'Provide only CSV reports. Keep port 18793.')
        self.core_patch = patch('service.Core', return_value=self.core)
        self.core_patch.start(); self.addCleanup(self.core_patch.stop)
        self.model_inputs = []

    def model(self, answers):
        answers = iter(answers)
        def run(user, task, cfg, system, history, tools):
            self.model_inputs.append((system, json.loads(json.dumps(history))))
            answer = next(answers)
            if isinstance(answer, Exception): raise answer
            text, calls = answer
            for c in calls:
                history.append(dict(type='function_call', call_id=c['id'], name=c['name'], arguments=json.dumps(c['arguments'])))
            if text:
                history.append(dict(role='assistant', content=text))
            return text, calls
        return run

    def run_turn(self, answers):
        task = self.app.new_task(USER, 's', 'chat')
        with patch.object(self.app, 'model', side_effect=self.model(answers)):
            self.app.run_chat(self.core, task)
        return self.store.get('task', task['id'])

    def test_real_interrupt_resume_after_restart_preserves_tool_context(self):
        call = dict(id='choose', name='list_servers', arguments={})
        with patch.object(self.app, 'run_tool', return_value={'script_selection': 'review-1'}) as tool:
            first = self.run_turn([('', [call])])
            self.assertEqual(first['status'], 'needs_input', first)
            self.assertEqual(tool.call_count, 1)
        self.assertEqual(self.store.get('session', 's')['workflow']['phase'], 'waiting_features')
        second_app = Assistant(self.store)
        self.addCleanup(second_app.pool.shutdown)
        self.app = second_app
        self.app.event('s', 'user', 'I reviewed the feature card. Continue preparing settings.')
        with patch.object(self.app, 'run_tool') as tool:
            second = self.run_turn([('Settings can now be reviewed.', [])])
            self.assertEqual(second['status'], 'completed', second)
            tool.assert_not_called()
        history = json.dumps(self.model_inputs[-1][1])
        self.assertIn('review-1', history)
        self.assertIn('CSV reports', self.model_inputs[-1][0])
        self.core.api.assert_not_called()
        files = list(Path(self.temp.name).glob('workflow.sqlite*'))
        self.assertTrue(files)
        for path in files:
            data = path.read_bytes()
            self.assertNotIn(b'CSV reports', data)  # encrypted checkpoints
            self.assertNotIn(b'private-bearer-token', data)
            self.assertNotIn(b'private-model-key', data)

    def test_encrypted_checkpointer_applies_strict_schema_allowlist(self):
        from langgraph.checkpoint.serde.jsonplus import JsonPlusSerializer
        with sqlite3.connect(':memory:') as conn:
            saver = PrivateSqliteSaver(conn, serde=PrivateSerializer(self.store.cipher))
            hardened = saver.with_allowlist([])
            kind, raw = JsonPlusSerializer().dumps_typed(UnexpectedCheckpointType('untrusted'))
            decoded = hardened.serde.loads_typed((kind, self.store.cipher.encrypt(raw)))
            self.assertNotIsInstance(decoded, UnexpectedCheckpointType)
            value = {'plain': ['text', 3, True]}
            self.assertEqual(hardened.serde.loads_typed(hardened.serde.dumps_typed(value)), value)
        with self.assertNoLogs('langgraph.checkpoint.base', level='WARNING'):
            result = self.run_turn([('Saved locally.', [])])
        self.assertEqual(result['status'], 'completed', result)

    def test_model_history_keeps_paired_tool_results_across_turns(self):
        call = dict(id='read', name='list_servers', arguments={})
        with patch.object(self.app, 'run_tool', return_value=[{'id': 'local'}]):
            first = self.run_turn([('', [call]), ('Use the local server.', [])])
        self.assertEqual(first['status'], 'completed', first)
        self.app.event('s', 'user', 'What server did you find?')
        self.assertEqual(self.run_turn([('Local.', [])])['status'], 'completed')
        history = self.model_inputs[-1][1]
        self.assertEqual(sum(m.get('call_id') == 'read' for m in history), 2)
        self.assertEqual(sum(m.get('content') == 'Use the local server.' for m in history), 1)

    def test_handoff_is_a_hard_pause_and_does_not_execute_later_calls(self):
        calls = [dict(id='handoff', name='developer_handoff', arguments={'prompt':'Add a documented CLI entry to task.py and test it.'}),
                 dict(id='unwanted', name='list_servers', arguments={})]
        result = self.run_turn([('', calls)])
        self.assertEqual(result['status'], 'needs_input', result)
        self.assertEqual(self.store.get('session','s')['workflow']['phase'], 'waiting_repository')
        self.core.access.assert_not_called()
        self.assertEqual(sum(m['kind']=='handoff' for m in self.store.get('session','s')['messages']),1)

    def test_budget_and_step_limit_pause_without_live_changes(self):
        result = self.run_turn([BudgetError('Task allowance reached')])
        self.assertEqual(result['status'], 'needs_input', result)
        self.assertEqual(self.store.get('session','s')['workflow']['phase'], 'waiting_budget')
        self.store.save_config(self.store.config(True) | {'max_calls': 1})
        self.app.event('s', 'user', 'Continue checking.')
        with patch.object(self.app,'run_tool',return_value=[]):
            result = self.run_turn([('', [dict(id='read',name='list_servers',arguments={})])])
        self.assertEqual(result['status'], 'needs_input', result)
        self.assertEqual(self.store.get('session','s')['workflow']['phase'], 'waiting_limit')
        self.core.api.assert_not_called()

    def test_context_pause_resumes_existing_checkpoint_with_new_limit(self):
        first = self.run_turn([ContextLimitError('Context budget per call is too small')])
        self.assertEqual(first['status'], 'needs_input')
        self.assertEqual(self.store.get('session','s')['workflow']['phase'], 'waiting_context')
        self.store.save_config(self.store.config(True) | {'context_limit':350000})
        self.app.event('s', 'user', 'Continue with the saved context budget.')
        with patch.object(self.app, 'run_tool') as tool:
            second = self.run_turn([('Continued with the saved request.', [])])
            tool.assert_not_called()
        self.assertEqual(second['status'], 'completed')
        task = self.app.new_task(USER, 's', 'chat')
        self.assertEqual(Workflow(self.app, self.core, task).cfg['context_limit'],350000)
        self.assertIn('CSV reports', self.model_inputs[-1][0])

    def test_branch_review_stops_remaining_calls_and_resumes_without_replay(self):
        calls = [dict(id='inspect',name='inspect_repository',arguments={'repo':'owner/repo'}),
                 dict(id='later',name='list_servers',arguments={})]
        with patch.object(self.app, 'run_tool', return_value={'branch_selection':'branch-1'}) as tool:
            first = self.run_turn([('', calls)])
            self.assertEqual(tool.call_count,1)
        self.assertEqual(first['status'],'needs_input')
        self.assertEqual(self.store.get('session','s')['workflow']['phase'],'waiting_branch')
        self.app.event('s','user','The branch card is confirmed.')
        with patch.object(self.app,'run_tool') as tool:
            second = self.run_turn([('Continue from the confirmed branch.',[])])
            tool.assert_not_called()
        self.assertEqual(second['status'],'completed')
        self.assertIn('branch-1',json.dumps(self.model_inputs[-1][1]))

    def test_tool_failures_reach_repo_repair_limit(self):
        self.store.save_config(self.store.config(True) | {'debug_attempts':0})
        with patch.object(self.app,'run_tool',side_effect=ValueError('No task-level entry')):
            result = self.run_turn([('', [dict(id='read',name='list_servers',arguments={})])])
        self.assertEqual(result['status'], 'needs_input', result)
        self.assertEqual(self.store.get('session','s')['workflow']['phase'], 'waiting_repository')
        self.assertEqual(self.store.get('session','s')['messages'][-1]['kind'], 'recovery')

    def test_original_request_survives_event_window_and_new_commit_refreshes_facts(self):
        self.assertEqual(self.run_turn([('Understood.',[])])['status'],'completed')
        for i in range(205): self.app.event('s','progress',str(i))
        s=self.store.get('session','s')
        s['inspections']={'latest':dict(id='latest',repo='owner/repo',branch='main',commit='b'*40,paths=['main.py'])}
        s['retry_inspection']='latest';self.store.put('session','s',s,'alice')
        self.app.event('s','user','Retry the new commit.')
        self.assertEqual(self.run_turn([('Checked.',[])])['status'],'completed')
        system=self.model_inputs[-1][0]
        self.assertIn('18793',system)
        self.assertIn('b'*40,system)

    def test_disabled_tracing_no_network_and_owner_isolation(self):
        self.assertNotEqual(thread_id('alice','s'), thread_id('bob','s'))
        with patch.dict(os.environ, {'LANGSMITH_TRACING':'true','LANGCHAIN_TRACING_V2':'true'}), \
             patch.object(socket.socket,'connect',side_effect=AssertionError('Unexpected network call')) as network:
            result=self.run_turn([('Local workflow.',[])])
            network.assert_not_called()
        self.assertEqual(result['status'],'completed',result)
        other=Mock(user=dict(id='bob'))
        with self.assertRaises(PermissionError): self.app.start_chat(other,{'session':'s','message':'Continue'})

    def test_provider_switch_rebuilds_protocol_from_saved_messages(self):
        self.assertEqual(self.run_turn([('Initial answer.',[])])['status'],'completed')
        self.store.save_config(self.store.config(True) | {'provider':'claude'})
        self.app.event('s','user','Continue with this provider.')
        self.assertEqual(self.run_turn([('Next answer.',[])])['status'],'completed')
        self.assertFalse(any(m.get('role')=='system' for m in self.model_inputs[-1][1]))
        self.assertIn('Initial answer.',json.dumps(self.model_inputs[-1][1]))

    def test_trimming_keeps_whole_exchange(self):
        exchange=[dict(type='function_call',call_id='a'),dict(type='function_call_output',call_id='a',output='data')]
        trimmed=bounded_blocks([[{'role':'user','content':'x'*1000}],exchange],200)
        self.assertEqual(trimmed,[exchange])

    def test_failed_node_resume_does_not_replay_old_tool_calls(self):
        call=dict(id='uncertain',name='list_servers',arguments={})
        with patch.object(self.app,'run_tool',side_effect=RuntimeError('process stopped')) as tool:
            failed=self.run_turn([('',[call])])
        self.assertEqual(failed['status'],'failed',failed)
        self.app.event('s','user','Inspect saved context and tell me what happened.')
        with patch.object(self.app,'run_tool') as tool:
            resumed=self.run_turn([('The earlier step was interrupted; no live action was confirmed.',[])])
            tool.assert_not_called()
        self.assertEqual(resumed['status'],'completed',resumed)
        history=json.dumps(self.model_inputs[-1][1])
        self.assertNotIn('uncertain',history)
        self.core.api.assert_not_called()

    def test_checkpoint_retention_preserves_current_resume(self):
        for n in range(10):
            self.app.event('s','user',f'Question {n}')
            self.assertEqual(self.run_turn([(f'Answer {n}',[])])['status'],'completed')
        with sqlite3.connect(Path(self.temp.name)/'workflow.sqlite') as db:
            self.assertLessEqual(db.execute('SELECT COUNT(*) FROM checkpoints').fetchone()[0],32)
        self.app.event('s','user','One more question')
        self.assertEqual(self.run_turn([('Still available.',[])])['status'],'completed')

    def test_legacy_migration_retains_first_request_not_resume_message(self):
        s=self.store.get('session','s');s.pop('original_request',None)
        self.store.put('session','s',s,'alice')
        self.app.event('s','user','Continue from the old conversation.')
        result=self.run_turn([('Legacy context imported.',[])])
        self.assertEqual(result['status'],'completed',result)
        self.assertIn('Original user request, retain unless the user changes it: Provide only CSV reports',self.model_inputs[-1][0])
