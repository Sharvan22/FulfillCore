import { createHash } from 'node:crypto'
import { z } from 'zod'
import { tx, Problem } from '../runtime.js'

export const orderInput = z
  .object({
    external_id: z.string().min(1).max(120),
    channel: z.enum(['store', 'marketplace', 'retail']),
    region: z.string().trim().min(1).max(64),
    items: z
      .array(z.object({ sku: z.string().min(1).max(80), qty: z.number().int().min(1).max(10000) }).strict())
      .min(1)
      .max(50),
    payment_mode: z.enum(['success', 'failed', 'delayed', 'transient', 'outage']).default('success'),
    shipping_mode: z.enum(['success', 'failed', 'delayed', 'transient', 'outage']).default('success')
  })
  .strict()
export const transitions = {
  pending: ['payment_confirmed', 'cancelled', 'failed'],
  payment_confirmed: ['inventory_reserved', 'cancelled', 'failed'],
  inventory_reserved: ['processing', 'cancelled', 'failed'],
  processing: ['shipped', 'cancelled', 'failed'],
  shipped: ['delivered'],
  delivered: [],
  cancelled: [],
  failed: []
}
export function canonical(input) {
  const parsed = orderInput.parse(input)
  const counts = new Map()
  for (const { sku, qty } of parsed.items) counts.set(sku, (counts.get(sku) || 0) + qty)
  parsed.items = [...counts]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([sku, qty]) => ({ sku, qty }))
  return { body: parsed, hash: createHash('sha256').update(JSON.stringify(parsed)).digest('hex') }
}
export function emit(t, order, type, cid, payload = {}) {
  return t.outbox.create({
    data: {
      org_id: order.org_id,
      order_id: order.id,
      type,
      version: 1,
      correlation_id: cid,
      payload,
      available_at: new Date(),
      attempt: 0
    }
  })
}
export async function lockOrder(t, org, id) {
  const [order] =
    await t.$queryRaw`SELECT * FROM orders WHERE org_id=${org}::uuid AND id=${id}::uuid FOR UPDATE`
  if (!order) throw new Problem(404, 'Order not found')
  return order
}
export async function transition(t, o, to, reason) {
  if (!transitions[o.state]?.includes(to))
    throw new Problem(409, 'Invalid transition from ' + o.state + ' to ' + to)
  const updated = await t.orders.updateMany({
    where: { id: o.id, org_id: o.org_id, state: o.state },
    data: { state: to }
  })
  if (updated.count !== 1) throw new Problem(409, 'Order changed concurrently')
  await t.history.create({
    data: { org_id: o.org_id, order_id: o.id, from_state: o.state, to_state: to, reason }
  })
  o.state = to
}
export async function ingest(org, key, input, cid, crash = false) {
  z.string().min(1).max(128).parse(key)
  const { body, hash } = canonical(input)
  return tx(async (t) => {
    const { count } = await t.orders.createMany({
      data: [
        { ...body, org_id: org, idem_key: key, request_hash: hash, state: 'pending', crash_demo: crash }
      ],
      skipDuplicates: true
    })
    const o = await t.orders.findFirst({ where: { org_id: org, idem_key: key } })
    if (!o || o.request_hash !== hash) throw new Problem(409, 'Conflicting order identity or idempotency key')
    if (count) {
      const known = await t.product.count({
        where: { org_id: org, sku: { in: body.items.map((i) => i.sku) } }
      })
      if (known !== body.items.length) throw new Problem(422, 'Unknown SKU')
      await t.history.create({
        data: { org_id: org, order_id: o.id, to_state: 'pending', reason: 'accepted' }
      })
      await emit(t, o, 'OrderCreated', cid)
    }
    return { order: o, created: !!count }
  })
}
