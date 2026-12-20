"""Generate a private static report. Never embed tool output or raw transcript data."""
import argparse, hashlib, json, os, time
from pathlib import Path
import telemetry as t
import continuity

os.umask(0o077)
FIELDS=set('id ts ide model effort kind classification source guard version count read edited blocked tools search hub_search calls first_hit_ms lookup wall_ms usage output completed topics recall cross stale source_reads mentioned question_signal memory_writes knowledge_writes memory_queries knowledge_queries graph_queries note_queries'.split())


def rows(home):
    grades={}
    for record in records(home/'grades.jsonl'):
        if 'id' in record: grades[record['id']]=record
    feedback={x['id']:x for x in records(home/'feedback.jsonl') if x.get('id')}
    for item in json.loads((home/'projects.json').read_text()):
        root=Path(item['root']).resolve()
        for r in records(t.folder(root)/'turns.jsonl'):
            if not isinstance(r.get('ts'),(float,int)) or not r.get('ide'): continue
            row={k:v for k,v in r.items() if k in FIELDS}
            row.setdefault('id',hashlib.sha256((str(root)+str(r['ts'])+r['ide']).encode()).hexdigest()[:12])
            row.update(project=item.get('name',root.name),dataset='live')
            if row['id'] in grades:
                g=grades[row['id']]
                row.update(quality=g['quality'],evidence='user')
                if g.get('kind'): row.update(kind=g['kind'],classification='user')
            if row['id'] in feedback:
                row['feedback']=feedback[row['id']]['result']
            yield row


def records(path):
    if not path.exists(): return
    with path.open() as f:
        for line in f:
            try: r=json.loads(line)
            except ValueError: continue
            if isinstance(r,dict): yield r


def render(home=t.HOME):
    import fcntl
    with (home/'render.lock').open('a') as guard:
        fcntl.flock(guard,fcntl.LOCK_EX)
        data=list(rows(home))
        bench=home/'benchmark.json'
        if bench.exists(): data.extend(json.loads(bench.read_text()))
        projects=[]
        for item in json.loads((home/'projects.json').read_text()):
            root=Path(item['root']).resolve()
            facts=[]
            for fact in continuity.facts(item):
                facts.append({k:fact[k] for k in ['topic','title','id','sha','ref','author','created']})
                facts[-1]['files']=len(fact['files'])
            projects.append(dict(name=item.get('name',root.name),facts=facts,checks=continuity.recall_check(root,item) or []))
        payload=json.dumps({'time':time.time(),'rows':data,'projects':projects},allow_nan=False).replace('<','\\u003c')
        page=Path(__file__).with_name('report.html').read_text().replace('/*CORTEX_DATA*/',payload)
        target=home/'report.html'
        tmp=target.with_suffix('.tmp')
        tmp.write_text(page)
        tmp.replace(target)
        css=Path(__file__).with_name('cortex.css')
        if css.exists():
            preview=target.with_name('cortex-preview.html')
            tmp.write_text(page.replace('</style>',css.read_text()+'\n</style>',1))
            tmp.replace(preview)
        return target


def main():
    cli=argparse.ArgumentParser()
    cli.add_argument('--html',action='store_true')
    cli.add_argument('--list',action='store_true')
    cli.add_argument('--rate',nargs=2,metavar=('ID','pass|fail|unknown'))
    cli.add_argument('--kind',choices=t.KINDS)
    cli.add_argument('--feedback',nargs=2,metavar=('ID','used|miss|repeat|asked|unknown'))
    args=cli.parse_args()
    if args.feedback:
        key,result=args.feedback
        if result not in ('used','miss','repeat','asked','unknown'): cli.error('Invalid feedback')
        matched=[x for x in rows(t.HOME) if x['id']==key]
        if len(matched)!=1: cli.error('Expected one live turn')
        if result=='used' and not matched[0].get('recall'): cli.error('No recorded recall')
        ids=matched[0].get('recall',[])
        proj=next(i['id'] for i in json.loads((t.HOME/'projects.json').read_text()) if i.get('name',Path(i['root']).name)==matched[0]['project'])
        t.append(t.HOME/'feedback.jsonl',dict(id=key,result=result,project=proj,fact=ids[0] if len(ids)==1 else None,ts=time.time()))
    if args.rate:
        key,quality=args.rate
        if quality not in ('pass','fail','unknown'): cli.error('Expected pass, fail or unknown')
        match=[r for r in rows(t.HOME) if r['id']==key]
        if len(match)!=1: cli.error('Expected one existing live turn ID')
        t.append(t.HOME/'grades.jsonl',dict(id=key,quality=quality,kind=args.kind or match[0].get('kind') if args.kind or match[0].get('classification')=='user' else None,ts=time.time()))
    if args.list or not (args.rate or args.html):
        for r in sorted(rows(t.HOME),key=lambda x:x['ts'])[-25:]:
            print(*(r.get(k) or '—' for k in ('id','project','ide','model','kind','quality')))
    print(render())


if __name__=='__main__': main()
