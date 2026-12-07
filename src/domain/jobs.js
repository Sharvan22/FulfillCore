import { tx, Problem } from '../runtime.js'
import { reserve } from './inventory.js'
import { pay, createShipments, Temporary } from './providers.js'
import { transition, emit, lockOrder } from './orders.js'
export const maxAttempts = 4
export const backoff = (attempt) => Math.min(30000, 250 * 2 ** attempt) + Math.floor(Math.random() * 151)
async function authoritative(t, msg) {
  const o = await lockOrder(t, msg.organization_id, msg.aggregate_id)
  const [e] =
    await t.$queryRaw`SELECT * FROM outbox WHERE org_id=${o.org_id}::uuid AND order_id=${o.id}::uuid AND id=${msg.event_id}::uuid FOR UPDATE`
  if (!e || e.type !== msg.type || e.version !== msg.version) throw new Problem(400, 'Invalid stored event')
  return { e, o }
}
export async function consume(msg, worker, redelivered) {
  return tx(async (t) => {
    const { e, o } = await authoritative(t, msg)
    if (e.attempt !== msg.attempt) return 'stale'
    const marker = await t.processed.createMany({
      data: [{ event_id: e.id, org_id: o.org_id, worker_id: worker }],
      skipDuplicates: true
    })
    if (!marker.count) {
      if (redelivered)
        await t.recovery.createMany({
          data: [{ org_id: o.org_id, event_id: e.id, worker_id: worker, redelivered: true }],
          skipDuplicates: true
        })
      return 'duplicate'
    }
    switch (e.type) {
      case 'OrderCreated':
        await pay(t, o, e)
        break
      case 'PaymentConfirmed':
        if (o.state === 'payment_confirmed') {
          await reserve(t, o, e.correlation_id)
          if (o.state === 'inventory_reserved' && o.crash_demo && process.env.DEMO_MODE === 'true')
            return 'crash_after_commit'
        }
        break
      case 'InventoryReserved':
        if (o.state === 'inventory_reserved') {
          await transition(t, o, 'processing', 'pick list opened')
          await emit(t, o, 'OrderProcessing', e.correlation_id)
        }
        break
      case 'OrderProcessing':
        await createShipments(t, o, e)
        break
      default:
        await t.notification.create({
          data: { org_id: o.org_id, event_id: e.id, order_id: o.id, message: e.type }
        })
    }
    return 'applied'
  })
}
export async function recordFailure(msg, error) {
  return tx(async (t) => {
    const { e, o } = await authoritative(t, msg)
    if (e.attempt !== msg.attempt || (await t.processed.count({ where: { event_id: e.id } }))) return 'stale'
    const attempts = e.attempt + 1
    const temporary = error instanceof Temporary || ['P2028', 'P2024', 'P2034'].includes(error.code)
    if (temporary && attempts < maxAttempts) {
      await t.outbox.update({
        where: { id: e.id },
        data: { attempt: attempts, sent_at: null, available_at: new Date(Date.now() + backoff(e.attempt)) }
      })
      return 'retry'
    }
    await t.failed_job.upsert({
      where: { event_id: e.id },
      create: {
        org_id: o.org_id,
        event_id: e.id,
        message: temporary ? 'Retry budget exhausted' : 'Permanent job error',
        attempts,
        replayed: false
      },
      update: { attempts, replayed: false }
    })
    await t.outbox.update({ where: { id: e.id }, data: { attempt: attempts } })
    await emit(t, o, 'JobDead', e.correlation_id, { failed_event: e.id, attempts })
    return 'dead'
  })
}
export async function replay(org, id) {
  return tx(async (t) => {
    const job = await t.failed_job.findFirst({ where: { org_id: org, id } })
    if (!job) throw new Problem(404, 'Failed job not found')
    const event = await t.outbox.findFirstOrThrow({ where: { id: job.event_id, org_id: org } })
    await lockOrder(t, org, event.order_id)
    const updated = await t.failed_job.updateMany({
      where: { id, org_id: org, replayed: false },
      data: { replayed: true }
    })
    if (!updated.count) throw new Problem(409, 'Replay already requested')
    await t.outbox.update({
      where: { id: event.id },
      data: { sent_at: null, attempt: 0, available_at: new Date() }
    })
  })
}
