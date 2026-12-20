import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AssignedTask } from '@cortex/shared-types';
import { afterEach, expect, it } from 'vitest';
import { prepareBrief } from './auto-context.js';
import { excerptBudget } from './local-evidence.js';
import { retryContext, retryRecord } from './retry-context.js';

const dirs: string[] = [];
afterEach(() => { for (const cwd of dirs.splice(0)) rmSync(cwd, { recursive: true, force: true }); });
function setup() {
  const cwd = mkdtempSync(join(tmpdir(), 'retry-'));
  dirs.push(cwd);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@test.local', ...args], { cwd });
  git('init', '-q');
  writeFileSync(join(cwd, 'main.ts'), 'export function combineBonus() { return 2 }\nconst secret = "private"');
  git('add', '.');
  git('commit', '-qm', 'initial');
  const task = { id: 'a', title: 'Fix combineBonus', description: '', files: [], context: { adaptiveContext: true },
    baseBranch: 'main', route: { model: 'unbound' }, attempt: 1 } as unknown as AssignedTask;
  return { cwd, task, git };
}
it('limits Unbound excerpts without extending the explicit scope', async () => {
  const { task, cwd } = setup();
  const b = await prepareBrief({ ...task, files: ['main.ts'] }, cwd, undefined, new AbortController().signal, true);
  expect(b.paths).toEqual(['main.ts']);
  expect(b.text).toContain('combineBonus');
  expect(b.text).not.toContain('private');
  expect(excerptBudget('unbound8', 4, false)).toBeLessThan(excerptBudget('sonnet', 4, false));
  expect(excerptBudget('unbound8', 4, true)).toBeGreaterThan(excerptBudget('unbound8', 4, false));
});
it('reuses only an immediately preceding matching task and HEAD, retaining safe failure hints on drift', async () => {
  const { task, cwd, git } = setup();
  const record = await retryRecord(task, cwd, { source: 'search', paths: ['main.ts'], text: 'not persisted' });
  expect(record).not.toHaveProperty('text');
  const next = { ...task, attempt: 2, context: { lastFailure: { ...record, attempt: 1, kind: 'tests',
    tests: ['foo.test.ts', 'bad prompt', '../private.test.ts'] } } };
  const retry = await retryContext(next, cwd);
  expect(retry?.hits).toEqual([{ path: 'main.ts' }]);
  expect(retry?.note).toContain('foo.test.ts');
  expect(retry?.note).not.toMatch(/private|bad prompt/);
  expect(await retryContext({ ...next, title: 'different' }, cwd)).toBeUndefined();
  expect(await retryContext({ ...next, attempt: 3 }, cwd)).toBeUndefined();
  git('commit', '--allow-empty', '-qm', 'advance');
  expect((await retryContext(next, cwd))?.hits).toBeUndefined();
  expect((await retryContext(next, cwd))?.note).toContain('tests failed');
});
