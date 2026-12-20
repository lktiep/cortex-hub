import unittest, tempfile, subprocess, json
from pathlib import Path
from unittest.mock import patch
import telemetry, continuity as c, meter


class Continuity(unittest.TestCase):
    def setUp(self):
        t=tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.root=Path(t.name).resolve()
        self.item={'root':str(self.root),'id':'one','worktrees':True}
        self.p=self.root/'deploy.md'
        self.p.write_text('v1')
        self.db=self.root/'db'
        self.db.mkdir()
        (self.db/'projects.json').write_text(json.dumps([self.item]))
        for m in (patch.object(telemetry,'HOME',self.db),patch.object(meter,'HOME',self.db),patch.object(telemetry,'refresh')):
            m.start()
            self.addCleanup(m.stop)
        self.git('init','-q')
        self.git('add','deploy.md')
        self.git('-c','user.name=QA','-c','user.email=qa@example.org','commit','-qm','test')
        self.fact=dict(id='kdoc-12345678',author='codex',files=['deploy.md'],sha=c.git(self.root,'rev-parse','HEAD'),
                       ref='HEAD',topic='deploy',title='Deploy',body='Verified playtest procedure',project='one')
        c.save(self.root,self.item,self.fact)

    def git(self,*args):
        return subprocess.check_output(['git','-C',str(self.root),*args])

    def test_cross(self):
        a,brief=c.recall(self.root,self.item,'phát hành production',[],'claude')
        self.assertIn(self.fact['body'],brief)
        self.assertEqual(a['cross'],[self.fact['id']])
        c.tool(a,'Read',{},['deploy.md'])
        c.finish(a,'kdoc-12345678')
        self.assertTrue(a['source_reads'])
        self.assertEqual(a['mentioned'],[self.fact['id']])
        self.assertNotIn('deploy.md',json.dumps(a))
        self.assertEqual(c.recall(self.root,{'id':'two'},'deploy',[],'claude')[1],'')

    def test_stale(self):
        self.p.write_text('changed')
        row,text=c.recall(self.root,self.item,'deploy',[],'claude')
        self.assertTrue(row['stale'])
        self.assertNotIn(self.fact['body'],text)
        self.assertFalse(row['recall'])

    def test_linked_worktree(self):
        work=self.root/'tree'
        self.git('worktree','add','--detach','-q',str(work))
        self.assertEqual(meter.config(work),(work,self.item))
        self.assertTrue(c.recall(work,self.item,'deploy',[],'codex')[0]['recall'])

    def test_contribution(self):
        args=dict(projectId='one',files=['deploy.md'],title='test',content='Only use isolated test services')
        event=dict(tool_input=args,tool_name='mcp__cortex_knowledge_store',tool_response={'id':'kdoc-87654321'})
        c.remember_tool(self.root,self.item,'claude',event)
        self.assertIn(args['content'],c.recall(self.root,self.item,'kiểm thử',[],'codex')[1])
        event['tool_response']={'isError':True,'id':'kdoc-abcdef12'}
        c.remember_tool(self.root,self.item,'claude',event)
        self.assertEqual(len(c.facts(self.item)),2)

    def test_feedback(self):
        record=dict(id='x',topics=['deploy'],confirmed=[meter.digest('deploy.md')])
        self.assertFalse(c.related(self.item,['deploy'],['deploy.md'],[record],self.root))
        telemetry.append(self.db/'grades.jsonl',dict(id='x',quality='pass'))
        self.assertEqual(c.related(self.item,['deploy'],['deploy.md'],[record],self.root),['deploy.md'])
        telemetry.append(self.db/'grades.jsonl',dict(id='x',quality='fail'))
        self.assertFalse(c.related(self.item,['deploy'],['deploy.md'],[record],self.root))
