import { git } from './git.js';

const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const limit = 1024 * 1024;

// Fail closed on rewrites, unavailable commits, empty or truncated patches.
// A reviewer must explicitly request a fresh review when the chain breaks.
export async function reviewDiff(cwd: string, from: string, to: string): Promise<string> {
  if (!sha.test(from) || !sha.test(to) || from === to) throw new Error('Expected two distinct full Git commit IDs');
  const ancestor = await git(['merge-base', '--is-ancestor', from, to], { cwd });
  if (ancestor.code !== 0) throw new Error('Unverified review ancestry. Fetch history or start a fresh review.');
  const diff = await git(['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '-U3', from, to, '--'], { cwd });
  if (diff.code || !diff.stdout || Buffer.byteLength(diff.stdout) >= limit || /^Binary files /m.test(diff.stdout)) {
    throw new Error('Incomplete or empty diff. Inspect the commits manually.');
  }
  return diff.stdout;
}

export async function patchRisk(cwd: string, base: string, tip: string, paths: string[]) {
  // A single reviewer is reserved for small, presentation-only or documentation patches.
  if (!paths.length || paths.length > 3 || paths.some(p =>
    !/^(?:docs\/[\w./-]+\.md|(?:packages\/client|apps\/dashboard-web)\/src\/(?:ui|components)\/[\w./-]+\.(?:css|tsx))$/.test(p) ||
    /auth|permission|billing|wallet|checkout|payment|secret|security/i.test(p))) return 'sensitive';
  const parent = await git(['merge-base', base, tip], { cwd });
  if (parent.code) return 'unknown';
  try {
    const patch = await reviewDiff(cwd, parent.stdout.trim(), tip);
    if (/^(?:new file|deleted file|old mode|new mode|similarity index)/m.test(patch)) return 'structural';
    const lines = patch.split('\n').filter(line => /^[+-]/.test(line) && !/^(?:--- a|\+\+\+ b)\//.test(line));
    if (!lines.length || lines.length > 80) return 'size';
    if (lines.some(line => /\b(?:auth|token|secret|password|payment|purchase|permission|eval|exec|fetch|localStorage|innerHTML|dangerouslySetInnerHTML|postMessage|document\.cookie)\b|\.(?:post|put|delete|patch)\s*\(/i.test(line))) return 'sensitive';
    return 'small-ui-or-docs';
  } catch { return 'unknown'; }
}
