import { createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { Problem, required, tx } from '../runtime.js'
import { emit, transition, lockOrder } from './orders.js'
import { refund, settle, terminate } from './inventory.js'

export class Temporary extends Error {}
function simulate(mode, attempt) {
  if (mode === 'outage' || (mode === 'transient' && attempt < 2))
    throw new Temporary('Simulated provider unavailable')
}
export async function paymentResult(t, o, status, cid) {
  const key = 'pay/' + o.id
  const prior = await t.operation.findFirst({ where: { org_id: o.org_id, key } })
  if (prior && prior.status !== 'pending') return
  await t.operation.upsert({
    where: { org_id_key: { org_id: o.org_id, key } },
    create: {
      org_id: o.org_id,
      order_id: o.id,
      key,
      kind: 'payment',
      status,
      due_at: new Date(Date.now() + 8000)
    },
    update: { status }
  })
  if (status === 'pending') return
  if (o.state === 'cancelled' || o.state === 'failed') return refund(t, o)
  if (o.state !== 'pending') return
  if (status === 'failed') return terminate(t, o, 'failed', 'payment declined', cid)
  await transition(t, o, 'payment_confirmed', 'payment settled')
  await emit(t, o, 'PaymentConfirmed', cid)
}
export async function pay(t, o, event) {
  if (o.state !== 'pending') return
  simulate(o.payment_mode, event.attempt)
  return paymentResult(
    t,
    o,
    { failed: 'failed', delayed: 'pending' }[o.payment_mode] || 'succeeded',
    event.correlation_id
  )
}
export async function createShipments(t, o, event) {
  if (o.state !== 'processing') return
  simulate(o.shipping_mode, event.attempt)
  if (o.shipping_mode === 'failed') return terminate(t, o, 'failed', 'carrier declined', event.correlation_id)
  const sites =
    await t.$queryRaw`SELECT DISTINCT s.warehouse_id FROM reservation r JOIN stock s ON s.id=r.stock_id AND s.org_id=r.org_id
    WHERE r.org_id=${o.org_id}::uuid AND r.order_id=${o.id}::uuid AND r.state='held'`
  for (const { warehouse_id } of sites) {
    const due_at = new Date(Date.now() + (o.shipping_mode === 'delayed' ? 45000 : 1500))
    const shipment = await t.shipment.create({
      data: {
        org_id: o.org_id,
        order_id: o.id,
        warehouse_id,
        tracking: 'FC-' + o.id + '-' + warehouse_id.slice(0, 8),
        status: 'created',
        due_at
      }
    })
    await t.operation.create({
      data: {
        org_id: o.org_id,
        order_id: o.id,
        key: 'ship/' + o.id + '/' + warehouse_id,
        kind: 'shipping',
        status: 'succeeded',
        due_at
      }
    })
    await emit(t, o, 'ShipmentCreated', event.correlation_id, { shipment_id: shipment.id })
  }
}
export async function shippingResult(t, o, id, status, cid) {
  const where = { org_id: o.org_id, order_id: o.id }
  const part = await t.shipment.findFirst({ where: { ...where, id } })
  if (!part) throw new Problem(409, 'Shipment has not been created')
  if (['cancelled', 'delivered'].includes(part.status) || part.status === status) return
  if (part.status === 'created') await settle(t, o, 'ship', part.warehouse_id)
  await t.shipment.update({ where: { id }, data: { status, due_at: new Date(Date.now() + 3000) } })
  const parts = await t.shipment.findMany({ where, select: { status: true } })
  if (o.state === 'processing' && parts.every((s) => ['shipped', 'delivered'].includes(s.status)))
    await transition(t, o, 'shipped', 'all parcels dispatched')
  if (o.state === 'shipped' && parts.every((s) => s.status === 'delivered')) {
    await transition(t, o, 'delivered', 'all parcels delivered')
    await emit(t, o, 'OrderDelivered', cid)
  }
}
const hook = z.discriminatedUnion('provider', [
  z
    .object({
      provider: z.literal('payment'),
      external_id: z.string().min(1).max(128),
      order_id: z.string().uuid(),
      status: z.enum(['succeeded', 'failed'])
    })
    .strict(),
  z
    .object({
      provider: z.literal('shipping'),
      external_id: z.string().min(1).max(128),
      order_id: z.string().uuid(),
      shipment_id: z.string().uuid(),
      status: z.enum(['shipped', 'delivered'])
    })
    .strict()
])
export function sign(org, stamp, raw) {
  const key = createHmac('sha256', required('WEBHOOK_SECRET')).update(org).digest()
  return createHmac('sha256', key)
    .update(stamp + '.')
    .update(raw)
    .digest('hex')
}
export async function webhook(org, stamp, sig, raw, body, cid) {
  if (
    !/^\d{10}$/.test(stamp || '') ||
    Math.abs(Date.now() / 1000 - Number(stamp)) > 300 ||
    !/^[a-f0-9]{64}$/.test(sig || '') ||
    !timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(sign(org, stamp, raw), 'hex'))
  )
    throw new Problem(401, 'Invalid webhook signature or timestamp')
  const data = hook.parse(body)
  return tx(async (t) => {
    const o = await lockOrder(t, org, data.order_id)
    const r = await t.webhook.createMany({
      data: [{ org_id: org, order_id: o.id, provider: data.provider, external_id: data.external_id }],
      skipDuplicates: true
    })
    if (!r.count) return { duplicate: true }
    if (data.provider === 'payment') await paymentResult(t, o, data.status, cid)
    else await shippingResult(t, o, data.shipment_id, data.status, cid)
    return { duplicate: false }
  })
}
