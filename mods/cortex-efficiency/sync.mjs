import { readFileSync } from 'node:fs'
const {url,auth,body}=JSON.parse(readFileSync(0,'utf8'))
try {
  const response=await fetch(new URL('/insights',url),{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(11000),
    headers:{Authorization:auth,'Content-Type':'application/json'},body:JSON.stringify(body)
  })
  if(!response.ok) { console.error('Sync HTTP',response.status); process.exit(1) }
  process.stdout.write(JSON.stringify(await response.json()))
} catch { process.exitCode=1 }
