# Runtime architecture

```mermaid
flowchart LR
  UI[Dashboard or sales channel] --> GW[Local nginx gateway]
  GW --> API[Express API replicas]
  API --> R[Redis rate counters]
  API --> DB[(PostgreSQL)]
  DB --> P[Outbox publisher]
  P --> MQ[RabbitMQ durable queues]
  MQ --> W[Worker replicas]
  W --> DB
  S[Scheduler replicas] --> DB
  H[Signed provider callbacks] --> API
```

The API writes an order, its initial history and an outbox row together. The publisher locks ready rows with `FOR UPDATE SKIP LOCKED`, waits for RabbitMQ confirmations and stamps their publication time. Each consumer locks the tenant's order, reads the authoritative event and claims a unique event ID inside the transaction that applies its effects.

Inventory lives in a row per organization, warehouse and SKU. Allocation locks candidate rows in UUID order, tries a single complete warehouse first and then traverses sites in priority order. It validates the whole plan before incrementing reserved stock. Carrier handoff consumes reservations. Cancellation or failure releases held units and creates an idempotent simulated refund if payment settled.

Each event type has one business consumer queue. The notify queue records a local notification. Workers can serve selected queues with `WORKER_QUEUES=reservation,processing`. The scheduler polls persisted due times under order locks. Callbacks and scheduled jobs use the same payment and shipment logic.
