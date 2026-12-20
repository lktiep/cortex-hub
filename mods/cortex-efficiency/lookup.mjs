// Match the worker's stateless compact lookup. No CLI arguments or logging of credentials.
import {readFileSync} from 'node:fs'
try {
  const {url,auth,body} = JSON.parse(readFileSync(0, 'utf8'))
  const response = await fetch(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(2200),
    headers: {Authorization: auth, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream'},
    body: JSON.stringify(body)
  })
  if (!response.ok) throw Error()
  const data = await response.json()
  const hits = data?.result?.structuredContent?.candidates
  if (!Array.isArray(hits)) throw Error()
  process.stdout.write(JSON.stringify(hits.slice(0,10)))
} catch {
  process.exitCode = 1
}
