import unittest
from sync import aggregate

class SyncTest(unittest.TestCase):
    def test_coverage(self):
        rows=aggregate([dict(ts=99,prompt='private',usage=[100,20],quality='pass',wall_ms=80),
                        dict(ts=98),dict(ts=-10000000)],
                       [dict(ts=99,notes=3,good=1,stale=1)],100)
        self.assertNotIn('private',str(rows))
        self.assertEqual(len(rows),2)
        self.assertEqual([sum(r[k] for r in rows) for k in
            'turns measured tokens cached timed ms graded passed checks hits stale'.split()],
            [2,1,100,20,1,80,1,1,3,1,1])
