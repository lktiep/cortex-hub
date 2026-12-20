import { it, expect } from 'vitest'
import { mergeFiles, synopsis, rankedFiles } from './file-recall.js'
it('keeps the baseline on fallback and prioritizes agreement without dropping secondary chunks', async () => {
  const hit = (filePath: string) => ({ filePath, score: 1 })
  const base = [hit('a'), hit('b'), hit('a')]
  expect(mergeFiles(base, [], [])).toBe(base)
  expect(mergeFiles(base, [hit('b'), hit('c')], ['b', 'c']).map((h) => h.filePath)).toEqual([
    'b',
    'a',
    'c',
    'a',
  ])
  expect(await rankedFiles('absent', 'main', 'thu hoạch')).toEqual([])
})
it('retains identifiers in bounded summaries', () => {
  const summary = synopsis('src/foo.ts', '// comment\nexport function test() {}\n'.repeat(100))
  expect(summary).toContain('export function test')
  expect(summary.length).toBeLessThan(1100)
})
