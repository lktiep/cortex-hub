"""Opt-in project counters for the Cortex Insights dashboard."""
import collections, json, re, secrets, subprocess, time, tomllib
from pathlib import Path
from urllib.parse import urlsplit
import dashboard, continuity, telemetry as t

def label(value):
    return value if isinstance(value,str) and re.fullmatch(r'[\w.:+/-]{1,100}',value,re.ASCII) else 'unknown'

def aggregate(turns, checks, now):
    groups={}
    def bucket(event, labels):
        stamp=event.get('ts',0)
        if not isinstance(stamp,(int,float)) or not now-90*86400<=stamp<=now: return
        key=(time.strftime('%Y-%m-%d',time.localtime(stamp)),*labels)
        if key not in groups:
            groups[key]=dict(zip(('day','ide','model','kind','effort'),key))
            groups[key].update(dict.fromkeys('turns measured tokens cached timed ms graded passed checks hits stale graph memory'.split(),0))
        return groups[key]
    for event in turns:
        r=bucket(event,[label(event.get(k)) for k in ('ide','model','kind','effort')])
        if not r: continue
        r['turns']+=1
        usage=event.get('usage')
        if isinstance(usage,list) and len(usage)==2 and all(type(n)==int for n in usage) and 0<=usage[1]<=usage[0]:
            r['measured']+=1
            r['tokens']+=usage[0]
            r['cached']+=usage[1]
        ms=event.get('wall_ms')
        if type(ms)==int and ms>=0:
            r['timed']+=1
            r['ms']+=ms
        if event.get('quality') in ('pass','fail'):
            r['graded']+=1
            r['passed']+=int(event['quality']=='pass')
        for k,field in [('graph','graph_queries'),('memory','memory_queries')]:
            n=event.get(field)
            if type(n)==int and n>0: r[k]+=n
    for event in checks:
        r=bucket(event,['probe','recall','knowledge','none'])
        if r:
            for k,field in [('checks','notes'),('hits','good'),('stale','stale')]: r[k]+=event[field]
    return [groups[key] for key in sorted(groups,reverse=True)[:1500]]

def upload(item,rows,machine):
    args=tomllib.loads((Path.home()/'.codex/config.toml').read_text())['mcp_servers']['cortex-hub']['args']
    url=item['url']
    parts=urlsplit(url)
    if url not in args or parts.scheme!='https' or parts.path!='/mcp' or parts.username or parts.query or parts.fragment:
        raise ValueError('Untrusted destination')
    auth=next(x[15:] for x in args if x.startswith('Authorization: Bearer '))
    body=dict(projectId=item['id'],machine=machine,observed=round(time.time()*1000),rows=rows)
    raw=subprocess.check_output(['node',str(Path(__file__).with_name('sync.mjs'))],
        input=json.dumps(dict(url=url,auth=auth,body=body)).encode(),cwd=t.HOME,timeout=14)
    return json.loads(raw)

def main():
    items=json.loads((t.HOME/'projects.json').read_text())
    path=t.HOME/'machine-id'
    if not path.exists(): path.write_text(secrets.token_hex(16))
    turns=collections.defaultdict(list)
    for row in dashboard.rows(t.HOME): turns[row['project']].append(row)
    errors=0
    for item in items:
        if item.get('sync') is not True: continue
        try:
            name=item.get('name',Path(item['root']).name)
            if sum(i.get('name',Path(i['root']).name)==name for i in items)>1: raise ValueError('Ambiguous project')
            rows=aggregate(turns[name],dashboard.records(continuity.folder(item)/'recall-checks.jsonl'),time.time())
            ack=upload(item,rows,path.read_text().strip())
            if ack['received']!=len(rows): raise ValueError('Missing acknowledgement')
            print(item['id'],ack['received'],'groups synced',flush=True)
        except Exception as e:
            print(item['id'],type(e).__name__,flush=True)
            errors+=1
    return int(bool(errors))

if __name__=='__main__': raise SystemExit(main())
