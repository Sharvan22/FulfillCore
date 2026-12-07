import { db, log, closeDb, sleep, heartbeat } from './runtime.js'
import { connectBroker, routes, queueName } from './broker.js'
let stopping = false
process.on('SIGTERM', () => {
  stopping = true
})
process.on('SIGINT', () => {
  stopping = true
})

function publish(ch, e) {
  const body = Buffer.from(
    JSON.stringify({
      event_id: e.id,
      organization_id: e.org_id,
      aggregate_id: e.order_id,
      type: e.type,
      version: e.version,
      correlation_id: e.correlation_id,
      timestamp: e.created_at,
      attempt: e.attempt,
      payload: e.payload
    })
  )
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Confirmation timed out')), 5000)
    ch.sendToQueue(
      queueName(routes[e.type]),
      body,
      { persistent: true, contentType: 'application/json', messageId: e.id, correlationId: e.correlation_id },
      (err) => {
        clearTimeout(timer)
        if (err) reject(err)
        else resolve()
      }
    )
  })
}
while (!stopping) {
  let broker
  try {
    broker = await connectBroker()
    let closed = false
    broker.conn.on('close', () => {
      closed = true
    })
    while (!stopping && !closed) {
      const count = await db.$transaction(
        async (t) => {
          const rows = await t.$queryRaw`SELECT * FROM outbox WHERE sent_at IS NULL AND available_at<=now()
          ORDER BY available_at,created_at,id LIMIT 32 FOR UPDATE SKIP LOCKED`
          if (!rows.length) return 0
          // A lost confirm or crash before this transaction commits can publish twice.
          await Promise.all(rows.map((e) => publish(broker.ch, e)))
          await t.outbox.updateMany({
            where: { id: { in: rows.map((e) => e.id) } },
            data: { sent_at: new Date() }
          })
          return rows.length
        },
        { timeout: 10000 }
      )
      await heartbeat()
      if (!count) await sleep(100)
    }
  } catch (e) {
    log.warn({ name: e.name, code: e.code }, 'publisher reconnecting')
    await sleep(1000)
  } finally {
    await broker?.conn.close().catch(() => {})
  }
}
await closeDb()
