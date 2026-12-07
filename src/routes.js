import bcrypt from 'bcrypt'
import express from 'express'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import swagger from 'swagger-ui-express'
import { z } from 'zod'
import { db, tx, Problem } from './runtime.js'
import { wrap, login, allow, authenticate, checkSite, issueKey, rateLimit } from './auth.js'
import { ingest, lockOrder } from './domain/orders.js'
import { terminate } from './domain/inventory.js'
import { webhook } from './domain/providers.js'
import { replay } from './domain/jobs.js'

const admins = allow('org_admin', 'super_admin')
const operations = allow('org_admin', 'super_admin', 'api_client')
const staff = allow('org_admin', 'super_admin', 'warehouse_manager')
const uuid = z.string().uuid()
const name = z.string().trim().min(1).max(100)
const siteSchema = z
  .object({
    name,
    location: name,
    priority: z.number().int().min(0).max(10000),
    regions: z.array(name).min(1).max(50),
    active: z.boolean()
  })
  .strict()
const page = (req) => ({
  take: z.coerce
    .number()
    .int()
    .min(1)
    .max(200)
    .parse(req.query.limit ?? 50),
  skip: z.coerce
    .number()
    .int()
    .min(0)
    .max(100000)
    .parse(req.query.offset ?? 0)
})
const siteScope = (req) => (req.sites ? { warehouse_id: { in: req.sites } } : {})
const notFound = () => {
  throw new Problem(404, 'Resource not found')
}

