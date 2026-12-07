# Interview guide

## Trace one order from the browser to a parcel

Start in [the React dashboard](../frontend/src/main.jsx). A sales channel sends an external order ID, region, SKU quantities and an idempotency key. [Express routes](../src/routes.js) validate the request and use the organization supplied by [the authentication middleware](../src/auth.js). Passing a different organization in an order body fails validation.

In a MERN app you might save an order document and call another service from the request handler. Here the API saves the order, its first history entry and an instruction to verify payment in one transaction. The instruction lives in the outbox table. The API can respond while a worker handles payment. The order survives even if RabbitMQ is briefly unavailable after acceptance. [Order ingestion](../src/domain/orders.js)

## Why PostgreSQL handles stock

Suppose two buyers each want the last unit. Reading a balance of one twice and then saving two reservations would oversell. A PostgreSQL row lock lets one transaction finish while another waits. The second sees the updated balance. The allocation query locks candidate rows in a consistent UUID order, then selects warehouses by configured priority. A conditional update and database check also enforce a nonnegative balance. A partial plan never reaches a stock update. [Inventory logic](../src/domain/inventory.js) · [Database constraints](../prisma/migrations/202612070001_foundation/migration.sql)

Available units can be promised to a customer. Reserved units are held for an accepted allocation. Carrier handoff removes units from reserved. Cancellation adds held units back to available. A separate append-only movement ledger makes the balances auditable. Run `docker compose exec -T api node scripts/verify-seed.js` to compare every stock row with its movements and live reservations.

## Redis and RabbitMQ have different jobs

Redis keeps short-lived request counters. An atomic Lua operation increments a counter and sets its expiry. Two API replicas see the same counter. Clearing the rate-limit data changes the current quota window. It does not change any inventory balances. [Rate limiting and auth](../src/auth.js)

RabbitMQ holds messages until consumers acknowledge them. Each queue has a job category. Workers use manual acknowledgements so a process can fail mid-delivery. Persistent messages and durable queues survive an ordinary broker restart with its volume. A publisher confirmation tells the outbox publisher that RabbitMQ accepted a message. A consumer acknowledgement tells RabbitMQ that a worker finished handling it. [Queue declarations](../src/broker.js) · [Publisher](../src/outbox.js) · [Worker](../src/worker.js)

## Explain the crash at the exact line

1. In [the job handler](../src/domain/jobs.js), a worker locks the order and authoritative outbox row. It inserts a processed-event marker with a unique event ID.
2. In the same transaction, it reserves stock, inserts the movements, changes the order state and emits the next event. If a write fails, PostgreSQL rolls all of these changes back together.
3. For a demo crash order, the handler returns `crash_after_commit`. The worker awaits the transaction, then exits with code 86 before calling `ch.ack`.
4. RabbitMQ detects the closed connection and redelivers. A second process finds that the marker already exists, records the redelivery evidence and acknowledges. The earlier transaction already queued the next fulfillment step.
5. The [integration runner](../scripts/integration.js) starts with ten units, reserves three, checks seven available and three reserved immediately after exit, then observes seven available and zero reserved after delivery. It compares both worker IDs and verifies a single reserve movement.

If failure occurs before commit, the second worker can perform the entire reservation. If the publisher dies after broker confirmation and before marking the outbox row as sent, it may publish the same event again. Both paths use the same database uniqueness guarantee for effective-once business effects under at-least-once delivery.

## Why the scheduler also takes locks

A timer can fire on two replicas at the same time. The scheduler asks PostgreSQL for due work with `FOR UPDATE SKIP LOCKED`. A second replica skips an order already being handled. Webhooks and workers also lock that order before applying effects. Payment completion, reservation expiry and shipping observations can therefore race without creating two refunds or reversing a delivered shipment. Inspection of all parcels decides when the order as a whole has shipped or been delivered. [Scheduler](../src/scheduler.js) · [Provider outcomes](../src/domain/providers.js)

## Explain retries, payment failures and refunds

A simulated decline is a business decision. The order can fail immediately. A temporary outage could recover, so the job records a later retry time in the outbox. Exponential backoff increases the time between attempts and jitter spreads concurrent retries across time. After four attempts, an administrator can inspect the failed job, restore a simulated outage and request replay. Stable operation keys such as `pay/<order>` and `refund/<order>` make repeat financial operations recognizable. [Jobs and replay](../src/domain/jobs.js)

## Read the Compose file as a MERN developer

A Dockerfile builds an image containing Node, generated Prisma client, application and UI assets. A container runs a process from that image. Compose names the services, wires the network and supplies environment variables. The API reaches the database at host `db` inside the network. Windows reaches nginx through `localhost:3000`. Named volumes preserve database, Redis and broker data across container replacement. The migration container exits successfully once its schema work is done. Restarting a worker replaces memory and leaves PostgreSQL and RabbitMQ state available. [Dockerfile](../Dockerfile) · [Compose](../compose.yaml)

## Read operational evidence

- `/live` reports that the API process can answer. `/ready` queries PostgreSQL, pings Redis and checks a RabbitMQ queue.
- Pino writes JSON to stdout. Follow one request using its correlation ID in `docker compose logs api worker outbox`. Worker entries include the event ID, worker ID, outcome and redelivery flag.
- Prometheus can scrape `api:3000/metrics` and `worker:9101/metrics` inside the Compose network. API histograms record durations, counters accumulate errors, and gauges report ready messages per queue. Worker counters and histograms describe deliveries and processing time. Scrape each replica when scaling.
- Grafana displays queries over a time-series database such as Prometheus. This submission exposes scrape endpoints and a live application dashboard. The load-test JSON comes directly from measured HTTP requests and observed order completion. [Metrics](../src/metrics.js) · [Load driver](../scripts/load.js)

## Questions worth practising

**Can you guarantee that RabbitMQ delivers exactly once?** A broker may redeliver. The unique processed marker plus the business transaction prevents that repeat from reserving stock again.

**Why can acceptance throughput be higher than delivered throughput?** The HTTP call ends after a small database transaction. Delivery includes multiple queues, provider operations, stock locking and scheduled status observations. Compare the two measured windows in [the benchmark](BENCHMARK.md).

**What changes with real carrier and payment APIs?** A local database transaction cannot roll back an external charge. Persist the operation request first, use a stable provider idempotency key, verify signed callbacks and reconcile uncertain provider outcomes before retrying a charge.
