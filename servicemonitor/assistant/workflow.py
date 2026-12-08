"""Embedded LangGraph workflow. Checkpoints and traces never leave this host.

Only data enters graph state. Credentials and authenticated clients are closures
of an invocation; actual platform mutations remain in the confirmed executor.
"""
import copy
from contextlib import closing
import hashlib
import json
import os
import sqlite3
from pathlib import Path
from typing import TypedDict

# Enforce local-only orchestration even if tracing variables are inherited.
for key in ('LANGSMITH_TRACING', 'LANGCHAIN_TRACING_V2', 'LANGCHAIN_TRACING'):
    os.environ[key] = 'false'
os.environ['LANGGRAPH_STRICT_MSGPACK'] = 'true'

from langsmith import tracing_context
from langgraph.graph import StateGraph, START, END
from langgraph.types import Command, interrupt
from langgraph.checkpoint.sqlite import SqliteSaver
from langgraph.checkpoint.serde.jsonplus import JsonPlusSerializer

import providers
from deployment import redact
from store import BudgetError
from context_budget import ContextLimitError, inspection_context, request_budget

VERSION = 1
HISTORY_BYTES = 60000


class State(TypedDict, total=False):
    version: int
    owner: str
    session: str
    provider: str
    model: str
    origin: str
    cursor: str
    blocks: list
    pending: list
    calls: list
    facts: dict
    steps: int
    failures: int
    issues: list
    waiting: dict
    status: str


class PrivateSerializer:
    """Encrypt checkpoints with the existing local assistant key."""
    def __init__(self, cipher):
        self.cipher = cipher
        self.serde = JsonPlusSerializer(pickle_fallback=False, allowed_msgpack_modules=None)

    def dumps_typed(self, value):
        kind, data = self.serde.dumps_typed(value)
        return kind, self.cipher.encrypt(data)

    def loads_typed(self, value):
        kind, data = value
        return self.serde.loads_typed((kind, self.cipher.decrypt(data)))


class PrivateSqliteSaver(SqliteSaver):
    def with_allowlist(self, extra_allowlist):
        # Propagate LangGraph's schema allowlist through the encryption wrapper.
        clone = copy.copy(self)
        clone.serde = copy.copy(self.serde)
        clone.serde.serde = self.serde.serde.with_msgpack_allowlist(extra_allowlist)
        return clone


def bounded_blocks(blocks, limit=HISTORY_BYTES):
    """Drop complete exchanges, never leave an orphan provider tool result."""
    out = copy.deepcopy(blocks)
    while len(out) > 1 and len(json.dumps(out, ensure_ascii=False).encode()) > limit:
        out.pop(0)
    # A single large result is kept intact; the existing model budget guard
    # handles it instead of corrupting a provider protocol or truncating JSON.
    return out


def thread_id(owner, session):
    return hashlib.sha256((owner + ':' + session).encode()).hexdigest()