export function installRoutes(app) {
  const spec = JSON.parse(readFileSync(new URL('../docs/openapi.json', import.meta.url), 'utf8'))
  app.get('/openapi.json', (_req, res) => res.json(spec))
  app.use(
    '/docs',
    swagger.serve,
    swagger.setup(spec, { swaggerOptions: { validatorUrl: null }, customSiteTitle: 'FulfillCore API' })
  )
  app.use(express.static(fileURLToPath(new URL('../frontend/dist/', import.meta.url))))
  app.use(
    ['/api', '/auth', '/webhooks'],
    wrap(async (req, _res, next) => {
      await rateLimit('ip/' + req.ip, 2400)
      next()
    })
  )
  app.post('/auth/login', wrap(login))
  app.post(
    '/webhooks/:org',
    wrap(async (req, res) => {
      await rateLimit('webhook/' + req.ip, 600)
      res.json(
        await webhook(
          uuid.parse(req.params.org),
          req.get('x-timestamp'),
          req.get('x-signature'),
          req.rawBody,
          req.body,
          req.cid
        )
      )
    })
  )
  app.use('/api', authenticate)
  app.get('/api/me', (req, res) =>
    res.json({ ...req.actor, warehouses: req.sites, demo: process.env.DEMO_MODE === 'true' })
  )
  app.get(
    '/api/organizations',
    allow('super_admin'),
    wrap(async (_req, res) => res.json(await db.organization.findMany({ orderBy: { name: 'asc' } })))
  )
  app.post(
    '/api/organizations',
    allow('super_admin'),
    wrap(async (req, res) => {
      const data = z
        .object({ name, email: z.string().email(), password: z.string().min(12).max(72) })
        .strict()
        .parse(req.body)
      const password_hash = await bcrypt.hash(data.password, 12)
      const org = await tx(async (t) => {
        const org = await t.organization.create({ data: { name: data.name } })
        await t.actor.create({
          data: { org_id: org.id, email: data.email.toLowerCase(), password_hash, role: 'org_admin' }
        })
        return org
      })
      res.status(201).json(org)
    })
  )
  app.post(
    '/api/keys',
    admins,
    wrap(async (req, res) => {
      const { email } = z
        .object({ email: z.string().email().max(200) })
        .strict()
        .parse(req.body)
      res.status(201).json({ key: await issueKey(req.org, email.toLowerCase()) })
    })
  )
  app.post(
    '/api/managers',
    admins,
    wrap(async (req, res) => {
      const input = z
        .object({
          email: z.string().email().max(200),
          password: z.string().min(12).max(72),
          warehouses: z.array(uuid).min(1).max(100)
        })
        .strict()
        .parse(req.body)
      const sites = [...new Set(input.warehouses)]
      const password_hash = await bcrypt.hash(input.password, 12)
      const manager = await tx(async (t) => {
        if ((await t.warehouse.count({ where: { org_id: req.org, id: { in: sites } } })) !== sites.length)
          notFound()
        const actor = await t.actor.create({
          data: {
            org_id: req.org,
            email: input.email.toLowerCase(),
            password_hash,
            role: 'warehouse_manager'
          },
          select: { id: true, email: true, role: true }
        })
        await t.assignment.createMany({
          data: sites.map((warehouse_id) => ({ org_id: req.org, warehouse_id, actor_id: actor.id }))
        })
        return actor
      })
      res.status(201).json(manager)
    })
  )
  app.get(
    '/api/warehouses',
    wrap(async (req, res) =>
      res.json(
        await db.warehouse.findMany({
          where: { org_id: req.org, ...(req.sites && { id: { in: req.sites } }) },
          orderBy: [{ priority: 'asc' }, { id: 'asc' }],
          ...page(req)
        })
      )
    )
  )
  app.post(
    '/api/warehouses',
    admins,
    wrap(async (req, res) =>
      res
        .status(201)
        .json(await db.warehouse.create({ data: { ...siteSchema.parse(req.body), org_id: req.org } }))
    )
  )
  app.patch(
    '/api/warehouses/:id',
    admins,
    wrap(async (req, res) => {
      const result = await db.warehouse.updateMany({
        where: { org_id: req.org, id: uuid.parse(req.params.id) },
        data: siteSchema.partial().parse(req.body)
      })
      if (!result.count) notFound()
      res.sendStatus(204)
    })
  )
  app.get(
    '/api/products',
    wrap(async (req, res) =>
      res.json(
        await db.product.findMany({ where: { org_id: req.org }, orderBy: { sku: 'asc' }, ...page(req) })
      )
    )
  )
  app.post(
    '/api/products',
    admins,
    wrap(async (req, res) =>
      res
        .status(201)
        .json(
          await db.product.create({
            data: { ...z.object({ sku: name, name }).strict().parse(req.body), org_id: req.org }
          })
        )
    )
  )
  app.get(
    '/api/inventory',
    wrap(async (req, res) => {
      const { take, skip } = page(req)
      const sites = req.sites ?? []
      res.json(
        await db.$queryRaw`SELECT s.*,p.sku,p.name AS product,w.name AS warehouse FROM stock s JOIN product p ON p.id=s.product_id AND p.org_id=s.org_id JOIN warehouse w ON w.id=s.warehouse_id AND w.org_id=s.org_id
      WHERE s.org_id=${req.org}::uuid AND (${!req.sites} OR s.warehouse_id=ANY(${sites}::uuid[])) ORDER BY p.sku,w.priority,w.id LIMIT ${take} OFFSET ${skip}`
      )
    })
  )
  app.post(
    '/api/inventory/adjust',
    staff,
    wrap(async (req, res) => {
      const data = z
        .object({
          warehouse_id: uuid,
          product_id: uuid,
          delta: z
            .number()
            .int()
            .min(-1000000)
            .max(1000000)
            .refine((v) => v !== 0),
          reason: name
        })
        .strict()
        .parse(req.body)
      checkSite(req, data.warehouse_id)
      res.json(
        await tx(async (t) => {
          const where = { org_id: req.org, warehouse_id: data.warehouse_id, product_id: data.product_id }
          if (
            !(await t.warehouse.count({ where: { org_id: req.org, id: data.warehouse_id } })) ||
            !(await t.product.count({ where: { org_id: req.org, id: data.product_id } }))
          )
            notFound()
          await t.stock.createMany({ data: [{ ...where, available: 0, reserved: 0 }], skipDuplicates: true })
          const applied = await t.stock.updateMany({
            where: { ...where, available: { gte: Math.max(0, -data.delta) } },
            data: { available: { increment: data.delta } }
          })
          if (!applied.count) throw new Problem(409, 'Adjustment exceeds available stock')
          const row = await t.stock.findFirstOrThrow({ where })
          await t.movement.create({
            data: { org_id: req.org, stock_id: row.id, kind: 'adjust', qty: data.delta, reason: data.reason }
          })
          return row
        })
      )
    })
  )
  app.get(
    '/api/movements',
    staff,
    wrap(async (req, res) => {
      const { take, skip } = page(req),
        sites = req.sites ?? []
      res.json(
        await db.$queryRaw`SELECT m.* FROM movement m JOIN stock s ON s.id=m.stock_id AND s.org_id=m.org_id WHERE m.org_id=${req.org}::uuid AND
      (${!req.sites} OR s.warehouse_id=ANY(${sites}::uuid[])) ORDER BY m.created_at DESC,m.id LIMIT ${take} OFFSET ${skip}`
      )
    })
  )
  async function accept(req, res, crash) {
    if (crash && process.env.DEMO_MODE !== 'true') notFound()
    if (
      [req.body?.payment_mode, req.body?.shipping_mode].some((mode) => mode && mode !== 'success') &&
      (process.env.DEMO_MODE !== 'true' || req.actor.role === 'api_client')
    )
      throw new Problem(403, 'Simulation requires a demo administrator')
    const { order, created } = await ingest(req.org, req.get('idempotency-key'), req.body, req.cid, crash)
    res.status(created ? 201 : 200).json(order)
  }
  app.post(
    '/api/orders',
    operations,
    wrap((req, res) => accept(req, res, false))
  )
  app.post(
    '/api/lab/crash-order',
    admins,
    wrap((req, res) => accept(req, res, true))
  )
  app.post(
    '/api/lab/restore/:id',
    admins,
    wrap(async (req, res) => {
      if (process.env.DEMO_MODE !== 'true') notFound()
      await tx(async (t) => {
        const o = await lockOrder(t, req.org, uuid.parse(req.params.id))
        if (o.payment_mode !== 'outage' && o.shipping_mode !== 'outage')
          throw new Problem(409, 'No simulated outage')
        await t.orders.update({
          where: { id: o.id },
          data: {
            ...(o.payment_mode === 'outage' && { payment_mode: 'success' }),
            ...(o.shipping_mode === 'outage' && { shipping_mode: 'success' })
          }
        })
      })
      res.sendStatus(204)
    })
  )
  app.get(
    '/api/orders',
    operations,
    wrap(async (req, res) =>
      res.json(
        await db.orders.findMany({
          where: { org_id: req.org },
          orderBy: [{ created_at: 'desc' }, { id: 'asc' }],
          ...page(req)
        })
      )
    )
  )
  app.get(
    '/api/orders/:id',
    operations,
    wrap(async (req, res) => {
      const order = await db.orders.findFirst({ where: { org_id: req.org, id: uuid.parse(req.params.id) } })
      if (!order) notFound()
      res.json(order)
    })
  )
  app.post(
    '/api/orders/:id/cancel',
    admins,
    wrap(async (req, res) => {
      await tx(async (t) =>
        terminate(
          t,
          await lockOrder(t, req.org, uuid.parse(req.params.id)),
          'cancelled',
          'operator cancellation',
          req.cid
        )
      )
      res.sendStatus(204)
    })
  )
  app.get(
    '/api/shipments',
    wrap(async (req, res) =>
      res.json(
        await db.shipment.findMany({
          where: { org_id: req.org, ...siteScope(req) },
          orderBy: { due_at: 'desc' },
          ...page(req)
        })
      )
    )
  )
  app.get(
    '/api/events',
    operations,
    wrap(async (req, res) =>
      res.json(
        await db.outbox.findMany({
          where: { org_id: req.org, ...(req.query.order_id && { order_id: uuid.parse(req.query.order_id) }) },
          orderBy: [{ created_at: 'desc' }, { id: 'asc' }],
          ...page(req)
        })
      )
    )
  )
  app.get(
    '/api/orders/:id/history',
    operations,
    wrap(async (req, res) =>
      res.json(
        await db.history.findMany({
          where: { org_id: req.org, order_id: uuid.parse(req.params.id) },
          orderBy: { created_at: 'asc' }
        })
      )
    )
  )
  app.get(
    '/api/orders/:id/evidence',
    operations,
    wrap(async (req, res) => {
      const where = { org_id: req.org, order_id: uuid.parse(req.params.id) }
      const o = await db.orders.findFirst({ where: { org_id: req.org, id: where.order_id } })
      if (!o) notFound()
      const event = await db.outbox.findFirst({ where: { ...where, type: 'PaymentConfirmed' } })
      const [reservations, reserve_movements, first, recovery] = await Promise.all([
        db.reservation.count({ where }),
        db.movement.count({ where: { ...where, kind: 'reserve' } }),
        event && db.processed.findFirst({ where: { event_id: event.id, org_id: req.org } }),
        event && db.recovery.findFirst({ where: { event_id: event.id, org_id: req.org } })
      ])
      res.json({
        state: o.state,
        reservations,
        reserve_movements,
        first_worker: first?.worker_id ?? null,
        recovery
      })
    })
  )
  app.get(
    '/api/failed-jobs',
    admins,
    wrap(async (req, res) => {
      const { take, skip } = page(req)
      res.json(
        await db.$queryRaw`SELECT f.*,o.id AS order_id,(o.payment_mode='outage' OR o.shipping_mode='outage') AS outage
      FROM failed_job f JOIN outbox e ON e.id=f.event_id AND e.org_id=f.org_id JOIN orders o ON o.id=e.order_id AND o.org_id=e.org_id
      WHERE f.org_id=${req.org}::uuid ORDER BY f.created_at DESC,f.id LIMIT ${take} OFFSET ${skip}`
      )
    })
  )
  app.post(
    '/api/failed-jobs/:id/replay',
    admins,
    wrap(async (req, res) => {
      await replay(req.org, uuid.parse(req.params.id))
      res.sendStatus(202)
    })
  )
  app.get(
    '/api/overview',
    operations,
    wrap(async (req, res) => {
      const where = { org_id: req.org }
      const [states, warehouses, stock, failed] = await Promise.all([
        db.orders.groupBy({ by: ['state'], where, _count: true }),
        db.warehouse.count({ where }),
        db.stock.aggregate({ where, _sum: { available: true, reserved: true } }),
        db.failed_job.count({ where: { ...where, replayed: false } })
      ])
      res.json({
        states,
        warehouses,
        available: stock._sum.available || 0,
        reserved: stock._sum.reserved || 0,
        failed_jobs: failed
      })
    })
  )
}
