import { createHash, randomBytes } from 'node:crypto'
import bcrypt from 'bcrypt'
import jwt from 'jsonwebtoken'
import { z } from 'zod'
import { db, redis, Problem, required } from './runtime.js'

const secret = required('JWT_SECRET')
export const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next)
const sha = (value) => createHash('sha256').update(value).digest('hex')
export async function rateLimit(key, max, seconds = 60) {
  const n = await redis.eval(
    "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end; return n",
    1,
    'rate:' + key,
    seconds
  )
  if (n > max) throw new Problem(429, 'Rate limit exceeded')
}
export async function login(req, res) {
  const input = z
    .object({ email: z.string().email().max(200), password: z.string().min(1).max(72) })
    .strict()
    .parse(req.body)
  await rateLimit('login/' + sha(req.ip + '/' + input.email), 20)
  const actor = await db.actor.findUnique({ where: { email: input.email.toLowerCase() } })
  if (!actor || actor.role === 'api_client' || !(await bcrypt.compare(input.password, actor.password_hash)))
    throw new Problem(401, 'Invalid credentials')
  res.json({
    token: jwt.sign({}, secret, {
      algorithm: 'HS256',
      issuer: 'fulfillcore',
      audience: 'fulfill-api',
      subject: actor.id,
      expiresIn: '2h'
    }),
    role: actor.role,
    org_id: actor.org_id
  })
}
export const authenticate = wrap(async (req, _res, next) => {
  let where
  if (req.get('x-api-key')) where = { api_hash: sha(req.get('x-api-key')), role: 'api_client' }
  else {
    try {
      const token = (req.get('authorization') || '').match(/^Bearer ([^ ]+)$/)?.[1]
      const claims = jwt.verify(token, secret, {
        algorithms: ['HS256'],
        issuer: 'fulfillcore',
        audience: 'fulfill-api'
      })
      where = { id: z.string().uuid().parse(claims.sub) }
    } catch {
      throw new Problem(401, 'Credentials required')
    }
  }
  const actor = await db.actor.findFirst({
    where,
    select: { id: true, org_id: true, role: true, email: true }
  })
  if (!actor) throw new Problem(401, 'Invalid credentials')
  req.actor = actor
  req.org = actor.org_id
  if (actor.role === 'warehouse_manager')
    req.sites = (await db.assignment.findMany({ where: { org_id: req.org, actor_id: actor.id } })).map(
      (a) => a.warehouse_id
    )
  await rateLimit('actor/' + actor.id, Number(process.env.RATE_LIMIT || 1200))
  next()
})
export const allow =
  (...roles) =>
  (req, _res, next) =>
    roles.includes(req.actor.role) ? next() : next(new Problem(403, 'Role lacks permission'))
export function checkSite(req, id) {
  if (req.sites && !req.sites.includes(id)) throw new Problem(403, 'Warehouse outside assignment')
}
export async function issueKey(org, email) {
  const key = 'fc_' + randomBytes(32).toString('hex')
  await db.actor.create({
    data: { org_id: org, email, role: 'api_client', password_hash: 'disabled', api_hash: sha(key) }
  })
  return key
}
