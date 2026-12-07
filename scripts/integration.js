// Run in a dedicated Compose project with its own database and broker. Children are real OS processes.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import bcrypt from 'bcrypt'
import request from 'supertest'
import { makeApp } from '../src/app.js'
import { installRoutes } from '../src/routes.js'
import { db, closeDb, sleep } from '../src/runtime.js'
import { consume } from '../src/domain/jobs.js'
import { sign } from '../src/domain/providers.js'
import { connectBroker, queueName } from '../src/broker.js'

if (process.env.INTEGRATION_FIXTURES !== '1' || process.env.DEMO_MODE !== 'true')
  throw new Error('Use the dedicated QA Compose command in README')
const app = makeApp(installRoutes),
  api = request(app),
  children = new Set()
const label = randomUUID().slice(0, 8),
  password = randomUUID(),
  hash = await bcrypt.hash(password, 4)
const createOrg = (name) => db.organization.create({ data: { name: name + ' ' + label } })
const org = await createOrg('QA'),
  other = await createOrg('QA foreign')
const org_id = org.id
let passed = 0,
  broker
async function check(name, fn) {
  await fn()
  passed++
  console.log('PASS ' + name)
}
async function login(role, tenant = org_id) {
  const email = role + tenant + '@qa.test'
  const actor = await db.actor.create({ data: { email, org_id: tenant, password_hash: hash, role } })
  const res = await api.post('/auth/login').send({ email, password }).expect(200)
  return { actor, auth: { Authorization: 'Bearer ' + res.body.token } }
}
async function waitFor(fn, ms = 45000) {
  const until = Date.now() + ms
  while (Date.now() < until) {
    const value = await fn()
    if (value) return value
    await sleep(100)
  }
  throw new Error('Timed out waiting for ' + fn.toString())
}
function start(file, env = {}) {
  const child = spawn(process.execPath, ['src/' + file + '.js'], {
    env: { ...process.env, WORKER_METRICS_PORT: '0', ...env },
    stdio: ['ignore', 'pipe', 'inherit']
  })
  let last = ''
  child.stdout.on('data', (b) => {
    last = (last + b).slice(-2000)
  })
  children.add(child)
  child.once('exit', (code) => {
    children.delete(child)
    if (code && code !== 86) console.error(file, code, last)
  })
  return child
}
async function stop(child) {
  if (!children.has(child)) return
  const done = once(child, 'exit')
  child.kill('SIGTERM')
  const timer = setTimeout(() => child.kill('SIGKILL'), 17000)
  try {
    await done
  } finally {
    clearTimeout(timer)
  }
}
const body = (sku, qty = 1, extra = {}) => ({
  external_id: randomUUID(),
  channel: 'store',
  region: 'IN',
  items: [{ sku, qty }],
  ...extra
})
const queryOrder = (id) => db.orders.findFirstOrThrow({ where: { org_id, id } })
const events = (o, type) => db.outbox.findFirstOrThrow({ where: { org_id, order_id: o.id, type } })
const envelope = (e) => ({
  event_id: e.id,
  organization_id: e.org_id,
  aggregate_id: e.order_id,
  type: e.type,
  version: 1,
  attempt: e.attempt
})
let admin, foreign, manager, sites
async function accept(input, route = '/api/orders', key = randomUUID()) {
  return (await api.post(route).set(admin.auth).set('idempotency-key', key).send(input).expect(201)).body
}
async function fixture(sku, quantities) {
  const product = await db.product.create({ data: { org_id, sku, name: sku } })
  for (const [index, qty] of quantities.entries())
    await api
      .post('/api/inventory/adjust')
      .set(admin.auth)
      .send({
        warehouse_id: sites[index].id,
        product_id: product.id,
        delta: qty,
        reason: 'QA opening balance'
      })
      .expect(200)
  return product
}
async function drive(o, type) {
  return consume(envelope(await events(o, type)), 'integration-driver', false)
}
function hookCall(data, options = {}) {
  const stamp = String(options.time ?? Math.floor(Date.now() / 1000)),
    raw = JSON.stringify(data)
  return api
    .post('/webhooks/' + org_id)
    .set('content-type', 'application/json')
    .set('x-timestamp', stamp)
    .set('x-signature', options.signature ?? sign(org_id, stamp, raw))
    .send(raw)
}
try {
  admin = await login('org_admin')
  foreign = await login('org_admin', other.id)
  manager = await login('warehouse_manager')
  sites = await Promise.all(
    [1, 2].map((priority) =>
      db.warehouse.create({
        data: { org_id, name: 'QA ' + priority, priority, location: 'IN', regions: ['IN'], active: true }
      })
    )
  )
  await db.assignment.create({ data: { org_id, actor_id: manager.actor.id, warehouse_id: sites[0].id } })
  await fixture('CRASH', [10])
  await check(
    'commit then terminate before acknowledgement, redelivery to different worker and continued fulfillment',
    async () => {
      const o = await accept(body('CRASH', 3), '/api/lab/crash-order')
      const crash = start('worker', { WORKER_QUEUES: 'payment,reservation' })
      const exited = once(crash, 'exit')
      start('outbox')
      await waitFor(() => crash.exitCode !== null, 60000)
      assert.equal((await exited)[0], 86)
      const e = await events(o, 'PaymentConfirmed')
      const before = await db.processed.findUniqueOrThrow({ where: { event_id: e.id } })
      assert.equal((await queryOrder(o.id)).state, 'inventory_reserved')
      const held = await db.reservation.findMany({ where: { org_id, order_id: o.id } })
      assert.equal(held.length, 1)
      assert.equal(held[0].qty, 3)
      const stock = await db.stock.findUniqueOrThrow({ where: { id: held[0].stock_id } })
      assert.deepEqual([stock.available, stock.reserved], [7, 3])
      const next = start('worker')
      const sched = start('scheduler')
      const recovery = await waitFor(() => db.recovery.findUnique({ where: { event_id: e.id } }))
      assert.equal(recovery.redelivered, true)
      assert.notEqual(recovery.worker_id, before.worker_id)
      await waitFor(async () => (await queryOrder(o.id)).state === 'delivered')
      assert.equal(await db.reservation.count({ where: { order_id: o.id } }), 1)
      assert.equal(await db.movement.count({ where: { order_id: o.id, kind: 'reserve' } }), 1)
      const final = await db.stock.findUniqueOrThrow({ where: { id: stock.id } })
      assert.deepEqual([final.available, final.reserved], [7, 0])
      const path = await db.history.findMany({ where: { order_id: o.id }, orderBy: { created_at: 'asc' } })
      assert.deepEqual(
        path.map((h) => h.to_state),
        ['pending', 'payment_confirmed', 'inventory_reserved', 'processing', 'shipped', 'delivered']
      )
      console.log(
        JSON.stringify({
          order: o.id,
          event: e.id,
          exit: 86,
          first_worker: before.worker_id,
          recovery_worker: recovery.worker_id,
          redelivered: true,
          stock_after_commit: [7, 3],
          stock_after_delivery: [7, 0]
        })
      )
      await stop(next)
      await stop(sched)
    }
  )
  const item = await fixture('SPLIT', [3, 4])
  let split
  await check('concurrent duplicate order submissions, canonical hash and conflicting reuse', async () => {
    const input = body('SPLIT', 6),
      key = randomUUID()
    const post = (data) => api.post('/api/orders').set(admin.auth).set('idempotency-key', key).send(data)
    const replies = await Promise.all([post(input), post(input), post(input)])
    assert.deepEqual(replies.map((r) => r.status).sort(), [200, 200, 201])
    assert.equal(new Set(replies.map((r) => r.body.id)).size, 1)
    split = replies[0].body
    await post({ ...input, region: 'South' }).expect(409)
    await api.post('/api/orders').set(admin.auth).set('idempotency-key', randomUUID()).send(input).expect(409)
  })
  await check('split allocation, duplicate events, atomic release and one refund', async () => {
    await drive(split, 'OrderCreated')
    await Promise.all([drive(split, 'PaymentConfirmed'), drive(split, 'PaymentConfirmed')])
    const reservations = await db.reservation.findMany({ where: { order_id: split.id } })
    assert.deepEqual(reservations.map((r) => r.qty).sort(), [3, 3])
    await api
      .post('/api/orders/' + split.id + '/cancel')
      .set(admin.auth)
      .expect(204)
    await api
      .post('/api/orders/' + split.id + '/cancel')
      .set(admin.auth)
      .expect(409)
    const stock = await db.stock.findMany({
      where: { org_id, product_id: item.id },
      orderBy: { available: 'asc' }
    })
    assert.deepEqual(
      stock.map((s) => [s.available, s.reserved]),
      [
        [3, 0],
        [4, 0]
      ]
    )
    assert.equal(await db.operation.count({ where: { order_id: split.id, kind: 'refund' } }), 1)
    assert.equal(await db.movement.count({ where: { order_id: split.id, kind: 'release' } }), 2)
  })
  await check('tenant-scoped reads, writes, API keys and warehouse manager permissions', async () => {
    await api
      .get('/api/orders/' + split.id)
      .set(foreign.auth)
      .expect(404)
    await api
      .post('/api/orders/' + split.id + '/cancel')
      .set(foreign.auth)
      .expect(404)
    await api
      .post('/api/orders')
      .set(foreign.auth)
      .set('idempotency-key', 'foreign')
      .send(body('SPLIT'))
      .expect(422)
    assert.equal((await api.get('/api/inventory').set(foreign.auth).expect(200)).body.length, 0)
    const warehouseList = await api.get('/api/warehouses').set(manager.auth).expect(200)
    assert.deepEqual(
      warehouseList.body.map((s) => s.id),
      [sites[0].id]
    )
    await api
      .post('/api/inventory/adjust')
      .set(manager.auth)
      .send({ warehouse_id: sites[1].id, product_id: item.id, delta: 3, reason: 'count' })
      .expect(403)
    await api.get('/api/orders').set(manager.auth).expect(403)
    const {
      body: { key }
    } = await api
      .post('/api/keys')
      .set(admin.auth)
      .send({ email: label + '@api.test' })
      .expect(201)
    await api
      .get('/api/orders/' + split.id)
      .set('x-api-key', key)
      .expect(200)
    await api
      .post('/api/orders/' + split.id + '/cancel')
      .set('x-api-key', key)
      .expect(403)
  })
  await check('eight competing allocations cannot oversell five units', async () => {
    const p = await fixture('LAST', [5])
    const orders = await Promise.all(Array.from({ length: 8 }, () => accept(body('LAST'))))
    await Promise.all(orders.map((o) => drive(o, 'OrderCreated')))
    await Promise.all(orders.map((o) => drive(o, 'PaymentConfirmed')))
    assert.equal(
      await db.orders.count({ where: { id: { in: orders.map((o) => o.id) }, state: 'inventory_reserved' } }),
      5
    )
    const s = await db.stock.findFirstOrThrow({ where: { product_id: p.id } })
    assert.deepEqual([s.available, s.reserved], [0, 5])
  })
  await check('overlapping schedulers expire holds once and settle delayed payments', async () => {
    const expired = await accept(body('CRASH')),
      delayed = await accept(body('CRASH', 1, { payment_mode: 'delayed' }))
    await drive(expired, 'OrderCreated')
    await drive(expired, 'PaymentConfirmed')
    await drive(delayed, 'OrderCreated')
    await db.reservation.updateMany({
      where: { org_id, order_id: expired.id },
      data: { expires_at: new Date(0) }
    })
    await db.operation.updateMany({ where: { org_id, order_id: delayed.id }, data: { due_at: new Date(0) } })
    const schedulers = [start('scheduler'), start('scheduler')]
    await waitFor(
      async () =>
        (await queryOrder(expired.id)).state === 'cancelled' &&
        (await queryOrder(delayed.id)).state === 'payment_confirmed'
    )
    await Promise.all(schedulers.map(stop))
    assert.equal(await db.movement.count({ where: { order_id: expired.id, kind: 'release' } }), 1)
    assert.equal(await db.operation.count({ where: { order_id: expired.id, kind: 'refund' } }), 1)
    assert.equal(await db.outbox.count({ where: { order_id: delayed.id, type: 'PaymentConfirmed' } }), 1)
  })
  await check(
    'HMAC validation, stale timestamp, duplicates and out-of-order split shipment updates',
    async () => {
      const o = await accept(body('SPLIT', 6, { payment_mode: 'delayed' }))
      await drive(o, 'OrderCreated')
      const payload = { provider: 'payment', order_id: o.id, external_id: randomUUID(), status: 'succeeded' }
      await hookCall(payload, { signature: '0'.repeat(64) }).expect(401)
      await hookCall(payload, { time: 1 }).expect(401)
      await hookCall(payload).expect(200)
      assert.equal((await hookCall(payload).expect(200)).body.duplicate, true)
      await hookCall({ ...payload, external_id: randomUUID(), status: 'failed' }).expect(200)
      for (const type of ['PaymentConfirmed', 'InventoryReserved', 'OrderProcessing']) await drive(o, type)
      const parts = await db.shipment.findMany({ where: { order_id: o.id } })
      assert.equal(parts.length, 2)
      const carrier = (s, status) =>
        hookCall({
          provider: 'shipping',
          order_id: o.id,
          shipment_id: s.id,
          status,
          external_id: randomUUID()
        }).expect(200)
      await carrier(parts[0], 'delivered')
      assert.equal((await queryOrder(o.id)).state, 'processing')
      await carrier(parts[0], 'shipped')
      await carrier(parts[1], 'shipped')
      assert.equal((await queryOrder(o.id)).state, 'shipped')
      await carrier(parts[1], 'delivered')
      assert.equal((await queryOrder(o.id)).state, 'delivered')
    }
  )
  await check('bounded provider retries, durable DLQ, authorized replay and delayed completion', async () => {
    const o = await accept(body('CRASH', 1, { payment_mode: 'outage' }))
    start('worker')
    start('scheduler')
    const e = await events(o, 'OrderCreated')
    const failed = await waitFor(() => db.failed_job.findUnique({ where: { event_id: e.id } }))
    assert.equal(failed.attempts, 4)
    broker = await connectBroker()
    await waitFor(async () => {
      // Earlier QA runs can share this queue. Match the exact failed event on the wire.
      const message = await broker.ch.get(queueName('dead'), { noAck: false })
      if (!message) return false
      const dead = JSON.parse(message.content)
      return (
        dead.type === 'JobDead' &&
        dead.organization_id === org_id &&
        dead.payload.failed_event === e.id &&
        dead.payload.attempts === 4
      )
    })
    await api
      .post('/api/failed-jobs/' + failed.id + '/replay')
      .set(foreign.auth)
      .expect(404)
    await api
      .post('/api/failed-jobs/' + failed.id + '/replay')
      .set(manager.auth)
      .expect(403)
    await api
      .post('/api/lab/restore/' + o.id)
      .set(admin.auth)
      .expect(204)
    await api
      .post('/api/failed-jobs/' + failed.id + '/replay')
      .set(admin.auth)
      .expect(202)
    await waitFor(async () => (await queryOrder(o.id)).state === 'delivered')
    assert.equal(await db.processed.count({ where: { event_id: e.id } }), 1)
  })
  console.log('Integration scenarios passed: ' + passed)
} finally {
  await Promise.all([...children].map(stop))
  await broker?.conn.close()
  await app.locals.close()
  await closeDb()
}
