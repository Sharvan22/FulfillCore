import http from 'node:http'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { log, sleep, closeDb, Problem, heartbeat } from './runtime.js'
import { queues, queueName, connectBroker, routes } from './broker.js'
import { register, jobs, jobTime } from './metrics.js'
import { consume, recordFailure } from './domain/jobs.js'

const worker = randomUUID()
const selected = process.env.WORKER_QUEUES?.split(',') || queues.filter((q) => q !== 'dead')
if (selected.some((q) => q === 'dead' || !queues.includes(q))) throw new Error('Invalid queue selection')
const concurrency = z.coerce
  .number()
  .int()
  .min(1)
  .max(64)
  .parse(process.env.WORKER_CONCURRENCY || 4)
// RabbitMQ prefetch applies per consumer. Cap active transactions across all selected queues too.
const active = new Set()
async function withSlot(run) {
  while (active.size >= concurrency) await Promise.race(active)
  const task = run()
  active.add(task)
  try {
    await task
  } finally {
    active.delete(task)
  }
}
const envelope = z.object({
  event_id: z.string().uuid(),
  organization_id: z.string().uuid(),
  aggregate_id: z.string().uuid(),
  type: z.string(),
  version: z.literal(1),
  attempt: z.number().int().nonnegative()
})
let stopping = false
process.on('SIGTERM', () => {
  stopping = true
})
process.on('SIGINT', () => {
  stopping = true
})
const server = http
  .createServer(async (req, res) => {
    if (req.url !== '/metrics') {
      res.writeHead(404)
      return res.end()
    }
    res.setHeader('Content-Type', register.contentType)
    res.end(await register.metrics())
  })
  .listen(Number(process.env.WORKER_METRICS_PORT ?? 9101))
while (!stopping) {
  let broker
  const running = new Set()
  try {
    broker = await connectBroker()
    const { ch, conn } = broker
    let closed = false
    conn.on('close', () => {
      closed = true
    })
    ch.on('close', () => {
      closed = true
    })
    await ch.prefetch(concurrency)
    const tags = []
    for (const queue of selected) {
      const tag = await ch.consume(
        queueName(queue),
        (msg) => {
          if (!msg) {
            closed = true
            return
          }
          async function handle() {
            const end = jobTime.startTimer({ queue })
            try {
              let event
              try {
                event = envelope.parse(JSON.parse(msg.content))
                if (routes[event.type] !== queue) throw new Error('Invalid route')
              } catch {
                ch.reject(msg, false)
                jobs.inc({ queue, result: 'invalid' })
                return
              }
              let result
              try {
                result = await consume(event, worker, msg.fields.redelivered)
              } catch (e) {
                if (e instanceof Problem && [400, 404].includes(e.status)) {
                  ch.reject(msg, false)
                  return
                }
                result = await recordFailure(event, e)
              }
              log.info(
                {
                  worker,
                  queue,
                  event_id: event.event_id,
                  cid: msg.properties.correlationId,
                  result,
                  redelivered: msg.fields.redelivered
                },
                'delivery'
              )
              // consume() resolved only after PostgreSQL committed. Exit without basic.ack.
              if (result === 'crash_after_commit') process.exit(86)
              ch.ack(msg)
              jobs.inc({ queue, result })
            } catch (e) {
              log.warn({ code: e.code }, 'delivery interrupted')
              closed = true
            } finally {
              end()
            }
          }
          const task = withSlot(handle).finally(() => running.delete(task))
          running.add(task)
        },
        { noAck: false }
      )
      tags.push(tag.consumerTag)
    }
    log.info({ worker, queues: selected }, 'consumers ready')
    while (!stopping && !closed) {
      await heartbeat()
      await sleep(150)
    }
    if (!closed) for (const tag of tags) await ch.cancel(tag)
  } catch (e) {
    log.warn({ code: e.code }, 'worker reconnecting')
  } finally {
    await Promise.allSettled(running)
    await broker?.conn.close().catch(() => {})
  }
  if (!stopping) await sleep(800)
}
server.close()
await closeDb()
