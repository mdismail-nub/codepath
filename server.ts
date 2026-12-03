import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import express, { type NextFunction, type Request, type Response } from 'express'
import joinHandler from './api/contests/join.ts'
import judgeHandler from './api/judge/run.ts'

async function startServer() {
  const app = express()
  const port = Number(process.env.PORT ?? 3000)

  app.use('/api', express.json({ limit: '256kb' }))

  app.use('/api', (err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (err && typeof err === 'object' && 'status' in err && (err as { status?: number }).status === 400) {
      res.status(400).json({ error: 'Request body must be valid JSON.' })
      return
    }
    next(err)
  })

  app.all('/api/judge/run', async (req: Request, res: Response) => {
    try {
      await judgeHandler(req, res)
    } catch (err) {
      console.error('[server] /api/judge/run failed:', err)
      if (!res.headersSent) {
        res.status(500).json({ error: 'Judge server encountered an internal error.' })
      }
    }
  })

  app.all('/api/contests/join', async (req: Request, res: Response) => {
    try {
      await joinHandler(req, res)
    } catch (err) {
      console.error('[server] /api/contests/join failed:', err)
      if (!res.headersSent) {
        res.status(500).json({ error: 'Contest join server encountered an internal error.' })
      }
    }
  })

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite')
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    })
    app.use(vite.middlewares)
  } else {
    const distDir = resolve(process.cwd(), 'dist')
    if (existsSync(distDir)) {
      app.use(express.static(distDir))
      app.get('/{*splat}', (_req: Request, res: Response) => {
        res.sendFile(resolve(distDir, 'index.html'))
      })
    }
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`[codepath] server listening on http://0.0.0.0:${port}`)
  })
}

void startServer()
