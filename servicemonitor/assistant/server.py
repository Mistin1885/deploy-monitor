"""Private HTTP service. Core authenticates and proxies; every request revalidates its user."""
import hmac
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from service import Assistant, Core
from store import Store


def main():
    bridge=os.environ['ASSISTANT_BRIDGE_TOKEN']
    key=os.environ['ASSISTANT_SECRET_KEY']
    if len(bridge)<32 or len(key)<32: raise RuntimeError('Assistant secrets must be at least 32 characters')
    directory=Path(os.environ.get('ASSISTANT_DATA_DIR','/data')); directory.mkdir(parents=True,exist_ok=True)
    assistant=Assistant(Store(directory/'assistant.sqlite',key))
    class Handler(BaseHTTPRequestHandler):
        def log_message(self,*args): pass  # Do not log bearer tokens, prompts or credentials.
        def do_GET(self): self.handle_request()
        def do_POST(self): self.handle_request()
        def handle_request(self):
            status=200
            try:
                if self.path=='/health' and self.command=='GET': result={'ready':True}
                else:
                    if not hmac.compare_digest(self.headers.get('x-assistant-bridge',''),bridge): raise PermissionError('Internal bridge required')
                    auth=self.headers.get('authorization','')
                    if not auth: raise PermissionError('Authentication required')
                    length=int(self.headers.get('content-length','0'))
                    if length<0 or length>1024*1024: raise ValueError('Request exceeds size limit')
                    body=json.loads(self.rfile.read(length)) if length else {}
                    if not isinstance(body,dict): raise ValueError('JSON object required')
                    core=Core(auth)
                    result=assistant.handle(core,self.command,self.path.lstrip('/'),body)
            except PermissionError as e: status=403; result={'error':str(e)}
            except (ValueError,KeyError,TypeError) as e: status=400; result={'error':str(e)}
            except Exception: status=503; result={'error':'Assistant request unavailable. Your saved drafts and manual deployment controls remain available.'}
            data=json.dumps(result,ensure_ascii=False).encode()
            self.send_response(status); self.send_header('Content-Type','application/json'); self.send_header('Cache-Control','no-store')
            self.send_header('Content-Length',str(len(data))); self.end_headers()
            try: self.wfile.write(data)
            except (BrokenPipeError,ConnectionResetError): pass
    ThreadingHTTPServer(('0.0.0.0',9130),Handler).serve_forever()

if __name__=='__main__': main()
