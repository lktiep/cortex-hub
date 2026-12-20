import { once } from 'node:events';
import { createServer } from 'node:http';
import { describe, expect, it } from 'vitest';
import { compactHistory, focusRead } from './unbound-context.js';
import { startBudget } from './unbound.js';

function pair(id: string, text: string, name = 'Read') {
  return [
    { role: 'assistant', content: [{ type: 'tool_use', id, name, input: { file_path: 'test.ts' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] },
  ];
}

describe('local Unbound context', () => {
  it('scores symbols outside the first screen and keeps original line numbers', () => {
    const lines = Array.from({ length: 400 }, (_, i) => (i+1) + '→' +
      (i === 300 ? 'function computeBonus() {' : 'const other' + i + ' = false;'));
    const part = focusRead(lines.join('\n'), 'compute bonus', 1800);
    expect(part.length).toBeLessThanOrEqual(1800);
    expect(part).toContain('301→function computeBonus');
    expect(part).toContain('302→const other301');
  });

  it('elides identical reads only in the same mutation epoch', () => {
    const body = { messages: [...pair('a', 'first'), ...pair('b', 'first'), ...pair('c', 'edited', 'Edit'),
      ...pair('d', 'first'), ...pair('e', 'changed')] };
    const stats = compactHistory(body, 'task');
    expect(stats.duplicates).toBe(1);
    expect(JSON.stringify(body.messages[3])).toContain('identical Read');
    expect(JSON.stringify(body.messages[1])).toContain('first');
    expect(JSON.stringify(body.messages[7])).toContain('first');
    expect(JSON.stringify(body.messages[9])).toContain('changed');
  });

  it('preserves user text, binary data, and tool parameters', () => {
    const input = { role: 'user', content: 'z'.repeat(8000) };
    const media = { type: 'tool_result', tool_use_id: 'a', content: [{ type: 'image', data: input.content }] };
    const data = { messages: [input, ...pair('a', 'text'), { role: 'user', content: [media] }] };
    const original = JSON.stringify(data);
    compactHistory(data, 'abc');
    expect(JSON.stringify(data)).toBe(original);
  });

  it('bounds history and supports text block arrays', () => {
    const content = { type: 'text', text: 'a'.repeat(7000) + 'end' };
    const messages = [...pair('a', 'old'.repeat(3000)), pair('b', '', 'Bash')[0],
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'b', content: [content] }] }];
    const result = compactHistory({ messages }, 'task', 3000);
    expect(content.text).toContain('end');
    expect(result.after).toBeLessThan(3100);
    expect(result.before).toBe(16003);
  });

  it('refuses remote or ambiguous upstreams', async () => {
    for (const url of ['https://example.com', 'http://localhost:5000', 'http://127.0.0.1:80/other']) {
      await expect(startBudget(url, '', 100)).rejects.toThrow('local Splash');
    }
  });

  it('counts compacted requests before forwarding, stops on exhaustion and preserves SSE', async () => {
    let sent = 0;
    const upstream = createServer((req, res) => {
      if (req.url?.endsWith('/count_tokens')) return res.end('{"input_tokens":120}');
      sent++;
      res.setHeader('Content-Type', 'text/event-stream');
      res.end('data: hello\n\n');
    });
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    const addr = upstream.address();
    if (!addr || typeof addr === 'string') throw new Error();
    const b = await startBudget('http://127.0.0.1:' + addr.port, 'task', 180);
    try {
      const post = (path: string) => fetch(b.url + path, { method: 'POST',
        body: JSON.stringify({ model: 'unbound', messages: pair('abc', 'x'.repeat(9000)) }) });
      expect((await post('/v1/other')).status).toBe(404);
      expect((await post('/v1/messages/count_tokens')).status).toBe(200);
      expect(await (await post('/v1/messages?beta=true')).text()).toBe('data: hello\n\n');
      expect((await post('/v1/messages')).status).toBe(400);
      expect(b.stats).toMatchObject({ input: 120, requests: 1, stopped: true });
      expect(sent).toBe(1);
    } finally {
      b.close();
      upstream.close();
      upstream.closeAllConnections();
    }
  });
});

it('retains an identical prefix before a batch eviction and can reread evicted data', () => {
  const initial = { messages: [...pair('a', 'a'.repeat(6000)), ...pair('b', 'b'.repeat(6000))] };
  const next = structuredClone(initial);
  next.messages.push(...pair('c', 'c'.repeat(6000)));
  compactHistory(initial, 'task', 18000);
  compactHistory(next, 'task', 18000);
  expect(next.messages.slice(0, 4)).toEqual(initial.messages);
  const reread = { messages: [...pair('a', 'a'.repeat(5000)), ...pair('b', 'b'.repeat(5000)), ...pair('c', 'a'.repeat(5000))] };
  compactHistory(reread, 'task', 6000);
  expect(JSON.stringify(reread.messages[5])).toContain('a'.repeat(5000));
});
