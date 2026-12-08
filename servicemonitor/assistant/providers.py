"""Provider-native tool loops. Never execute tools inside a provider adapter."""
import json
import urllib.request
import urllib.error

class RemoteError(ValueError):
    def __init__(self, message, status=None):
        super().__init__(message)
        self.status = status

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None

def request_json(url, body=None, headers=None, method=None, timeout=90):
    req=urllib.request.Request(url, data=json.dumps(body).encode() if body is not None else None,
        headers={'Content-Type':'application/json', **(headers or {})}, method=method)
    try:
        with urllib.request.build_opener(NoRedirect).open(req, timeout=timeout) as r:
            raw=r.read(4*1024*1024+1)
            if len(raw)>4*1024*1024: raise RemoteError('Response exceeds size limit')
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        # Never echo remote response bodies: they may contain credentials or source code.
        if url.startswith('https://api.github.com/'):
            detail='Repository, branch or file is not visible to the selected GitHub account (private repositories may return 404).' if e.code==404 else 'Check GitHub account permissions, branch rules and rate limits.'
            raise RemoteError(f'GitHub request failed (HTTP {e.code}). '+detail, status=e.code) from None
        raise RemoteError(f'Remote request failed (HTTP {e.code}). Check credentials, model, permissions and provider availability.') from None
    except (urllib.error.URLError,TimeoutError) as e:
        raise RemoteError('Remote connection failed or timed out; execution outcome may be unknown.') from None


def normalize_usage(provider, response):
    if provider=='openai':
        u=response.get('usage')
        if not u: return None
        return dict(input=u['input_tokens'],output=u['output_tokens'],
                    cached=u.get('input_tokens_details',{}).get('cached_tokens',0),
                    cache_write=0,reasoning=u.get('output_tokens_details',{}).get('reasoning_tokens',0))
    if provider=='claude':
        u=response.get('usage')
        if not u: return None
        cached=u.get('cache_read_input_tokens',0); write=u.get('cache_creation_input_tokens',0)
        return dict(input=u['input_tokens']+cached+write,output=u['output_tokens'],
                    cached=cached,cache_write=write,reasoning=None)
    u=response.get('usageMetadata')
    if not u: return None
    inp=u.get('promptTokenCount',0)+u.get('toolUsePromptTokenCount',0)
    out=u.get('candidatesTokenCount',0)+u.get('thoughtsTokenCount',0)
    # Prefer authoritative total, preserving categories for cost accounting.
    total=u.get('totalTokenCount',inp+out)
    out=max(out,total-inp)
    return dict(input=inp,output=out,cached=u.get('cachedContentTokenCount',0),
                cache_write=0,reasoning=u.get('thoughtsTokenCount',0))


def initial_history(provider, system, messages):
    if provider=='openai':
        return [{'role':'system','content':system}]+[{'role':m['role'],'content':m['text']} for m in messages]
    if provider=='claude':
        return [{'role':m['role'],'content':m['text']} for m in messages]
    return [{'role':'model' if m['role']=='assistant' else 'user','parts':[{'text':m['text']}]} for m in messages]


def call(cfg, system, history, tools):
    provider=cfg['provider']; key=cfg['api_key']; model=cfg['model']
    if provider=='openai':
        body=dict(model=model,input=history,store=False,max_output_tokens=cfg['max_output'],
            tools=[dict(type='function',name=t['name'],description=t['description'],parameters=t['parameters'],strict=False) for t in tools],
            parallel_tool_calls=False)
        res=request_json('https://api.openai.com/v1/responses',body,{'Authorization':'Bearer '+key},timeout=cfg.get('_timeout',90))
        history.extend(res.get('output',[]))
        calls=[dict(id=x['call_id'],name=x['name'],arguments=json.loads(x['arguments']))
               for x in res.get('output',[]) if x['type']=='function_call']
        text='\n'.join(c.get('text','') for x in res.get('output',[]) if x['type']=='message' for c in x.get('content',[]) if c['type']=='output_text')
    elif provider=='claude':
        body=dict(model=model,system=system,messages=history,max_tokens=cfg['max_output'],
                  tools=[dict(name=t['name'],description=t['description'],input_schema=t['parameters']) for t in tools])
        res=request_json('https://api.anthropic.com/v1/messages',body,
                         {'x-api-key':key,'anthropic-version':'2023-06-01'},timeout=cfg.get('_timeout',90))
        content=res.get('content',[]); history.append(dict(role='assistant',content=content))
        calls=[dict(id=x['id'],name=x['name'],arguments=x['input']) for x in content if x['type']=='tool_use']
        text='\n'.join(x['text'] for x in content if x['type']=='text')
    else:
        import urllib.parse
        body=dict(systemInstruction={'parts':[{'text':system}]},contents=history,
                  tools=[{'functionDeclarations':[dict(name=t['name'],description=t['description'],parametersJsonSchema=t['parameters']) for t in tools]}],generationConfig={'maxOutputTokens':cfg['max_output']})
        res=request_json('https://generativelanguage.googleapis.com/v1beta/models/'+urllib.parse.quote(model,safe='')+':generateContent',
                         body,{'x-goog-api-key':key},timeout=cfg.get('_timeout',90))
        content=(res.get('candidates') or [{}])[0].get('content',{'role':'model','parts':[]})
        # Keep the original parts, including opaque thought signatures.
        history.append(content)
        calls=[dict(id=x['functionCall'].get('id',''),name=x['functionCall']['name'],arguments=x['functionCall'].get('args',{}))
               for x in content.get('parts',[]) if 'functionCall' in x]
        text='\n'.join(x['text'] for x in content.get('parts',[]) if 'text' in x and not x.get('thought'))
    return text,calls,normalize_usage(provider,res)


def append_results(provider,history,results):
    if provider=='openai':
        history.extend(dict(type='function_call_output',call_id=c['id'],output=json.dumps(result)) for c,result in results)
    elif provider=='claude':
        history.append(dict(role='user',content=[dict(type='tool_result',tool_use_id=c['id'],content=json.dumps(result)) for c,result in results]))
    else:
        parts=[]
        for c,result in results:
            response=dict(name=c['name'],response={'result':result})
            if c['id']: response['id']=c['id']
            parts.append({'functionResponse':response})
        history.append(dict(role='user',parts=parts))
