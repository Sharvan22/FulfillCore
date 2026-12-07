import amqp from 'amqplib'
import { log } from './runtime.js'

export const routes = {
  OrderCreated: 'payment',
  PaymentConfirmed: 'reservation',
  InventoryReserved: 'processing',
  OrderProcessing: 'shipping',
  ShipmentCreated: 'notification',
  OrderCancelled: 'notification',
  OrderFailed: 'notification',
  OrderDelivered: 'notification',
  JobDead: 'dead'
}
export const queues = [...new Set(Object.values(routes))]
export const queueName = (name) => 'fulfill.v1.' + name
export async function connectBroker() {
  const conn = await amqp.connect(process.env.RABBIT_URL + '?heartbeat=10', { timeout: 3500 })
  conn.on('error', () => log.warn('RabbitMQ connection interrupted'))
  const ch = await conn.createConfirmChannel()
  ch.on('error', () => log.warn('RabbitMQ channel interrupted'))
  for (const name of queues)
    await ch.assertQueue(queueName(name), {
      durable: true,
      arguments:
        name === 'dead'
          ? {}
          : {
              'x-dead-letter-exchange': '',
              'x-dead-letter-routing-key': queueName('dead')
            }
    })
  return { conn, ch }
}
