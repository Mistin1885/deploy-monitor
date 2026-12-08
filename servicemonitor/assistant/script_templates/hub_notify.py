"""Optional best-effort client for trusted same-host services. No startup coupling."""
import json
import os
import urllib.request


def notify(event_id, recipients, title, body='', category='task', severity='success', tags=None, url=None):
    endpoint=os.getenv('SERVICE_HUB_NOTIFY_URL','')
    token=os.getenv('SERVICE_HUB_NOTIFY_TOKEN','')
    if not endpoint or not token: return False
    try:
        payload={'event_id':event_id,'recipients':recipients,'title':title,'body':body,
                 'category':category,'severity':severity,'tags':tags or [],'url':url}
        request=urllib.request.Request(endpoint,data=json.dumps(payload).encode(),method='POST',
            headers={'Content-Type':'application/json','Authorization':'Bearer '+token})
        opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(request,timeout=3) as response: return response.status==202
    except Exception:
        # Do not fail the caller's task or emit a user-facing error when Hub is offline.
        return False


def resolve_user(access_token):
    """Resolve a verified Access login to a scoped Hub UUID; never trust raw IDs."""
    endpoint=os.getenv('SERVICE_HUB_NOTIFY_URL','')
    token=os.getenv('SERVICE_HUB_NOTIFY_TOKEN','')
    if not endpoint.endswith('/api/v1/notifications') or not token or not access_token: return None
    try:
        request=urllib.request.Request(endpoint[:-len('notifications')]+'identity',
            data=json.dumps({'access_token':access_token}).encode(),method='POST',
            headers={'Content-Type':'application/json','Authorization':'Bearer '+token})
        opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(request,timeout=3) as response:
            result=json.loads(response.read(4096))
        import uuid
        return str(uuid.UUID(result['user_id']))
    except Exception:
        return None
