import { PrismaClient } from '@prisma/client'
import Redis from 'ioredis'
import pino from 'pino'
import { setTimeout as sleep } from 'node:timers/promises'
export { sleep }
export const db = new PrismaClient()
export const redis = new Redis(process.env.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1, commandTimeout: 2000 })
export const log = pino({ redact: ['password','authorization','secret','token','apiKey'] })
redis.on('error', () => log.warn('Redis connection unavailable'))
export class Problem extends Error {
  constructor(status, message) { super(message); this.status = status }
}
export const tx = fn => db.$transaction(fn, { timeout: 12000, maxWait: 10000 })
export const required = key => {
  const value = process.env[key]
  if (!value || value.length < 32) throw new Error(key + ' requires at least 32 characters')
  return value
}
export async function closeDb() { redis.disconnect(); await db.$disconnect() }
