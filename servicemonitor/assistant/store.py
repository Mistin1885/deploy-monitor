"""Durable assistant state and atomic, per-user monthly token reservations."""
import base64
import hashlib
import json
import os
import sqlite3
import threading
import time
import uuid
from contextlib import contextmanager
from datetime import datetime
from zoneinfo import ZoneInfo
from cryptography.fernet import Fernet

DEFAULTS = dict(enabled=False, provider='openai', model='', api_key='', tested='',
    default_limit=1000000, task_limit=200000, context_limit=200000, max_output=4096, max_calls=24,
    debug_attempts=2, auto_debug=True, input_rate=None, output_rate=None,
    cached_rate=None, cache_write_rate=None)

class BudgetError(ValueError):
    pass

def month():
    return datetime.now(ZoneInfo('Asia/Taipei')).strftime('%Y-%m')

def uid():
    return uuid.uuid4().hex

def fingerprint(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()

class Store:
    def __init__(self, path, secret):
        self.path = str(path)
        self.lock = threading.RLock()
        self.cipher = Fernet(base64.urlsafe_b64encode(hashlib.sha256(secret.encode()).digest()))
        with self.connect() as db:
            db.executescript('''
            PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS documents(kind TEXT, id TEXT, owner TEXT, data TEXT, updated REAL,
                PRIMARY KEY(kind,id));
            CREATE TABLE IF NOT EXISTS usage(id TEXT PRIMARY KEY, owner TEXT, username TEXT, period TEXT,
                task TEXT, provider TEXT, model TEXT, reserved INTEGER, tokens INTEGER DEFAULT 0,
                cost REAL, state TEXT, detail TEXT, created REAL);
            CREATE INDEX IF NOT EXISTS usage_owner_period ON usage(owner,period);
            CREATE INDEX IF NOT EXISTS documents_owner ON documents(kind,owner,updated);
            ''')
        os.chmod(self.path, 0o600)

    @contextmanager
    def connect(self):
        with self.lock:
            db = sqlite3.connect(self.path, timeout=30)
            db.row_factory = sqlite3.Row
            try:
                yield db
                db.commit()
            except BaseException:
                db.rollback()
                raise
            finally:
                db.close()

    def get(self, kind, id, default=None):
        with self.connect() as db:
            row = db.execute('SELECT data FROM documents WHERE kind=? AND id=?', (kind,id)).fetchone()
            return json.loads(row[0]) if row else default

    def put(self, kind, id, data, owner=''):
        with self.connect() as db:
            db.execute('INSERT OR REPLACE INTO documents VALUES(?,?,?,?,?)',
                       (kind,id,owner,json.dumps(data),time.time()))
        return data

    def list(self, kind, owner=None, limit=100):
        with self.connect() as db:
            sql = 'SELECT data FROM documents WHERE kind=?'
            args = [kind]
            if owner is not None:
                sql += ' AND owner=?'
                args.append(owner)
            return [json.loads(r[0]) for r in db.execute(sql+' ORDER BY updated DESC LIMIT ?', [*args,limit])]

    def config(self, private=False):
        cfg = DEFAULTS | self.get('config','main',{})
        if private:
            cfg['api_key'] = self.cipher.decrypt(cfg['api_key'].encode()).decode() if cfg['api_key'] else ''
        else:
            cfg['has_key'] = bool(cfg.pop('api_key'))
            cfg.pop('tested',None)
        return cfg

    def save_config(self, cfg):
        stored = cfg.copy()
        stored['api_key'] = self.cipher.encrypt(cfg['api_key'].encode()).decode() if cfg['api_key'] else ''
        self.put('config','main',stored)

    def policy(self, user):
        cfg = self.config()
        p = dict(enabled=True, limit=cfg['default_limit'], threshold=25)
        saved = self.get('policy',user['id'],{})
        return p | saved | dict(limit_source='user' if 'limit' in saved else 'default', default_limit=cfg['default_limit'])

    def usage(self, user):
        p = self.policy(user)
        with self.connect() as db:
            row = db.execute('SELECT COALESCE(SUM(tokens),0) used, COALESCE(SUM(reserved),0) reserved, '
                'COUNT(*) calls, SUM(cost) cost, SUM(CASE WHEN state="unknown" THEN 1 ELSE 0 END) unknown '
                'FROM usage WHERE owner=? AND period=?', (user['id'],month())).fetchone()
        result = dict(row) | p | dict(period=month(), timezone='Asia/Taipei')
        result['remaining'] = max(0,p['limit']-result['used']-result['reserved'])
        result['remaining_percent'] = 100*result['remaining']/p['limit'] if p['limit'] else 0
        return result

    def reserve(self, user, task, cfg, amount, bypass_access=False):
        if amount <= 0:
            raise ValueError('Invalid reservation')
        p = self.policy(user)
        if not bypass_access and (not cfg['enabled'] or not p['enabled']):
            raise ValueError('AI access is disabled. Copy the deployment prompt to use your own AI.')
        with self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            used = db.execute('SELECT COALESCE(SUM(tokens+reserved),0) FROM usage WHERE owner=? AND period=?',
                              (user['id'],month())).fetchone()[0]
            task_used = db.execute('SELECT COALESCE(SUM(tokens+reserved),0),COUNT(*) FROM usage WHERE task=?',
                                   (task,)).fetchone()
            if used+amount > p['limit']:
                raise BudgetError(f"Monthly AI allowance cannot cover the next request ({max(0,p['limit']-used):,} tokens available; {amount:,} conservatively reserved).")
            if task_used[0]+amount > cfg['task_limit']:
                raise BudgetError(f"This task reached its token limit ({cfg['task_limit']:,}); your monthly allowance may still be available. Start a focused follow-up or ask an admin to adjust Tokens per task.")
            if task_used[1] >= cfg['max_calls']:
                raise ValueError('Task model-call limit reached. Review the retained results before continuing.')
            id = uid()
            db.execute('INSERT INTO usage(id,owner,username,period,task,provider,model,reserved,state,created) '
                       'VALUES(?,?,?,?,?,?,?,?,?,?)',
                       (id,user['id'],user['username'],month(),task,cfg['provider'],cfg['model'],amount,'pending',time.time()))
            return id

    def settle(self, id, usage, rates):
        # Input includes cache tokens; output includes reasoning. Subcategories are not added twice.
        tokens = usage['input']+usage['output']
        regular = max(0,usage['input']-usage.get('cached',0)-usage.get('cache_write',0))
        parts = [(regular,'input_rate'),(usage['output'],'output_rate'),
                 (usage.get('cached',0),'cached_rate'),(usage.get('cache_write',0),'cache_write_rate')]
        cost = 0.0
        for count, rate in parts:
            if count and rates.get(rate) is None:
                cost = None
                break
            cost += count*(rates.get(rate) or 0)/1000000
        with self.connect() as db:
            db.execute('UPDATE usage SET tokens=?,reserved=0,cost=?,state="complete",detail=? '
                       'WHERE id=? AND state="pending"', (tokens,cost,json.dumps(usage | {'rates':rates}),id))

    def uncertain(self, id):
        with self.connect() as db:
            db.execute('UPDATE usage SET state="unknown" WHERE id=? AND state="pending"',(id,))

    def claim_action(self, id, owner):
        with self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            row = db.execute('SELECT data FROM documents WHERE kind="action" AND id=? AND owner=?',(id,owner)).fetchone()
            if not row:
                raise ValueError('Action not found')
            action = json.loads(row[0])
            if action['status'] != 'pending' or action['expires'] < time.time():
                raise ValueError('Action already used or expired. Prepare a new review.')
            action['status'] = 'running'
            db.execute('UPDATE documents SET data=?,updated=? WHERE kind="action" AND id=?',
                       (json.dumps(action),time.time(),id))
            return action

    def report(self, period=None):
        with self.connect() as db:
            query = '''SELECT owner,username,SUM(tokens) tokens,SUM(reserved) reserved,COUNT(*) calls,
              COUNT(DISTINCT task) tasks,SUM(cost) cost,
              SUM(CASE WHEN cost IS NULL THEN 1 ELSE 0 END) unpriced_calls,
              SUM(CASE WHEN state="unknown" THEN 1 ELSE 0 END) unknown_calls
              FROM usage'''
            args=[]
            if period:
                query+=' WHERE period=?'; args=[period]
            rows=[dict(r) for r in db.execute(query+' GROUP BY owner,username',args)]
            task_query='''SELECT u.owner,u.username,u.task,u.provider,u.model,
              SUM(u.tokens) tokens,SUM(u.reserved) reserved,COUNT(*) calls,MAX(u.created) last_call,
              d.data task_data FROM usage u LEFT JOIN documents d
              ON d.kind='task' AND d.id=u.task AND d.owner=u.owner'''
            if period: task_query+=' WHERE u.period=?'
            tasks=[]
            for r in db.execute(task_query+' GROUP BY u.owner,u.username,u.task,u.provider,u.model ORDER BY last_call DESC LIMIT 30',args):
                task=dict(r); data=json.loads(task.pop('task_data') or '{}')
                task['kind']=data.get('kind','connection_test' if task['task'].startswith('test-') else 'unknown')
                task['status']=data.get('status','recorded')
                tasks.append(task)
        total={key:sum((r[key] or 0) for r in rows) for key in
               ['tokens','reserved','calls','tasks','cost','unpriced_calls','unknown_calls']}
        if rows and all(r['cost'] is None for r in rows): total['cost']=None
        return dict(users=rows,total=total,task_usage=tasks,period=period or 'all',currency='USD',cost_is_estimate=True)
