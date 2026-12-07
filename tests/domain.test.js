import { describe, it, expect } from 'vitest'
import { canonical, transitions, transition } from '../src/domain/orders.js'
import { planAllocation } from '../src/domain/inventory.js'
import { backoff } from '../src/domain/jobs.js'
const body = {
  external_id: 'X',
  channel: 'store',
  region: 'IN',
  items: [
    { sku: 'B', qty: 1 },
    { sku: 'A', qty: 2 }
  ]
}
describe('acceptance and lifecycle', () => {
  it('hashes normalized quantities and stable key order', () =>
    expect(canonical(body).hash).toBe(
      canonical({
        ...body,
        items: [
          { sku: 'A', qty: 1 },
          { sku: 'B', qty: 1 },
          { sku: 'A', qty: 1 }
        ]
      }).hash
    ))
  it('rejects unknown tenant overrides', () =>
    expect(() => canonical({ ...body, org_id: 'other' })).toThrow())
  it('rejects invalid state edges before writing', async () =>
    await expect(transition({}, { state: 'delivered' }, 'processing', 'late')).rejects.toThrow(
      'Invalid transition'
    ))
  it('keeps all terminal states closed', () => {
    for (const s of ['delivered', 'cancelled', 'failed']) expect(transitions[s]).toEqual([])
  })
  it('bounds retry jitter', () => {
    for (let i = 0; i < 4; i++) {
      const n = backoff(i)
      expect(n).toBeGreaterThanOrEqual(250 * 2 ** i)
      expect(n).toBeLessThanOrEqual(250 * 2 ** i + 150)
    }
  })
})
describe('allocation planning', () => {
  const rows = [
    { sku: 'A', available: 1, warehouse_id: 'a', priority: 1 },
    { sku: 'A', available: 3, warehouse_id: 'b', priority: 2 }
  ]
  it('prefers one lower-priority site to a split', () =>
    expect(planAllocation(rows, [{ sku: 'A', qty: 3 }]).map((p) => p.row.warehouse_id)).toEqual(['b']))
  it('splits only when needed', () =>
    expect(planAllocation(rows, [{ sku: 'A', qty: 4 }]).map((p) => p.qty)).toEqual([1, 3]))
  it('returns no partial plan on shortage', () =>
    expect(planAllocation(rows, [{ sku: 'A', qty: 5 }])).toBeNull())
})
