import assert from 'node:assert/strict'
import { db, closeDb } from '../src/runtime.js'
try {
  const counts = await db.$transaction(
    async (t) => {
      const [counts] = await t.$queryRaw`SELECT (SELECT count(*)::int FROM organization) AS organizations,
      (SELECT count(*)::int FROM warehouse) AS warehouses,(SELECT count(*)::int FROM product) AS products,
      (SELECT count(*)::int FROM orders WHERE external_id LIKE 'DEMO-%') AS seeded_orders,
      (SELECT count(*)::int FROM reservation) AS reservations,(SELECT count(*)::int FROM movement) AS movements,
      (SELECT count(*)::int FROM shipment) AS shipments,(SELECT count(*)::int FROM operation WHERE kind='payment') AS payments,
      (SELECT count(*)::int FROM history) AS transitions`
      assert.ok(
        counts.organizations >= 3 &&
          counts.warehouses >= 10 &&
          counts.products >= 100 &&
          counts.seeded_orders >= 1000
      )
      const mismatch = await t.$queryRaw`WITH journal AS (
      SELECT stock_id,sum(CASE kind WHEN 'reserve' THEN -qty WHEN 'release' THEN qty WHEN 'adjust' THEN qty ELSE 0 END) AS available
        FROM movement GROUP BY stock_id
      ), holds AS (SELECT stock_id,sum(qty) AS reserved FROM reservation WHERE state='held' GROUP BY stock_id)
      SELECT s.id FROM stock s LEFT JOIN journal j ON j.stock_id=s.id LEFT JOIN holds h ON h.stock_id=s.id
      WHERE s.available<>coalesce(j.available,0) OR s.reserved<>coalesce(h.reserved,0) LIMIT 1`
      assert.deepEqual(mismatch, [], 'Stock must reconcile to the movement ledger and active holds')
      const missing = await t.$queryRaw`SELECT o.id FROM orders o WHERE NOT EXISTS (
      SELECT 1 FROM history h WHERE h.order_id=o.id AND h.org_id=o.org_id AND h.to_state=o.state)
      OR (o.state='delivered' AND (NOT EXISTS (SELECT 1 FROM shipment s WHERE s.order_id=o.id)
      OR EXISTS (SELECT 1 FROM shipment s WHERE s.order_id=o.id AND s.status<>'delivered'))) LIMIT 1`
      assert.deepEqual(missing, [], 'Order history and delivered shipments must match the order')
      return counts
    },
    { isolationLevel: 'RepeatableRead', timeout: 15000 }
  )
  console.log(JSON.stringify({ counts, inventory_ledger: 'balanced', order_checks: 'passed' }))
} finally {
  await closeDb()
}
