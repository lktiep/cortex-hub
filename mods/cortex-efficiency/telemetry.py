"""Local observations. A completed inference has no quality label by default."""
import json, os, re, time, secrets, fcntl, hashlib
from pathlib import Path

HOME = Path.home()/'.cortex/efficiency'
VERSION='0.3.1'
KINDS=('plan','routine','code','review','test','research','other')
def task(prompt):
    q=prompt[:1000].lower()
    tag=re.search(r'\[('+'|'.join(KINDS)+r')\]',q)
    if tag: return tag[1],'tag'
    for name,pattern in [('plan','planning|plan|kiến trúc|lập kế hoạch|roadmap|architecture'),
                         ('review','review|duyệt|kiểm toán'),('test','test|benchmark|kiểm thử'),
                         ('code','code|fix|implement|sửa|triển khai|build|refactor'),
                         ('research','compare|research|nghiên cứu|so sánh|phân tích')]:
        if re.search(r'\b('+pattern+r')\b',q): return name,'inferred'
    return 'other','inferred'


def label(value):
    if isinstance(value,str) and re.fullmatch(r'[\w./:+ @()-]{1,90}',value): return value
    return None


def valid(v):
    return type(v) is int and v>=0


def claude(u):
    fields=['input_tokens','cache_creation_input_tokens','cache_read_input_tokens','output_tokens']
    if not isinstance(u,dict) or not all(valid(u.get(k,0)) for k in fields) or 'output_tokens' not in u or 'input_tokens' not in u: return
    return sum(u.get(k,0) for k in fields),u.get('cache_read_input_tokens',0),u['output_tokens']


def measure(path,start):
    if path is None or start is None or not 0<=start<=path.stat().st_size<=start+32000000:
        return {}
    observations={}
    model=effort=None
    models=set()
    with path.open('rb') as f:
        f.seek(start)
        for i,line in enumerate(f):
            try: evt=json.loads(line)
            except ValueError: continue
            if not isinstance(evt,dict): continue
            p=evt.get('payload') or {}
            kind=evt.get('type')
            if kind=='turn_context' and isinstance(p,dict):
                model=label(p.get('model')) or model
                effort=label(p.get('effort')) or effort
            if kind=='event_msg' and isinstance(p,dict) and p.get('type')=='token_count':
                info=p.get('info') or {}
                u=info.get('last_token_usage') or {}
                n,c,o=u.get('total_tokens'),u.get('cached_input_tokens',0),u.get('output_tokens')
                if not valid(n) or not valid(c) or n<c: continue
                cumulative=info.get('total_token_usage')
                key=json.dumps(cumulative if cumulative else i,sort_keys=True)
                observations[('codex',key)]=(n,c,o)
                if model: models.add(model)
            if kind=='assistant' and not evt.get('isSidechain'):
                m=evt.get('message') or {}
                if not m.get('id'): continue
                sample=claude(m.get('usage'))
                if sample:
                    observations[('claude',m['id'])]=sample
                    if label(m.get('model')): models.add(m['model'])
    if len(models)>1: model='mixed'
    elif models: model=next(iter(models))
    meta={k:v for k,v in dict(model=model,effort=effort).items() if v}
    if observations:
        a,b,c=zip(*observations.values())
        meta.update(usage=[sum(a),sum(b)],output=sum(c) if all(map(valid,c)) else None,calls=len(a))
    return meta


def observation(ide,prompt,model=None,effort=None):
    kind,how=task(prompt)
    return dict(id=secrets.token_hex(6),ts=time.time(),ide=ide,kind=kind,classification=how,
                model=label(model),effort=label(effort),version=VERSION,usage=None)


def folder(root):
    return HOME/hashlib.sha256(str(root.resolve()).encode()).hexdigest()[:24]


def append(dest,row):
    dest.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
    with (dest.parent/'lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        with dest.open('a') as f: f.write(json.dumps(row)+'\n')


def unbound(project,task_data,seconds,ok,sample,links=None):
    item=next((x for x in json.loads((HOME/'projects.json').read_text()) if x['id']==project),None)
    if not item: return
    row=observation('unbound',task_data.get('title',''),'Unbound 1.4 8-bit','xhigh')
    row.update(wall_ms=round(seconds*1000),completed=bool(ok),attempt=task_data.get('attempt'),source='worker')
    row.update(links or {})
    row['ts']-=seconds
    usage=claude(sample)
    if usage: row.update(usage=list(usage[:2]),output=usage[2])
    append(folder(Path(item['root']))/'turns.jsonl',row)
    refresh()


def refresh():
    # Rebuild outside the inference path. The view is a snapshot, no listening server.
    import subprocess, sys
    script=Path(__file__).with_name('dashboard.py')
    if not script.is_file() or not (HOME/'projects.json').is_file(): return
    try:
        subprocess.Popen([sys.executable,'-B',str(script),'--html'],cwd=HOME,
            stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,
            start_new_session=True,close_fds=True)
    except OSError: pass
