import express from 'express'
import helmet from 'helmet'
import { randomUUID } from 'node:crypto'
import { db, redis, log } from './runtime.js'
import { connectBroker, queues, queueName } from './broker.js'
import { latency, errors, depth, register } from './metrics.js'

export function makeApp(install = () => {}) {
  const app = express()
  app.disable('x-powered-by')
  app.set('trust proxy', 1)
  app.use(helmet())
  app.use((req, res, next) => {
    const incoming = req.get('x-correlation-id') || ''
    req.cid = /^[\w.-]{1,100}$/.test(incoming) ? incoming : randomUUID()
    res.set('x-correlation-id', req.cid)
    const end = latency.startTimer()
    res.on('finish', () => {
      const route = req.route?.path ?? 'unmatched'
      end({ method: req.method, route, status: res.statusCode })
      if (res.statusCode >= 400) errors.inc({ status: res.statusCode })
      if (!['/live', '/ready', '/metrics'].includes(route))
        log.info({ cid: req.cid, route, status: res.statusCode }, 'request')
    })
    next()
  })
  app.get('/live', (_req, res) => res.json({ status: 'live' }))
  let broker
  let connecting
  async function getBroker() {
    if (!broker) {
      connecting ??= connectBroker()
        .then((value) => {
          broker = value
          value.conn.once('close', () => {
            broker = undefined
          })
          value.ch.once('close', () => {
            if (broker === value) {
              broker = undefined
              value.conn.close().catch(() => {})
            }
          })
          return value
        })
        .finally(() => {
          connecting = undefined
        })
      return connecting
    }
    return broker
  }
  app.get('/ready', async (_req, res) => {
    try {
      await Promise.all([
        db.$queryRaw`SELECT 1`,
        redis.ping(),
        getBroker().then((b) => b.ch.checkQueue(queueName('payment')))
      ])
      res.json({ status: 'ready', postgres: 'up', redis: 'up', rabbitmq: 'up' })
    } catch {
      res.status(503).json({ status: 'unavailable' })
    }
  })
  app.get('/metrics', async (_req, res, next) => {
    try {
      const { ch } = await getBroker()
      for (const queue of queues) depth.set({ queue }, (await ch.checkQueue(queueName(queue))).messageCount)
      res.type(register.contentType).send(await register.metrics())
    } catch (e) {
      next(e)
    }
  })
  app.use(
    express.json({
      limit: '64kb',
      verify: (req, _res, buf) => {
        if (req.path.startsWith('/webhooks/')) req.rawBody = buf
      }
    })
  )
  install(app)
  app.use((_req, res) => res.status(404).json({ error: 'Not found' }))
  app.use((err, req, res, _next) => {
    const status = err.name === 'ZodError' ? 400 : err.code === 'P2002' ? 409 : err.status || 500
    if (status >= 500) log.error({ cid: req.cid, code: err.code, name: err.name }, 'request failed')
    res
      .status(status)
      .json({
        error:
          status >= 500
            ? 'Service error'
            : err.code === 'P2002'
              ? 'Duplicate resource'
              : err.name === 'ZodError'
                ? 'Invalid input'
                : err.message,
        correlation_id: req.cid
      })
  })
  app.locals.close = async () => {
    if (broker) await broker.conn.close()
  }
  return app
}
