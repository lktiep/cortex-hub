import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { patchRisk, reviewDiff } from './review-diff.js';

it('limits a second review to the descendant delta, classifying the entire patch', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'review-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Reviewer', '-c', 'user.email=r@test.local', ...args], { cwd, encoding: 'utf8' }).trim();
  const name = 'packages/client/src/ui/Panel.tsx';
  const save = (line: string) => {
    writeFileSync(join(cwd, name), line);
    git('add', '.');
    git('commit', '-qm', 'test');
    return git('rev-parse', 'HEAD');
  };
  try {
    git('init', '-q');
    mkdirSync(join(cwd, 'packages/client/src/ui'), { recursive: true });
    const base = save('original');
    const first = save('first');
    const second = save('second');
    expect(await patchRisk(cwd, base, second, [name])).toBe('small-ui-or-docs');
    expect(await patchRisk(cwd, base, second, ['server/auth.ts'])).toBe('sensitive');
    const delta = await reviewDiff(cwd, first, second);
    expect(delta).toContain('-first');
    expect(delta).not.toContain('original');
    await expect(reviewDiff(cwd, second, first)).rejects.toThrow('ancestry');
    await expect(reviewDiff(cwd, '--help', second)).rejects.toThrow('commit IDs');
    const sensitive = save('fetch("/billing")');
    expect(await patchRisk(cwd, base, sensitive, [name])).toBe('sensitive');
    const big = save('a\n'.repeat(90));
    expect(await patchRisk(cwd, base, big, [name])).toBe('size');
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});
