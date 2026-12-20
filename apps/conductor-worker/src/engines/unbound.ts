import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { compactHistory, record } from './unbound-context.js';

export const narrowReads = '\nCortex: Use Grep for identifiers, then Read with offset and limit (about 40 lines). Broad reads may show only excerpts. Reuse visible lines. Do not repeat unchanged reads. Verify exact context before editing.';

export async function startBudget(endpoint: string, query: string, maxInput = 360000) {
  const origin = new URL(endpoint);
  if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' || origin.pathname !== '/' ||
    origin.username || origin.password || origin.search || origin.hash) throw new Error('Expected local Splash HTTP origin');
  if (!Number.isSafeInteger(maxInput) || maxInput < 1) throw new Error('Invalid input budget');
  const secret = '/' + randomBytes(24).toString('hex');
  const stats = { input: 0, requests: 0, peakRedirects: 0, duplicates: 0, savedChars: 0, stopped: false };
  const server = createServer(async (req, res) => {
    const fail = (code: number, message: string) => {
      if (res.headersSent) return res.destroy();
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message } }));
    };
    const path = req.url?.split('?')[0];
    const count = path === secret + '/v1/messages/count_tokens';
    if (req.method !== 'POST' || (!count && path !== secret + '/v1/messages')) return fail(404, 'Not found');
    if (stats.stopped) return fail(400, 'Cortex input budget reached. Request review.');
    const ctl = new AbortController();
    res.once('close', () => ctl.abort());
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const part of req) {
        size += part.length;
        if (size > 16 * 1024 * 1024) return fail(413, 'Request too large');
        chunks.push(part);
      }
      const body: unknown = JSON.parse(Buffer.concat(chunks).toString());
      if (!record(body) || typeof body.model !== 'string' || !/unbound/i.test(body.model)) return fail(400, 'Unbound only');
      const saving = compactHistory(body, query);
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      for (const name of ['x-api-key','authorization','anthropic-version','anthropic-beta']) {
        const value = req.headers[name];
        if (typeof value === 'string') headers[name] = value;
      }
      const post = (route: string, data: unknown) => fetch(origin.origin + route, {
        method: 'POST', headers, body: JSON.stringify(data), redirect: 'error', signal: ctl.signal,
      });
      const counter = await post('/v1/messages/count_tokens', {
        model: body.model, messages: body.messages, system: body.system, tools: body.tools, thinking: body.thinking,
      });
      const usage: unknown = await counter.json();
      if (!counter.ok || !record(usage) || typeof usage.input_tokens !== 'number' ||
        !Number.isSafeInteger(usage.input_tokens) || usage.input_tokens <= 0) return fail(400, 'Splash token count unavailable');
      if (count) { res.setHeader('Content-Type','application/json'); res.end(JSON.stringify(usage)); return; }
      if (stats.input + usage.input_tokens > maxInput) {
        stats.stopped = true;
        return fail(400, 'Cortex input budget reached. Request review.');
      }
      stats.requests++;
      stats.peakRedirects = Math.max(stats.peakRedirects, saving.redirects);
      stats.input += usage.input_tokens;
      stats.duplicates += saving.duplicates;
      stats.savedChars += saving.before - saving.after;
      const result = await post('/v1/messages', body);
      res.writeHead(result.status, { 'Content-Type': result.headers.get('content-type') ?? 'application/json' });
      if (result.body) {
        for await (const chunk of result.body) {
          if (!res.write(chunk)) await once(res, 'drain', { signal: ctl.signal });
        }
      }
      res.end();
    } catch { fail(400, 'Local Splash request failed'); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Local budget listener unavailable');
  return { url: 'http://127.0.0.1:' + addr.port + secret, stats,
    close() { server.close(); server.closeAllConnections(); } };
}
