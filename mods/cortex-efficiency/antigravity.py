"""Observe invocation time, never copy messages or infer missing token counts."""
import json, os, sys, time
from pathlib import Path
import meter, telemetry, continuity


def record(event):
    if not event.get('cwd') or not event.get('conversationId'): return
    found=meter.config(Path(event['cwd']).resolve())
    if not found: return
    dest=telemetry.folder(Path(found[1]['root']))
    dest.mkdir(mode=0o700,exist_ok=True)
    key=meter.digest('antigravity'+event['conversationId'])
    state=dest/(key+'.agy')
    if event['hookEventName']=='PreInvocation':
        model=telemetry.label(event.get('modelName'))
        if state.exists() and time.time()-state.stat().st_mtime<21600:
            row=json.loads(state.read_text())
            if model!=row['model']: row['model']='mixed'
        else:
            row=telemetry.observation('antigravity',event.get('lastUserInput',''),model)
            row.update(calls=0,source='invocation')
            links,brief=continuity.recall(found[0],found[1],event.get('lastUserInput',''),[], 'antigravity')
            row.update(links)
            if brief: print(json.dumps(dict(injectSteps=[dict(userMessage=brief)])))
        row['calls']+=1
        tmp=state.with_suffix('.agy-tmp')
        tmp.write_text(json.dumps(row))
        tmp.replace(state)
    elif event['hookEventName']=='Stop' and state.exists():
        row=json.loads(state.read_text())
        row['wall_ms']=round(1000*(time.time()-row['ts']))
        continuity.finish(row)
        telemetry.append(dest/'turns.jsonl',row)
        state.unlink(missing_ok=True)
        telemetry.refresh()


if __name__=='__main__':
    try: record(json.load(sys.stdin))
    except Exception: print('Cortex metrics unavailable',file=sys.stderr)
