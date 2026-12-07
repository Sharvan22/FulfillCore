import { createHash } from 'node:crypto'
import bcrypt from 'bcrypt'
import { db, closeDb } from '../src/runtime.js'
import { canonical } from '../src/domain/orders.js'

function id(text) {
  const h = createHash('sha256').update(text).digest('hex')
  return [h.slice(0, 8), h.slice(8, 12), '4' + h.slice(13, 16), '8' + h.slice(17, 20), h.slice(20, 32)].join(
    '-'
  )
}
const brands = ['Copper Finch', 'Reed Supply', 'Morrow Goods']
const cities = ['Pune', 'Jaipur', 'Kochi', 'Indore']
const goods = ['Cotton throw', 'Enamel cup', 'Linen apron', 'Desk tray', 'Canvas tote', 'Glass carafe']
const colors = ['Slate', 'Moss', 'Ochre', 'Pearl', 'Clay', 'Indigo']
const base = Date.UTC(2026, 10, 1)
if (process.env.DEMO_MODE !== 'true' || !process.env.DEMO_PASSWORD)
  throw new Error('Demo credentials and DEMO_MODE=true required')
const password_hash = await bcrypt.hash(process.env.DEMO_PASSWORD, 10)
try {
  for (const [index, brand] of brands.entries()) {
    const org_id = id(brand)
    await db.$transaction(
      async (t) => {
        await t.$queryRaw`SELECT pg_advisory_xact_lock(${3000 + index})::text`
        if (await t.orders.count({ where: { org_id, external_id: 'DEMO-0001' } })) return
        await t.organization.create({ data: { id: org_id, name: brand } })
        const sites = Array.from({ length: 4 }, (_, j) => ({
          id: id(brand + 'site' + j),
          org_id,
          name: cities[j] + ' depot',
          location: cities[j] + ', IN',
          priority: j + 1,
          regions: ['IN', 'West', 'South'],
          active: true
        }))
        const products = Array.from({ length: 36 }, (_, j) => ({
          id: id(brand + 'sku' + j),
          org_id,
          sku: 'FC-' + String(j + 1).padStart(3, '0'),
          name: colors[Math.floor(j / 6)] + ' ' + goods[j % 6]
        }))
        await t.warehouse.createMany({ data: sites })
        await t.product.createMany({ data: products })
        for (const role of ['org_admin', 'warehouse_manager', ...(index === 0 ? ['super_admin'] : [])]) {
          const email = role.split('_')[0] + (index + 1) + '@fulfill.test'
          const actor = await t.actor.create({ data: { id: id(email), org_id, email, role, password_hash } })
          if (role === 'warehouse_manager')
            await t.assignment.create({
              data: { id: id(email + '/assignment'), org_id, actor_id: actor.id, warehouse_id: sites[0].id }
            })
        }
        const rows = Object.fromEntries(
          [
            'stock',
            'orders',
            'reservation',
            'movement',
            'history',
            'operation',
            'shipment',
            'outbox',
            'processed',
            'notification'
          ].map((k) => [k, []])
        )
        for (const site of sites)
          for (const p of products) {
            const stock_id = id(site.id + p.id)
            rows.stock.push({
              id: stock_id,
              org_id,
              warehouse_id: site.id,
              product_id: p.id,
              available: 2000,
              reserved: 0
            })
            rows.movement.push({
              org_id,
              stock_id,
              order_id: null,
              kind: 'adjust',
              qty: 2000,
              reason: 'opening balance',
              created_at: new Date(base - 1000)
            })
          }
        for (let n = 0; n < 336; n++) {
          const external_id = 'DEMO-' + String(n + 1).padStart(4, '0'),
            order_id = id(brand + external_id)
          const product = products[n % products.length],
            site = sites[n % 4],
            qty = 1 + (n % 3)
          const stock = rows.stock.find((s) => s.warehouse_id === site.id && s.product_id === product.id)
          const { body, hash } = canonical({
            channel: ['store', 'retail', 'marketplace'][n % 3],
            external_id,
            region: 'IN',
            items: [{ sku: product.sku, qty }],
            payment_mode: n % 10 === 0 ? 'failed' : 'success'
          })
          const when = (step) => new Date(base + n * 60000 + step * 1000)
          const states =
            n === 335
              ? ['pending']
              : n % 10 === 0
                ? ['pending', 'failed']
                : n % 10 === 1
                  ? ['pending', 'payment_confirmed', 'inventory_reserved', 'cancelled']
                  : [
                      'pending',
                      'payment_confirmed',
                      'inventory_reserved',
                      'processing',
                      'shipped',
                      'delivered'
                    ]
          const state = states.at(-1),
            link = { org_id, order_id }
          rows.orders.push({
            id: order_id,
            ...body,
            org_id,
            idem_key: external_id,
            request_hash: hash,
            state,
            crash_demo: false,
            created_at: when(0)
          })
          states.forEach((to_state, i) =>
            rows.history.push({
              ...link,
              from_state: states[i - 1] ?? null,
              to_state,
              reason: 'demo history',
              created_at: when(i)
            })
          )
          if (state !== 'pending')
            rows.operation.push({
              ...link,
              key: 'pay/' + order_id,
              kind: 'payment',
              status: state === 'failed' ? 'failed' : 'succeeded',
              due_at: when(1)
            })
          if (state === 'cancelled' || state === 'delivered') {
            const released = state === 'cancelled'
            rows.reservation.push({
              ...link,
              stock_id: stock.id,
              qty,
              state: released ? 'released' : 'consumed',
              expires_at: when(900)
            })
            rows.movement.push(
              {
                ...link,
                stock_id: stock.id,
                kind: 'reserve',
                qty,
                reason: 'order allocation',
                created_at: when(2)
              },
              {
                ...link,
                stock_id: stock.id,
                kind: released ? 'release' : 'ship',
                qty,
                reason: released ? 'compensation' : 'carrier handoff',
                created_at: when(4)
              }
            )
            if (released)
              rows.operation.push({
                ...link,
                key: 'refund/' + order_id,
                kind: 'refund',
                status: 'succeeded',
                due_at: when(3)
              })
            else {
              stock.available -= qty
              rows.shipment.push({
                ...link,
                warehouse_id: site.id,
                tracking: 'FC-' + order_id,
                status: 'delivered',
                due_at: when(5)
              })
              rows.operation.push({
                ...link,
                key: 'ship/' + order_id + '/' + site.id,
                kind: 'shipping',
                status: 'succeeded',
                due_at: when(3)
              })
            }
          }
          const types =
            state === 'pending'
              ? ['OrderCreated']
              : state === 'failed'
                ? ['OrderCreated', 'OrderFailed']
                : state === 'cancelled'
                  ? ['OrderCreated', 'PaymentConfirmed', 'InventoryReserved', 'OrderCancelled']
                  : [
                      'OrderCreated',
                      'PaymentConfirmed',
                      'InventoryReserved',
                      'OrderProcessing',
                      'ShipmentCreated',
                      'OrderDelivered'
                    ]
          for (const [i, type] of types.entries()) {
            const event_id = id(order_id + type)
            rows.outbox.push({
              id: event_id,
              ...link,
              type,
              version: 1,
              correlation_id: order_id,
              payload: {},
              created_at: when(i),
              available_at: when(i),
              sent_at: state === 'pending' ? null : when(i),
              attempt: 0
            })
            if (state !== 'pending')
              rows.processed.push({ org_id, event_id, worker_id: 'seed-import', created_at: when(i) })
            if (['OrderFailed', 'ShipmentCreated', 'OrderDelivered', 'OrderCancelled'].includes(type))
              rows.notification.push({ ...link, event_id, message: type })
          }
        }
        for (const [table, data] of Object.entries(rows)) {
          data.forEach((row, index) => {
            row.id ??= id(brand + '/' + table + '/' + index)
          })
          for (let i = 0; i < data.length; i += 200)
            await t[table].createMany({ data: data.slice(i, i + 200) })
        }
      },
      { timeout: 120000 }
    )
  }
  console.log(
    JSON.stringify({
      organizations: await db.organization.count(),
      warehouses: await db.warehouse.count(),
      products: await db.product.count(),
      orders: await db.orders.count()
    })
  )
} finally {
  await closeDb()
}
