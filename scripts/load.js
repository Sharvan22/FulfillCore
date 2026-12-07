import 'dotenv/config'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
const url = process.env.LOAD_URL || 'http://127.0.0.1:' + (process.env.API_PORT || 3000)
const count = Number(process.env.LOAD_ORDERS || 60),
  concurrency = Number(process.env.LOAD_CONCURRENCY || 6)
if (
  !Number.isInteger(count) ||
  count < 1 ||
  count > 150 ||
  !Number.isInteger(concurrency) ||
  concurrency < 1 ||
  concurrency > 30
)
  throw new Error('Use 1–150 orders and 1–30 clients')
const login = await fetch(url + '/auth/login', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: 'org1@fulfill.test', password: process.env.DEMO_PASSWORD })
})
if (!login.ok) throw new Error('Login failed: ' + login.status)
const token = (await login.json()).token,
  run = randomUUID()
const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' }
const samples = [],
  accepted = new Set(),
  failures = {}
const started_at = new Date().toISOString(),
  start = performance.now()
let cursor = 0
await Promise.all(
  Array.from({ length: concurrency }, async () => {
    while (cursor < count) {
      const i = cursor++,
        external_id = 'LOAD-' + run + '-' + i,
        begin = performance.now()
      try {
        const result = await fetch(url + '/api/orders', {
          method: 'POST',
          headers: { ...headers, 'idempotency-key': external_id },
          signal: AbortSignal.timeout(30000),
          body: JSON.stringify({
            external_id,
            channel: 'store',
            region: 'IN',
            items: [{ sku: 'FC-' + String(1 + (i % 20)).padStart(3, '0'), qty: 1 }]
          })
        })
        const data = await result.json()
        if (result.status === 201) accepted.add(data.id)
        else failures[result.status] = (failures[result.status] || 0) + 1
      } catch (e) {
        failures[e.name] = (failures[e.name] || 0) + 1
      }
      samples.push(performance.now() - begin)
    }
  })
)
const acceptance = (performance.now() - start) / 1000
let delivered = 0,
  terminalFailures = 0,
  pollErrors = 0
const deadline = performance.now() + 180000
while (delivered + terminalFailures < accepted.size && performance.now() < deadline) {
  const result = await fetch(url + '/api/orders?limit=200', { headers, signal: AbortSignal.timeout(10000) })
  if (result.ok) {
    const batch = (await result.json()).filter((o) => accepted.has(o.id))
    delivered = batch.filter((o) => o.state === 'delivered').length
    terminalFailures = batch.filter((o) => ['failed', 'cancelled'].includes(o.state)).length
  } else pollErrors++
  if (delivered + terminalFailures < accepted.size) await sleep(500)
}
const endToEnd = (performance.now() - start) / 1000,
  round = (n) => Number(n.toFixed(3))
samples.sort((a, b) => a - b)
const report = {
  run,
  started_at,
  orders: count,
  concurrency,
  accepted: accepted.size,
  acceptance_errors: failures,
  acceptance_seconds: round(acceptance),
  acceptance_orders_per_second: round(accepted.size / acceptance),
  api_average_ms: round(samples.reduce((a, b) => a + b, 0) / samples.length),
  api_p95_ms: round(samples[Math.ceil(samples.length * 0.95) - 1]),
  delivered,
  terminal_failures: terminalFailures,
  incomplete: accepted.size - delivered - terminalFailures,
  poll_errors: pollErrors,
  end_to_end_seconds: round(endToEnd),
  completed_orders_per_second: round(delivered / endToEnd)
}
console.log(JSON.stringify(report, null, 2))
if (process.env.LOAD_REPORT) await writeFile(process.env.LOAD_REPORT, JSON.stringify(report, null, 2) + '\n')
if (delivered !== count || pollErrors) process.exitCode = 1
