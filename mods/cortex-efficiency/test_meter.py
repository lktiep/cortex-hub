import contextlib, io, tempfile, unittest
from unittest.mock import patch
import meter as m


class Meter(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = m.Path(tmp.name).resolve()
        self.root = root
        m.HOME = root
        m.subprocess.check_call(['git','init','-q',tmp.name])
        for p in ['itemSearch.ts','itemSearch.test.ts','secrets.ts']:
            (root/p).write_text('source')
        m.git(root,'add','.')
        (root/'projects.json').write_text(m.json.dumps([dict(root=str(root),guard=True)]))

    def fire(self,kind,**args):
        s = io.StringIO()
        with contextlib.redirect_stdout(s):
            m.main(dict(cwd=str(self.root),session_id='id',hook_event_name=kind,**args))
        return s.getvalue()

    def test_ops_preflight(self):
        config=dict(id='test',root=str(self.root),guard=True,ops_reference='kdoc-12345678')
        (self.root/'projects.json').write_text(m.json.dumps([config]))
        answer=dict(last_assistant_message='Không kết nối được máy chủ')
        self.assertIn('kdoc-12345678',self.fire('UserPromptSubmit',prompt='Kết nối Builder'))
        self.assertIn('"block"',self.fire('Stop',**answer))
        self.assertFalse(self.fire('Stop',**answer))
        self.fire('UserPromptSubmit',prompt='check SSH')
        self.fire('PostToolUse',tool_name='cortex_knowledge_search',tool_input={'id':'kdoc-12345678'})
        self.assertFalse(self.fire('Stop',**answer))
        self.assertNotIn('kdoc-12345678',self.fire('UserPromptSubmit',prompt='edit CSS'))
        self.assertFalse(self.fire('Stop',**answer))

    def test_gate(self):
        self.assertIn('itemSearch.ts',self.fire('UserPromptSubmit',prompt='itemSearch private prompt'))
        target = dict(tool_name='Edit',tool_input=dict(file_path='itemSearch.ts'))
        self.assertIn('deny',self.fire('PreToolUse',**target))
        read = dict(target,tool_name='Read')
        self.fire('PostToolUse',tool_response={'isError':True},**read)
        self.assertIn('deny',self.fire('PreToolUse',**target))
        self.fire('PostToolUse',**read)
        self.assertFalse(self.fire('PreToolUse',**target))
        self.fire('PostToolUse',**target)
        self.fire('Stop')
        self.fire('Stop')
        log = next(self.root.glob('*/turns.jsonl'))
        self.assertNotIn('private',log.read_text())
        self.assertNotIn('itemSearch',log.read_text())
        row = m.json.loads(log.read_text())
        self.assertEqual((row['read'], row['edited'], row['blocked']), (1,1,2))
        self.assertIsNone(row['usage'])

    def test_fallback(self):
        self.fire('UserPromptSubmit',prompt='itemSearch')
        self.fire('PostToolUse',tool_name='exec_command',tool_input={'cmd':'rg foo'})
        self.fire('PostToolUse',tool_name='exec_command',tool_input={'cmd':'cat other.ts'})
        self.assertFalse(self.fire('PreToolUse',tool_name='apply_patch'))
        self.assertIn('no file match',self.fire('UserPromptSubmit',prompt='missing'))
        self.assertFalse(self.fire('PreToolUse',tool_name='Write'))

    def test_rank(self):
        with patch.object(m,'lookup',return_value=[dict(path='../escape'),dict(path='secrets.ts'),dict(path='itemSearch.ts')]):
            history=[dict(confirmed=[m.digest('itemSearch.test.ts')])]
            paths,_,source=m.shortlist(self.root,{},'item search',history)
            self.assertEqual((source,paths),('hub',['itemSearch.test.ts','itemSearch.ts']))
            self.assertEqual(m.shortlist(self.root,{},'itemSearch',[])[0][0],'itemSearch.ts')

    def test_usage(self):
        p=self.root/'test.jsonl'
        for item in [dict(type='assistant',message=dict(id='id',usage=dict(input_tokens=7,output_tokens=3,cache_read_input_tokens=5))),
                     dict(type='event_msg',payload=dict(type='token_count',info=dict(total_token_usage=15,last_token_usage=dict(total_tokens=15,cached_input_tokens=5))))]:
            p.write_text((m.json.dumps(item)+'\n')*2)
            self.assertEqual(m.usage(p,0),[15,5])
            self.assertIsNone(m.usage(p,p.stat().st_size))
