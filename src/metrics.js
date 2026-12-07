import { Counter, Histogram, Gauge, register } from 'prom-client'
export { register }
export const latency = new Histogram({
  name: 'fulfill_api_seconds',
  help: 'HTTP request duration',
  labelNames: ['method', 'route', 'status']
})
export const errors = new Counter({
  name: 'fulfill_api_errors_total',
  help: 'HTTP errors',
  labelNames: ['status']
})
export const depth = new Gauge({
  name: 'fulfill_queue_ready',
  help: 'RabbitMQ ready messages',
  labelNames: ['queue']
})
export const jobs = new Counter({
  name: 'fulfill_worker_deliveries_total',
  help: 'Worker deliveries by outcome',
  labelNames: ['queue', 'result']
})
export const jobTime = new Histogram({
  name: 'fulfill_worker_seconds',
  help: 'Worker processing duration',
  labelNames: ['queue']
})
