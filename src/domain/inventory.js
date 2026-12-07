import { Problem } from '../runtime.js'
import { transition, emit } from './orders.js'

export function planAllocation(rows, items) {
  const sites = new Map()
  for (const row of [...rows].sort(
    (a, b) => a.priority - b.priority || a.warehouse_id.localeCompare(b.warehouse_id)
  )) {
    if (!sites.has(row.warehouse_id)) sites.set(row.warehouse_id, new Map())
    sites.get(row.warehouse_id).set(row.sku, row)
  }
  const candidates = [...sites.values()]
  const single = candidates.find((site) => items.every((i) => (site.get(i.sku)?.available || 0) >= i.qty))
  const plan = []
  for (const item of items) {
    let needed = item.qty
    for (const site of single ? [single] : candidates) {
      const row = site.get(item.sku)
      const qty = Math.min(row?.available || 0, needed)
      if (qty) {
        plan.push({ row, qty })
        needed -= qty
      }
      if (!needed) break
    }
    if (needed) return null
  }
  return plan
}
export async function reserve(t, o, cid) {
  // Every inventory writer acquires stock locks in UUID order. Choose priorities only after locking.
  const skus = o.items.map((i) => i.sku)
  const rows = await t.$queryRaw`SELECT s.*,p.sku,w.priority FROM stock s
    JOIN product p ON p.org_id=s.org_id AND p.id=s.product_id
    JOIN warehouse w ON w.org_id=s.org_id AND w.id=s.warehouse_id
    WHERE s.org_id=${o.org_id}::uuid AND p.sku=ANY(${skus}::text[]) AND w.active AND ${o.region}=ANY(w.regions)
    ORDER BY s.id FOR UPDATE OF s FOR SHARE OF w`
  const plan = planAllocation(rows, o.items)
  if (!plan) return terminate(t, o, 'failed', 'insufficient stock', cid)
  for (const { row, qty } of plan) {
    const result = await t.stock.updateMany({
      where: { id: row.id, org_id: o.org_id, available: { gte: qty } },
      data: { available: { decrement: qty }, reserved: { increment: qty } }
    })
    if (result.count !== 1) throw new Error('Stock write conflict')
    await t.reservation.create({
      data: {
        org_id: o.org_id,
        order_id: o.id,
        stock_id: row.id,
        qty,
        state: 'held',
        expires_at: new Date(Date.now() + 900000)
      }
    })
    await t.movement.create({
      data: {
        org_id: o.org_id,
        order_id: o.id,
        stock_id: row.id,
        qty,
        kind: 'reserve',
        reason: 'order allocation'
      }
    })
  }
  await transition(t, o, 'inventory_reserved', 'allocation committed')
  await emit(t, o, 'InventoryReserved', cid)
}
export async function settle(t, o, kind, warehouse) {
  // Lock all affected rows first, including during cancellation and partial shipment updates.
  const rows =
    await t.$queryRaw`SELECT r.id,r.qty,s.id AS stock_id FROM reservation r JOIN stock s ON s.id=r.stock_id AND s.org_id=r.org_id
    WHERE r.order_id=${o.id}::uuid AND r.org_id=${o.org_id}::uuid AND r.state='held'
    AND (${warehouse || null}::uuid IS NULL OR s.warehouse_id=${warehouse || null}::uuid) ORDER BY s.id FOR UPDATE OF s`
  for (const row of rows) {
    const released = kind === 'release'
    const result = await t.stock.updateMany({
      where: { org_id: o.org_id, id: row.stock_id, reserved: { gte: row.qty } },
      data: { reserved: { decrement: row.qty }, ...(released && { available: { increment: row.qty } }) }
    })
    if (!result.count) throw new Error('Inventory ledger mismatch')
    await t.reservation.update({ where: { id: row.id }, data: { state: released ? 'released' : 'consumed' } })
    await t.movement.create({
      data: {
        org_id: o.org_id,
        order_id: o.id,
        stock_id: row.stock_id,
        kind,
        qty: row.qty,
        reason: released ? 'compensation' : 'carrier handoff'
      }
    })
  }
}
export async function refund(t, o) {
  const key = 'refund/' + o.id
  const paid = await t.operation.findFirst({
    where: { org_id: o.org_id, order_id: o.id, kind: 'payment', status: 'succeeded' }
  })
  if (paid)
    await t.operation.createMany({
      data: [
        { org_id: o.org_id, order_id: o.id, key, kind: 'refund', status: 'succeeded', due_at: new Date() }
      ],
      skipDuplicates: true
    })
}
export async function terminate(t, o, state, reason, cid) {
  const dispatched = await t.shipment.count({
    where: { org_id: o.org_id, order_id: o.id, status: { in: ['shipped', 'delivered'] } }
  })
  if (dispatched) throw new Problem(409, 'Carrier handoff already occurred')
  await transition(t, o, state, reason)
  await settle(t, o, 'release')
  await t.shipment.updateMany({
    where: { org_id: o.org_id, order_id: o.id, status: 'created' },
    data: { status: 'cancelled' }
  })
  await refund(t, o)
  await emit(t, o, state === 'failed' ? 'OrderFailed' : 'OrderCancelled', cid, { reason })
}
