"""Explicit import of the local harness lab. No prompts, responses or raw paths exported."""
from pathlib import Path
import csv, json, sys, time, os, collections
import telemetry

def export(lab):
    data=[]
    for r in csv.DictReader((lab/'ab2/metrics.csv').open(encoding='utf-8-sig')):
        if r['trial']!='chính': continue
        a,k,v=r['agent'],r['task'],r['arm']
        f=lab/f'ab2/{a}-{k}-{v}.json'
        model=json.loads(f.read_text()).get('model') or None
        data.append(dict(ide=a,kind='code',version=v,case=k,project=r['repo'],model=model,
             effort={'claude':'medium','codex':'medium','unbound':'xhigh'}.get(a),id=f'ab2-{a}-{k}-{v}',ts=f.stat().st_mtime,
             usage=[int(r['total']),int(r['cache'])],output=int(r['output']),lookup=int(r['lookup']),
             wall_ms=round(float(r['wall'])*1000),tools=int(r['tools']),quality='pass' if int(r['solved']) else 'fail',
             evidence='checks',passed=int(r['passed']),checks=int(r['checks']),dataset='ab2'))
    groups=collections.defaultdict(list)
    for r in csv.DictReader((lab/'ab4/metrics.csv').open()):
        if r['after']=='True': groups['AB4',r['task']].append((r,r['engine'],r['round']))
    for r in csv.DictReader((lab/'ab5/metrics.csv').open()):
        if r['group'] not in ('freeze','market'):
            groups['AB5',r['task']].append((r,r['engine'],r['group']+r['round']))
    for f in (lab/'ab6/trial/market').glob('*-?-?.json'):
        engine,rd,_=f.stem.split('-')
        groups['AB6','market'].append((json.loads(f.read_text()),engine,rd))
    for (v,k),rows in groups.items():
        wall=collections.defaultdict(float)
        for r,engine,rd in rows:
            key=rd,engine=='unbound'
            wall[key]=max(wall[key],float(r['wall']))
        total,cache,output=[sum(int(r[x]) for r,_,_ in rows) for x in ('total','cache','output')]
        data.append(dict(ide='team',kind='code',version=v,case=k,project=os.getenv('CORTEX_BENCH_PROJECT','team-project'),model='mixed',
          id=v+'-'+k,ts=(lab/v.lower()/'RESULTS.md').stat().st_mtime,usage=[total,cache],output=output,
          wall_ms=round(sum(wall.values())*1000),dataset='team',calls=len(rows)))
    assert len(data)==61 and len({r['id'] for r in data})==61
    return data


if __name__=='__main__':
    os.umask(0o077)
    (telemetry.HOME/'benchmark.json').write_text(json.dumps(export(Path(sys.argv[1]))))
