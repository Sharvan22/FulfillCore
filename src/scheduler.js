import { randomUUID } from 'node:crypto'
import { tx, sleep, log, closeDb, heartbeat } from './runtime.js'
import { terminate, refund } from './domain/inventory.js'
import { paymentResult, shippingResult } from './domain/providers.js'

async function tick() {
  return tx(async (t) => {
    // Replicas skip orders already held by another tick, a worker or an API call.
    const orders = await t.$queryRaw`SELECT o.* FROM orders o WHERE
      EXISTS (SELECT 1 FROM operation p WHERE p.org_id=o.org_id AND p.order_id=o.id AND p.status='pending' AND p.due_at<=now())
      OR EXISTS (SELECT 1 FROM shipment s WHERE s.org_id=o.org_id AND s.order_id=o.id AND s.status IN ('created','shipped') AND s.due_at<=now())
      OR (o.state IN ('inventory_reserved','processing') AND EXISTS (SELECT 1 FROM reservation r WHERE r.org_id=o.org_id AND r.order_id=o.id AND r.state='held' AND r.expires_at<=now())
        AND NOT EXISTS (SELECT 1 FROM shipment s WHERE s.org_id=o.org_id AND s.order_id=o.id AND s.status IN ('shipped','delivered')))
      OR (o.state IN ('failed','cancelled') AND EXISTS (SELECT 1 FROM operation p WHERE p.org_id=o.org_id AND p.order_id=o.id AND p.kind='payment' AND p.status='succeeded')
        AND NOT EXISTS (SELECT 1 FROM operation p WHERE p.org_id=o.org_id AND p.order_id=o.id AND p.kind='refund'))
      ORDER BY o.id LIMIT 1 FOR UPDATE OF o SKIP LOCKED`
    for (const o of orders) {
      const cid = randomUUID(),
        where = { org_id: o.org_id, order_id: o.id },
        due = { lte: new Date() }
      if (await t.operation.count({ where: { ...where, kind: 'payment', status: 'pending', due_at: due } }))
        await paymentResult(t, o, 'succeeded', cid)
      if (
        ['inventory_reserved', 'processing'].includes(o.state) &&
        (await t.reservation.count({ where: { ...where, state: 'held', expires_at: due } })) &&
        !(await t.shipment.count({ where: { ...where, status: { in: ['shipped', 'delivered'] } } }))
      )
        await terminate(t, o, 'cancelled', 'reservation expired', cid)
      if (['failed', 'cancelled'].includes(o.state)) await refund(t, o)
      const parts = await t.shipment.findMany({
        where: { ...where, status: { in: ['created', 'shipped'] }, due_at: due },
        orderBy: { warehouse_id: 'asc' }
      })
      for (const s of parts)
        await shippingResult(t, o, s.id, s.status === 'created' ? 'shipped' : 'delivered', cid)
    }
    return orders.length
  })
}
let stop = false
process.on('SIGTERM', () => {
  stop = true
})
process.on('SIGINT', () => {
  stop = true
})
while (!stop) {
  try {
    const count = await tick()
    await heartbeat()
    if (count) continue
  } catch (e) {
    log.warn({ code: e.code, name: e.name }, 'scheduler tick failed')
  }
  await sleep(600)
}
await closeDb()