class Workflow:
    def __init__(self, assistant, core, task, debug_text=None):
        self.app, self.store, self.core, self.task = assistant, assistant.store, core, task
        self.debug_text = debug_text
        self.cfg = self.store.config(private=True)
        self.session = task['session']
        self.user = core.user

    def publish(self, phase, **extra):
        with self.app.lock:
            s = self.app.owned('session', self.session, self.user)
            s['workflow'] = dict(engine='langgraph', version=VERSION, phase=phase, **extra)
            self.store.put('session', self.session, s, self.user['id'])

    def stopped(self):
        return self.store.get('task', self.task['id'], {}).get('cancel', False)

    def facts(self):
        s = self.app.owned('session', self.session, self.user)
        selection = self.store.get('script_selection', s.get('script_selection', ''), {})
        branch_selection = self.store.get('branch_selection', s.get('branch_selection', ''), {})
        inspections = s.get('inspections', {})
        source_id = s.get('retry_inspection') or selection.get('inspection')
        source = inspections.get(source_id, {})
        if not source and inspections:
            source = list(inspections.values())[-1]
        actions = [a for a in self.store.list('action', self.user['id']) if a['session'] == self.session][:6]
        drafts = [d for d in self.store.list('draft', self.user['id']) if d['session'] == self.session][:4]
        source=inspection_context(source)
        return dict(deployment=s.get('stack', ''), source=source,
                    branch_selection={k:branch_selection[k] for k in ('id','repo','branch','commit','status','default_branch','requested_branch') if k in branch_selection},
                    capabilities=dict(review_host_storage=self.user['admin'],source_repairs='Exact inspected symlinks only; UI approval and real Git write permission required'),
                    latest_retry_inspection=s.get('retry_inspection', ''),
                    feature_selection={k: selection[k] for k in ('id', 'inspection', 'commit', 'status', 'candidates', 'selected', 'default_tool') if k in selection},
                    actions=[{**{k: a[k] for k in ('id', 'kind', 'status', 'summary', 'expires', 'error') if k in a}, 'result':{k:a.get('result', {})[k] for k in ('message','update_id','stack','commit') if k in a.get('result', {})}} for a in actions],
                    drafts=[dict(id=d['id'], summary=d['summary'], commit=d['inspection']['commit'], files=[f['path'] for f in d['files']]) for d in drafts],
                    repair=s.get('repair_context', {}))

    def context(self, state):
        s = self.app.owned('session', self.session, self.user)
        messages = s['messages']
        ids = [m['id'] for m in messages]
        cursor = state.get('cursor')
        old_protocol = state.get('provider') != self.cfg['provider'] or state.get('model') != self.cfg['model']
        # Migrate existing conversations lazily without touching saved reviews.
        blocks = [] if old_protocol else state.get('blocks', [])
        start = ids.index(cursor) + 1 if cursor in ids else 0
        incoming = [dict(role='user' if m['kind']=='user' else 'assistant', text=m['text'])
                    for m in messages[start:] if m['kind'] in ('user', 'assistant')]
        if old_protocol:
            incoming = [dict(role=m['kind'], text=m['text']) for m in messages if m['kind'] in ('user', 'assistant')]
        if self.debug_text:
            incoming.append(dict(role='user', text=redact(self.debug_text)))
        for message in incoming:
            raw = providers.initial_history(self.cfg['provider'], '', [message])
            blocks.append([m for m in raw if m.get('role') != 'system'])
        origin = state.get('origin') or s.get('original_request') or next((m['text'] for m in messages if m['kind']=='user'), '')
        self.publish('checking_context')
        return dict(version=VERSION, owner=self.user['id'], session=self.session,
                    provider=self.cfg['provider'], model=self.cfg['model'], origin=origin,
                    cursor=ids[-1] if ids else '', blocks=bounded_blocks(blocks), facts=self.facts(),
                    pending=[], calls=[], steps=0, failures=0, issues=[], waiting={}, status='running')

    def model(self, state):
        if self.stopped():
            return dict(status='cancelled')
        saved=self.store.config()
        self.cfg.update({key:saved[key] for key in ('task_limit','context_limit','max_calls')})
        if state['steps'] >= self.cfg['max_calls']:
            return dict(status='needs_input', waiting=dict(kind='limit', message='This turn reached its step limit. Send a message to continue from saved context.'))
        # Imported here to preserve service's Core mocking and avoid a cycle.
        from service import Core, SYSTEM, TOOLS
        self.core = Core(self.core.auth)
        if not self.store.config()['enabled'] or not self.store.policy(self.core.user)['enabled']:
            raise PermissionError('Assistant access is disabled.')
        facts = self.facts()
        # Evidence is refreshed every model call, not only when a chat starts.
        system = SYSTEM + '\nCurrent authoritative workflow state (old tool results may be stale): ' + json.dumps(facts, ensure_ascii=False)
        system += '\nOriginal user request, retain unless the user changes it: ' + state.get('origin', '')
        system += '\nUse the inspected source ID in the workflow state. A resume message is not an approval. Read changed source before proposing settings.'
        blocks = bounded_blocks(state['blocks'])
        prefix = providers.initial_history(self.cfg['provider'], system, [dict(role='user', text='Continue this deployment conversation using the current state and the retained exchanges below.')])
        history = prefix + [m for block in blocks for m in block]
        # Account for current facts and tool schemas too, dropping whole exchanges only.
        while len(blocks) > 1 and request_budget(system, history, TOOLS, self.cfg['max_output']) > self.cfg['context_limit']:
            blocks.pop(0)
            history = prefix + [m for block in blocks for m in block]
        before = len(history)
        self.publish('reasoning')
        try:
            text, calls = self.app.model(self.core.user, self.task['id'], self.cfg, system, history, TOOLS)
        except BudgetError as e:
            self.app.event(self.session, 'error', str(e) + ' Saved context and reviews are retained.')
            return dict(status='needs_input', waiting=dict(kind='context' if isinstance(e, ContextLimitError) else 'budget', message=str(e)))
        if text:
            self.app.event(self.session, 'assistant', redact(text))
        if not calls and not text:
            raise ValueError('The model returned no answer or tool call. Saved context is retained.')
        pending = history[before:]
        # Real adapters append the original provider protocol, including opaque
        # Gemini signatures. Never convert it into a lossy transcript.
        if not calls:
            blocks.append(pending)
        return dict(blocks=bounded_blocks(blocks), pending=pending if calls else [], calls=calls,
                    steps=state['steps']+1, facts=facts, cursor=next(iter([m['id'] for m in self.store.get('session', self.session)['messages']][-1:]), state.get('cursor','')), status='running' if calls else 'completed')

    def tool_call(self, call):
        from service import TOOLS
        definition = next((t for t in TOOLS if t['name'] == call['name']), None)
        args = call['arguments']
        if not definition or not isinstance(args, dict):
            raise ValueError('Unknown tool or invalid arguments')
        schema = definition['parameters']
        if set(args)-set(schema['properties']) or any(k not in args for k in schema['required']):
            raise ValueError('Tool arguments do not match the schema')
        for k, v in args.items():
            kind = schema['properties'][k]['type']
            if kind == 'string' and (not isinstance(v, str) or len(v)>64000):
                raise ValueError('Invalid argument '+k)
            if kind == 'integer' and (not isinstance(v, int) or isinstance(v, bool)):
                raise ValueError('Invalid argument '+k)
        # A persistent receipt is written before proposal-producing tools.
        # Unknown receipts must be inspected, never automatically replayed.
        key = hashlib.sha256((self.task['id']+':'+call['id']).encode()).hexdigest()
        receipt = self.store.get('graph_call', key)
        if receipt:
            if receipt['status'] != 'complete':
                raise ValueError('A prior tool outcome is unknown. Inspect retained reviews before preparing another action.')
            return receipt['result']
        self.store.put('graph_call', key, dict(status='running', session=self.session), self.user['id'])
        self.app.event(self.session, 'progress', call['name'].replace('_', ' ').capitalize())
        s = self.app.owned('session', self.session, self.user)
        result = self.app.run_tool(self.core, s, call['name'], args)
        self.store.put('graph_call', key, dict(status='complete', session=self.session, result=result), self.user['id'])
        return result

    def tools(self, state):
        results, waiting = [], {}
        failures, issues = state['failures'], list(state['issues'])
        self.publish('checking_tools')
        for n, call in enumerate(state['calls']):
            if self.stopped() or waiting or n >= 8:
                result = dict(deferred=True, message='Not executed. Reassess after the pending review or next user turn.')
            else:
                try:
                    result = self.tool_call(call)
                except (ValueError, PermissionError, KeyError, TypeError) as e:
                    failures += 1
                    result = dict(error=redact(str(e)))
                    issues.append(dict(tool=call['name'], error=result['error']))
                    self.app.event(self.session, 'progress', result['error'])
                if isinstance(result, dict):
                    for key, kind in [('action_id','action'), ('draft_id','draft'), ('port_review','ports'), ('script_selection','features'), ('branch_selection','branch')]:
                        if result.get(key):
                            waiting = dict(kind=kind, reference=result[key])
                            break
                    if result.get('status') == 'handoff_saved':
                        waiting = dict(kind='repository')

            results.append((call, result))
        pending = copy.deepcopy(state['pending'])
        providers.append_results(self.cfg['provider'], pending, results)
        blocks = bounded_blocks([*state['blocks'], pending])
        if failures > self.cfg['debug_attempts'] and not waiting:
            self.app.record_recovery(self.session, issues)
            waiting = dict(kind='repository')
        return dict(blocks=blocks, pending=[], calls=[], failures=failures, issues=issues,
                    waiting=waiting, status='cancelled' if self.stopped() else ('needs_input' if waiting else 'running'))

    def wait(self, state):
        # This node has no business side effects. Resume restarts the node.
        interrupt(state['waiting'])
        return dict(waiting={}, status='running')

    @staticmethod
    def route(state):
        if state['status'] in ('completed', 'cancelled'):
            return END
        if state.get('waiting'):
            return 'wait_for_user'
        return 'tools' if state.get('calls') else 'model'

    def graph(self, saver):
        graph = StateGraph(State)
        graph.add_node('context', self.context)
        graph.add_node('model', self.model)
        graph.add_node('tools', self.tools)
        graph.add_node('wait_for_user', self.wait)
        graph.add_edge(START, 'context')
        graph.add_edge('context', 'model')
        graph.add_conditional_edges('model', self.route)
        graph.add_conditional_edges('tools', self.route)
        graph.add_edge('wait_for_user', 'context')
        return graph.compile(checkpointer=saver)

    def run(self):
        path = Path(self.store.path).with_name('workflow.sqlite')
        path.touch(mode=0o600, exist_ok=True)
        os.chmod(path, 0o600)
        config = dict(configurable={'thread_id': thread_id(self.user['id'], self.session)},
                      recursion_limit=2*self.cfg['max_calls']+12, callbacks=[])
        # No LangSmith client, Agent Server, remote graph or remote checkpointer.
        with tracing_context(enabled=False), closing(sqlite3.connect(path, timeout=30, check_same_thread=False)) as conn:
            saver = PrivateSqliteSaver(conn, serde=PrivateSerializer(self.store.cipher))
            graph = self.graph(saver)
            snapshot = graph.get_state(config)
            if snapshot.values and snapshot.values.get('version') != VERSION:
                raise ValueError('This workflow needs a version migration. Start a new conversation; existing reviews are retained.')
            if snapshot.values and (snapshot.values.get('owner') != self.user['id'] or snapshot.values.get('session') != self.session):
                raise PermissionError('Workflow owner mismatch')
            if any(t.interrupts for t in snapshot.tasks):
                result = graph.invoke(Command(resume={'continue': True}), config, durability='sync')
            else:
                if snapshot.next:
                    # A process died mid-step. Do not replay an uncertain provider
                    # call or a proposal. Keep completed exchanges and refresh
                    # authoritative state under the new authenticated request.
                    graph.update_state(config, dict(pending=[], calls=[], waiting={}), as_node='wait_for_user')
                    result = graph.invoke(None, config, durability='sync')
                else:
                    result = graph.invoke({}, config, durability='sync')
            final = graph.get_state(config)
            status = 'needs_input' if final.next == ('wait_for_user',) else result.get('status', 'completed')
            phase = ('waiting_' + final.values.get('waiting', {}).get('kind', 'input')) if status=='needs_input' else status
            self.publish(phase, waiting=final.values.get('waiting', {}))
            # Keep the latest 32 checkpoints per conversation. Current pending
            # writes stay intact; older snapshots are not a public replay API.
            ids = [row[0] for row in conn.execute('SELECT checkpoint_id FROM checkpoints WHERE thread_id=? ORDER BY checkpoint_id DESC LIMIT -1 OFFSET 32', (config['configurable']['thread_id'],))]
            if ids:
                conn.executemany('DELETE FROM writes WHERE thread_id=? AND checkpoint_id=?', [(config['configurable']['thread_id'], i) for i in ids])
                conn.executemany('DELETE FROM checkpoints WHERE thread_id=? AND checkpoint_id=?', [(config['configurable']['thread_id'], i) for i in ids])
            conn.commit()
            return status
