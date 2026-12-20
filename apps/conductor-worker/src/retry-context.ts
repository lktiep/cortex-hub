import { createHash } from 'node:crypto';
import type { AssignedTask, TaskResult } from '@cortex/shared-types';
import { git } from './git.js';
import type { Brief } from './auto-context.js';

export function failureTests(output = ''): string[] {
  const lines = output.split('\n').filter(line => /FAIL|×|❯|error/i.test(line)).join('\n');
  const names = lines.match(/[\w./-]{1,160}\.(?:test|spec)\.[cm]?[jt]sx?\b/g) ?? [];
  return [...new Set(names.filter(p => !p.startsWith('/') && !p.includes('..')))].slice(0, 3);
}

function key(task: AssignedTask) {
  return createHash('sha256').update(JSON.stringify([task.id, task.title, task.description, task.baseBranch, task.files])).digest('hex');
}

export async function retryRecord(task: AssignedTask, cwd: string, brief: Brief) {
  const head = await git(['rev-parse', 'HEAD'], { cwd });
  return { key: key(task), head: head.stdout.trim(), paths: brief.paths.slice(0, 10) };
}

export async function retryContext(task: AssignedTask, cwd: string) {
  const last = task.context['lastFailure'] as TaskResult['retryContext'] | undefined;
  if (!last || last.key !== key(task) || last.attempt !== task.attempt - 1) return;
  const files = Array.isArray(last.tests) ? last.tests.filter(f => typeof f === 'string' &&
    /^[\w./-]{1,160}\.(test|spec)\.[cm]?[jt]sx?$/.test(f) && !f.includes('..')).slice(0, 3) : [];
  const note = 'Previous attempt: ' + (last.kind === 'tests' ? 'tests failed' : 'worker failure') +
    (files.length ? ' in ' + files.join(', ') : '') + '. Check the cause and rerun verification.';
  if (task.files.length || !Array.isArray(last.paths) || !last.paths.length) return { note };
  const head = await git(['rev-parse', 'HEAD'], { cwd });
  if (head.code !== 0 || head.stdout.trim() !== last.head) return { note };
  return { note, hits: last.paths.slice(0, 10).map(path => ({ path })) };
}
