/**
 * Local harness for api/judge/run.ts — lets scripts/verify-judge.mjs test
 * the serverless function without deploying.
 *
 * Run:  npx tsx scripts/serve-judge.mjs
 * Env:  JUDGE_LOCAL_PORT (default 8787), plus the same env vars the
 *       function needs (see api/judge/run.ts header).
 *
 * The handler is a plain Node (req, res) function, so this file just adapts
 * an http server to that shape. It is NOT part of the deployed app.
 */
import { createServer } from 'node:http'

const { default: handler } = await import('../api/judge/run.ts')

const port = Number(process.env.JUDGE_LOCAL_PORT ?? 8787)

const server = createServer(async (nodeReq, nodeRes) => {
  const chunks = []
  for await (const chunk of nodeReq) chunks.push(chunk)
  const raw = Buffer.concat(chunks).toString('utf8')
  let body
  if (raw) {
    try {
      body = JSON.parse(raw)
    } catch {
      body = raw
    }
  }
  const req = {
    method: nodeReq.method,
    headers: nodeReq.headers,
    body,
    socket: nodeReq.socket,
  }
  const res = {
    statusCode: 200,
    status(code) {
      this.statusCode = code
      return this
    },
    setHeader(key, value) {
      nodeRes.setHeader(key, value)
    },
    json(data) {
      nodeRes.writeHead(this.statusCode, { 'Content-Type': 'application/json' })
      nodeRes.end(JSON.stringify(data))
    },
  }
  try {
    await handler(req, res)
  } catch (err) {
    console.error('[serve-judge] handler threw:', err)
    if (!nodeRes.writableEnded) {
      nodeRes.writeHead(500, { 'Content-Type': 'application/json' })
      nodeRes.end(JSON.stringify({ error: 'Local judge server error.' }))
    }
  }
})

server.listen(port, () => {
  console.log(`[serve-judge] listening on http://localhost:${port}`)
})
