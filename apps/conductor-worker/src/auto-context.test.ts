import { afterEach, expect, it, vi } from 'vitest';
import type { AssignedTask } from '@cortex/shared-types';
import { cortexLookup } from './auto-context.js';

const hub = { apiKey: 'private', mcpUrl: 'https://example.invalid/mcp' };
const signal = new AbortController().signal;
const task = {
  title: 'login', description: 'check', baseBranch: 'main',
  context: { cortexLocations: { projectId: 'p1', candidates: [{ path: 'a.ts' }] } },
} as unknown as AssignedTask;

afterEach(() => { vi.unstubAllGlobals(); });

it('reuses hints only within the registered project and scopes a fresh call to the base branch', async () => {
  const fetcher = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ result: { structuredContent: { candidates: [{ path: 'b.ts' }] } } }));
  vi.stubGlobal('fetch', fetcher);
  expect(await cortexLookup(hub, 'p1')(task, signal)).toEqual([{ path: 'a.ts' }]);
  expect(fetcher).not.toHaveBeenCalled();
  expect(await cortexLookup(hub, 'p2')(task, signal)).toEqual([{ path: 'b.ts' }]);
  const init = fetcher.mock.calls[0]?.[1];
  expect(init?.redirect).toBe('error');
  expect(JSON.parse(String(init?.body)).params.arguments).toEqual({
    query: 'login check', projectId: 'p2', branch: 'main', limit: 10, compact: true,
  });
});
