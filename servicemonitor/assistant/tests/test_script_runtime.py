"""Real Gradio/worker smoke checks, run inside the Docker test stage."""
import importlib.util
import json
import os
from pathlib import Path
import re
import sys
import tempfile
import time
import unittest
from unittest.mock import patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import script_apps

HAS_GRADIO = importlib.util.find_spec('gradio') is not None


@unittest.skipUnless(HAS_GRADIO, 'Gradio runtime checks run in the container build stage')
class RuntimeTests(unittest.TestCase):
    def session(self, client):
        return next(v for k,v in client.cookies.items() if k.startswith('dm_tool_'))

    def queued_run(self, client, data, fn_index=0):
        session='test-'+str(time.time_ns())
        response=client.post('/gradio_api/queue/join',json={'data':data,'fn_index':fn_index,'session_hash':session})
        self.assertEqual(response.status_code,200,response.text)
        with client.stream('GET','/gradio_api/queue/data?session_hash='+session) as stream:
            for line in stream.iter_lines():
                if line.startswith('data: '):
                    message=json.loads(line[6:])
                    if message.get('msg')=='process_completed':
                        self.assertTrue(message['success'],message)
                        return message['output']['data']
        self.fail('The Gradio queue did not complete the job.')

    def load(self, language='python', mode='command', timeout=5, multi=False):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root=Path(self.temp.name); work=root/'jobs'; source=root/'source'; source.mkdir(); work.mkdir()
        entry='task.sh' if language=='bash' else 'task.py'
        (source/entry).write_text('printf "%s" "$1" > "$2"\nprintf "Bash finished"\n' if language=='bash' else
            'import sys\nfrom pathlib import Path\ndef report(text: str):\n    Path("report.txt").write_text(text.upper())\n    print("Function finished")\n    return {"report":"report.txt"}\nif __name__=="__main__":\n    Path(sys.argv[2]).write_text(sys.argv[1].upper())\n    print("Python finished")\n')
        cfg=dict(title='Test tool', description='Test only', language=language, mode=mode, entry=entry, no_dependencies=True,
                 function='report' if mode=='function' else '', args=[] if mode=='function' else ['hello','out.txt'],
                 inputs=[dict(name='text',label='Text',kind='text',required=True,**({} if mode=='function' else {'argument':0}))],
                 outputs=[dict(label='Report',**({'key':'report'} if mode=='function' else {'path':'out.txt','argument':1}))], timeout=timeout)
        if multi:
            cfg=script_apps.validate(cfg)
            cmd=cfg['tools'][0]
            cmd['title']='Python command'
            bash={**cmd,'id':'bash','title':'Bash command','language':'bash','entry':'task.sh'}
            function={**cmd,'id':'function','title':'Python function','mode':'function','function':'report','args':[],
                      'inputs':[dict(name='text',label='Text',kind='text',required=True)], 'outputs':[dict(label='Report',key='report')]}
            hidden={**cmd,'id':'hidden','title':'Disabled tool','enabled':False,'entry':'hidden.py'}
            cfg.update(tools=[cmd,bash,function,hidden],default_tool='bash')
            (source/'task.sh').write_text('printf "%s" "$1" > "$2"\nprintf "Bash finished"\n')
            (source/'hidden.py').write_text('raise RuntimeError("disabled tool ran")')
        bundle=script_apps.generate(cfg,'0'*40)
        for f in bundle['files']:
            destination=source/f['path']; destination.parent.mkdir(parents=True,exist_ok=True); destination.write_text(f['contents'])
        environment=patch.dict(os.environ,TOOL_SOURCE=str(source),TOOL_WORK=str(work),TOOL_PYTHON=sys.executable,
                               GRADIO_TEMP_DIR=str(work/'gradio'),GRADIO_ANALYTICS_ENABLED='False')
        environment.start(); self.addCleanup(environment.stop)
        sys.path.insert(0,str(source/script_apps.ROOT)); self.addCleanup(lambda: sys.path.remove(str(source/script_apps.ROOT)))
        spec=importlib.util.spec_from_file_location('runtime_'+language+'_'+mode,source/script_apps.ROOT/'app.py')
        module=importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
        return module,source,work

    def test_python_bash_function_and_session_downloads(self):
        from fastapi.testclient import TestClient
        for language,mode in [('python','command'),('bash','command'),('python','function')]:
            with self.subTest(language=language,mode=mode):
                module,_,_=self.load(language,mode)
                with TestClient(module.create_app(),client=('127.0.0.1',50000)) as client:
                    self.assertEqual(client.get('/healthz').status_code,200)
                    self.assertEqual(client.get('/').status_code,200)
                    page=client.get('/config').json()
                    self.assertTrue(page['components'])
                    sid=self.session(client)
                    queued=self.queued_run(client,['hello'])
                    self.assertIn('Completed successfully',queued[0])
                    text,links=module.execute(['hello'],sid)
                    self.assertIn('Completed successfully',text)
                    url=re.search(r'href="([^"]+)"',links).group(1)
                    response=client.get(url)
                    self.assertEqual(response.status_code,200)
                    self.assertEqual(response.text,'hello' if language=='bash' else 'HELLO')
                    client.cookies.clear()
                    self.assertEqual(client.get(url).status_code,404)

    def test_job_notifications_bind_verified_owner_and_keep_task_result(self):
        from fastapi.testclient import TestClient
        module,_,work=self.load()
        with TestClient(module.create_app()) as client:
            client.get('/')
            sid=self.session(client)
            with patch.object(module.hub_notify,'notify',return_value=False) as send:
                text,_=module.execute(['hello'],sid,hub_user='00000000-0000-0000-0000-000000000001')
                self.assertIn('Completed successfully',text)
                self.assertEqual(send.call_args.args[1],['00000000-0000-0000-0000-000000000001'])
                self.assertEqual(send.call_args.kwargs['severity'],'success')
                self.assertTrue(any(json.loads(p.read_text())['hub_user_id'] for p in work.glob('job-*/.owner.json')))
            with patch.object(module.hub_notify,'notify') as send:
                module.execute(['hello'],sid)
                send.assert_not_called()
            with patch.object(module.hub_notify,'notify',return_value=False) as send:
                text,_=module.execute([None],sid,hub_user='00000000-0000-0000-0000-000000000001')
                self.assertNotIn('Completed successfully',text)
                self.assertEqual(send.call_args.kwargs['severity'],'error')

    def test_upload_ownership(self):
        from fastapi.testclient import TestClient
        module,source,work=self.load()
        module.CONFIG['tools'][0]['inputs'][0]['kind']='file'
        with TestClient(module.create_app(),client=('127.0.0.1',50000)) as client:
            client.get('/')
            response=client.post('/gradio_api/upload',files={'files':('sample.txt',b'hello','text/plain')})
            self.assertEqual(response.status_code,200,response.text)
            uploaded=response.json()[0]
            sid=self.session(client)
            queued=self.queued_run(client,[{'path':uploaded,'orig_name':'sample.txt','meta':{'_type':'gradio.FileData'}}])
            self.assertIn('Completed successfully',queued[0])
            self.assertIn(str(Path(uploaded).resolve()),module.SESSIONS[sid]['uploads'])
            module.SESSIONS['other']={'at':0,'uploads':set()}
            text,_=module.execute([uploaded],'other')
            self.assertIn('Upload this file',text)

    def test_published_service_access_through_nat_and_proxies(self):
        from fastapi.testclient import TestClient
        module,_,_=self.load()
        for peer in ('127.0.0.1', '10.255.1.2', '172.18.0.1', '192.168.1.9', '203.0.113.8', '::1', '2001:db8::1'):
            with self.subTest(peer=peer), TestClient(module.create_app(),client=(peer,50000)) as client:
                self.assertEqual(client.get('/healthz').status_code,200)
                self.assertEqual(client.get('/',headers={'x-forwarded-for':'198.51.100.4','x-forwarded-proto':'https'}).status_code,200)
                result=self.queued_run(client,['hello'])
                self.assertIn('Completed successfully',result[0])
                url=re.search(r'href="([^"]+)"',result[1]).group(1)
                self.assertEqual(client.get(url).text,'HELLO')
                client.cookies.clear()
                self.assertEqual(client.get(url).status_code,404)

    def test_timeout_and_download_escape(self):
        module,source,work=self.load(timeout=1)
        module.SESSIONS['test']={'at':0,'uploads':set()}
        (source/'task.py').write_text('import time\ntime.sleep(30)\n')
        text,_=module.execute(['hello'],'test')
        self.assertIn('time limit',text)
        (source/'task.py').write_text('import os,sys\nos.symlink("/etc/passwd",sys.argv[2])\n')
        text,links=module.execute(['hello'],'test')
        self.assertIn('download file was not created',text)
        self.assertEqual(links,'')

    def test_multiple_tools_have_fixed_callbacks_and_separate_results(self):
        from fastapi.testclient import TestClient
        module,_,_=self.load(multi=True)
        with TestClient(module.create_app(),client=('172.18.0.1',50000)) as client:
            client.get('/')
            page=client.get('/config').json()
            selector=next(c for c in page['components'] if c['type']=='dropdown' and c['props']['label']=='Tool')
            self.assertEqual(selector['props']['value'],'bash')
            self.assertEqual([v[1] for v in selector['props']['choices']],['main','bash','function'])
            runs=[d for d in page['dependencies'] if d.get('queue')]
            self.assertEqual(len(runs),3)
            self.assertEqual(len({tuple(d['outputs']) for d in runs}),3)
            urls=[]
            for index,title,expected in [(0,'Python command','FIRST'),(1,'Bash command','second'),(2,'Python function','THIRD')]:
                result=self.queued_run(client,[['first','second','third'][index]],index)
                self.assertIn(title,result[0]); self.assertIn('Completed successfully',result[0])
                url=re.search(r'href="([^"]+)"',result[1]).group(1); urls.append(url)
                self.assertEqual(client.get(url).text,expected)
            self.assertEqual(len(set(urls)),3)
            sid=self.session(client)
            self.assertEqual(module.execute(['x'],sid,'hidden')[0],'This tool is not available.')
            self.assertEqual(module.execute(['x'],sid,'report')[0],'This tool is not available.')
            self.assertIn('do not match',module.execute([],sid,'main')[0])
            client.cookies.clear()
            for url in urls: self.assertEqual(client.get(url).status_code,404)

    def test_global_concurrency_is_shared_between_tools(self):
        from concurrent.futures import ThreadPoolExecutor
        import threading
        module,_,_=self.load(multi=True)
        active=0; maximum=0; lock=threading.Lock()
        def job(values,sid,tool,hub_user=None):
            nonlocal active,maximum
            with lock: active+=1; maximum=max(maximum,active)
            time.sleep(.03)
            with lock: active-=1
            return tool['id'],''
        with patch.object(module,'execute_job',side_effect=job), ThreadPoolExecutor(max_workers=6) as pool:
            values=list(pool.map(lambda id: module.execute(['hello'],'test',id), ['main','bash','function']*2))
        self.assertEqual(maximum,1)
        self.assertEqual([v[0] for v in values],['main','bash','function']*2)

    def test_zero_input_callback(self):
        from fastapi.testclient import TestClient
        module,_,_=self.load()
        module.CONFIG['tools'][0]['inputs']=[]
        with TestClient(module.create_app(),client=('127.0.0.1',50000)) as client:
            client.get('/')
            output=self.queued_run(client,[])
            self.assertIn('Completed successfully',output[0])


if __name__=='__main__': unittest.main()
