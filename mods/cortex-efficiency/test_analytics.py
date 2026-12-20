import json, tempfile, unittest, time
from pathlib import Path
from unittest.mock import patch
import antigravity, telemetry as t, dashboard as d

class Analytics(unittest.TestCase):
    def setUp(self):
        folder=tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root=Path(folder.name).resolve()
        self.p=self.root/'transcript.jsonl'
        self.item=dict(root=str(self.root),id='p',name='demo')
        (self.root/'projects.json').write_text(json.dumps([self.item]))
        for mock in [patch.object(t,'HOME',self.root),patch.object(t,'refresh')]:
            mock.start()
            self.addCleanup(mock.stop)

    def test_codex_duplicate_and_offset(self):
        prefix='{}\n'
        info=dict(total_token_usage={'total_tokens':100},last_token_usage=dict(total_tokens=50,cached_input_tokens=30,output_tokens=9))
        context=dict(type='turn_context',payload=dict(model='codex-A',effort='high'))
        token=dict(type='event_msg',payload=dict(type='token_count',info=info))
        self.p.write_text(prefix+'\n'.join(map(json.dumps,[context,token,token])))
        result=t.measure(self.p,len(prefix))
        self.assertEqual(result,dict(model='codex-A',effort='high',usage=[50,30],calls=1,output=9))
        self.assertEqual(t.measure(self.p,10000),{})

    def test_claude_last_usage_by_id(self):
        def msg(n):return json.dumps(dict(type='assistant',message=dict(model='sonnet',id='a',
            usage=dict(input_tokens=7,cache_creation_input_tokens=3,cache_read_input_tokens=4,output_tokens=n))))
        self.p.write_text(msg(1)+'\n'+msg(12))
        self.assertEqual(t.measure(self.p,0),dict(model='sonnet',usage=[26,4],output=12,calls=1))

    def test_unbound(self):
        t.unbound('p',dict(title='[plan] private'),2,True,dict(input_tokens=12,output_tokens=3))
        row=next(d.rows(self.root))
        self.assertEqual((row['kind'],row['usage'],row['wall_ms']),('plan',[15,0],2000))
        self.assertNotIn('private',json.dumps(row))
        self.assertNotIn('quality',row)
        t.append(self.root/'grades.jsonl',dict(id=row['id'],quality='fail',kind='routine'))
        self.assertEqual(next(d.rows(self.root))['quality'],'fail')

    def test_ag(self):
        with patch.object(antigravity.meter,'config',return_value=(self.root,self.item)):
            event=dict(conversationId='abc',cwd=str(self.root),modelName='model1',lastUserInput='[review] secret',hookEventName='PreInvocation')
            antigravity.record(event)
            antigravity.record(event)
            event.update(hookEventName='Stop')
            antigravity.record(event)
            antigravity.record(event)
        rows=list(d.rows(self.root))
        self.assertEqual(len(rows),1)
        self.assertEqual((rows[0]['calls'],rows[0]['kind'],rows[0]['usage']),(2,'review',None))
        self.assertNotIn('secret',json.dumps(rows))

    def test_redaction(self):
        row=t.observation('codex','[plan] do not store this')
        row.update(model='</script><script>bad',paths=['sensitive.ts'],confirmed=['xxx'])
        t.append(t.folder(self.root)/'turns.jsonl',row)
        page=d.render(self.root).read_text()
        for raw in ['do not store this','sensitive.ts','</script><script>bad','/*CORTEX_DATA*/']:
            self.assertNotIn(raw,page)

    def test_history(self):
        file=t.folder(self.root)/'turns.jsonl'
        t.append(file,t.observation('codex','review'))
        with file.open('a') as f:
            f.write(json.dumps(dict(irrelevant='a'*2100000))+'\ninvalid\n')
        t.append(file,t.observation('claude','[routine]'))
        self.assertEqual(len(list(d.rows(self.root))),2)
