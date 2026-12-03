import type { IncomingMessage, ServerResponse } from 'node:http'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv, type Plugin } from 'vite'

function attachJudgeMiddleware(
  middlewares: {
    use: (
      path: string,
      fn: (req: IncomingMessage, res: ServerResponse, next: () => void) => void,
    ) => void
  },
  loadHandler: () => Promise<(req: unknown, res: unknown) => Promise<void>>,
) {
  middlewares.use('/api/judge/run', async (nodeReq, nodeRes) => {
    try {
      const chunks: Buffer[] = []
      for await (const chunk of nodeReq) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      }
      const raw = Buffer.concat(chunks).toString('utf8')
      let body: unknown
      if (raw) {
        try {
          body = JSON.parse(raw)
        } catch {
          body = raw
        }
      }
      const handler = await loadHandler()
      const req = {
        method: nodeReq.method,
        headers: nodeReq.headers,
        body,
        socket: nodeReq.socket,
      }
      const res = {
        statusCode: 200,
        status(code: number) {
          this.statusCode = code
          return this
        },
        setHeader(key: string, value: string) {
          nodeRes.setHeader(key, value)
        },
        json(data: unknown) {
          nodeRes.writeHead(this.statusCode, { 'Content-Type': 'application/json' })
          nodeRes.end(JSON.stringify(data))
        },
      }
      await handler(req, res)
    } catch (err) {
      console.error('[vite] /api/judge/run error:', err)
      if (!nodeRes.writableEnded) {
        nodeRes.writeHead(500, { 'Content-Type': 'application/json' })
        nodeRes.end(JSON.stringify({ error: 'Local judge server error.' }))
      }
    }
  })
}

function judgeApiPlugin(): Plugin {
  return {
    name: 'codepath-judge-api',
    configureServer(server) {
      attachJudgeMiddleware(server.middlewares, async () => {
        const mod = (await server.ssrLoadModule('/api/judge/run.ts')) as {
          default: (req: unknown, res: unknown) => Promise<void>
        }
        return mod.default
      })
    },
    configurePreviewServer(server) {
      attachJudgeMiddleware(server.middlewares, async () => {
        const { tsImport } = await import('tsx/esm/api')
        const mod = (await tsImport('./api/judge/run.ts', import.meta.url)) as {
          default: (req: unknown, res: unknown) => Promise<void>
        }
        return mod.default
      })
    },
  }
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  for (const [key, value] of Object.entries(env)) {
    if (process.env[key] === undefined) {
      process.env[key] = value
    }
  }

  return {
    plugins: [react(), tailwindcss(), judgeApiPlugin()],
    server: {
      host: '0.0.0.0',
      port: 3000,
      allowedHosts: true,
    },
    preview: {
      host: '0.0.0.0',
      port: 3000,
      allowedHosts: true,
    },
  }
})
