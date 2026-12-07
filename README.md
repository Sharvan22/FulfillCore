# FulfillCore

FulfillCore accepts orders from three simulated sales channels, reserves inventory across warehouses and tracks each parcel through delivery. PostgreSQL owns order and stock state. RabbitMQ delivers work to replaceable Node.js workers.

## Run locally

From the repository root, with Docker Desktop running and Node 20.19 or compatible installed, run these five commands. The first build downloads the pinned application dependencies.

```powershell
npm run env
docker compose build migrate
docker compose up -d --no-build --wait
docker compose run --rm seed
node --env-file=.env -p "process.env.DEMO_PASSWORD"
```

Open the [dashboard](http://localhost:3000) or [Swagger UI](http://localhost:3000/docs/). Sign in with **org1@fulfill.test** and the generated demo password printed by the last command. Local secrets are in the ignored `.env`. Preserve it when reusing the database volume. The gateway binds to loopback. PostgreSQL, RabbitMQ and Redis use the internal Compose network.

| Demo login | Access |
| --- | --- |
| `org1@fulfill.test` | Copper Finch organization administrator |
| `warehouse1@fulfill.test` | Copper Finch manager assigned to the Pune depot |
| `org2@fulfill.test`, `org3@fulfill.test` | Separate tenant data |
| `super1@fulfill.test` | Organization provisioning and directory plus operations in its credential tenant |

All seeded people use the generated demo password. Administrators can issue a random API client key at `POST /api/keys` and provision warehouse managers at `POST /api/managers`. API clients send `X-API-Key`. The database stores the SHA-256 digest of the high-entropy key. Passwords use bcrypt.

## Verify the assignment

```powershell
docker compose exec -T api npm test
docker compose -p fulfillcore-qa run --rm -e INTEGRATION_FIXTURES=1 api npm run test:integration
docker compose -p fulfillcore-qa stop
docker compose exec -T api node scripts/verify-seed.js
```

Use the separate `fulfillcore-qa` Compose project for the integration suite. The test runner starts its own worker, publisher and scheduler processes and builds unique tenant fixtures. Its first worker listens to payment and reservation queues, exits with code 86 after the reservation transaction commits, and leaves the RabbitMQ delivery unacknowledged. A fresh worker checks the processed marker, records RabbitMQ's redelivery flag and finishes the order. The runner asserts worker identities, stock balances, movement and reservation counts, and the full order history.

For a host-side repeat of the benchmark, run `npm ci` and `npm run load` against a seeded, running stack. Set `LOAD_ORDERS`, `LOAD_CONCURRENCY` or `LOAD_REPORT` to override the defaults. Each run creates fresh synthetic orders. The browser smoke test runs with `node scripts/ui-smoke.js` using installed Windows Edge, a Chromium executable in `BROWSER_PATH`, or a browser installed by `npx playwright-core install chromium`.

## Architecture

```mermaid
flowchart LR
  Channel[Sales channels and dashboard] --> Gateway[nginx]
  Gateway --> API[Express API]
  API --> Redis[Redis rate limits]
  API --> PG[(PostgreSQL)]
  PG --> Publisher[Outbox publisher]
  Publisher --> MQ[RabbitMQ]
  MQ --> Workers[Payment / reserve / process / ship / notify]
  Workers --> PG
  Scheduler[Due payments, parcels and reservations] --> PG
  Hooks[HMAC provider callbacks] --> API
```

The API, worker, outbox publisher and scheduler share the same domain code and Docker image. Each has its own process entry point. Deploy additional consumers with `docker compose up -d --no-build --scale api=2 --scale worker=2`. nginx re-resolves API service addresses. Only the gateway binds a host port. The migration service runs before application startup and grants a separate application role access to business tables. [Architecture details](docs/ARCHITECTURE.md)

## Engineering decisions

- **Commit boundary.** Reservation rows, stock deltas, immutable movement history, order transition, the processed-event marker and the next outbox event share a PostgreSQL transaction. Publisher confirmation and consumer acknowledgement are separate network operations. A crash between them can cause duplicate delivery. A unique event marker makes that duplicate safe.
- **Allocation.** Lock the order and matching stock rows, choose a single warehouse when possible, then split in priority order. Warehouse UUID breaks priority ties. A shortage fails the whole allocation and refunds a settled simulated payment. Candidate-row locking favors predictable correctness under contention. Large catalogs or hot SKUs would warrant narrower candidate selection and a contention benchmark.
- **Retry and replay.** Domain declines fail and compensate the order. Temporary provider outages get four attempts with backoff and jitter. Exhausted or permanent job errors create a database record and a durable dead-letter notice. Replay requires an administrator. An irrecoverable malformed broker envelope is rejected to the broker DLQ before tenant attribution.
- **Tenant scope.** JWTs identify actors. The API loads their role and organization on each request. Tenant-qualified foreign keys and scoped queries protect relationships. Managers see assigned-site operations. Super admins provision organizations without an arbitrary tenant-override header. PostgreSQL row-level security would provide a further independent layer.
- **Integrations.** Payment, refund, carrier and notification side effects are local simulations. Delayed operations persist due times. A production provider would need its own idempotency contract, credentials, external delivery integration and settlement reconciliation.
- **Operations.** This laptop deployment runs one PostgreSQL, Redis and RabbitMQ instance each, with persistent volumes. Database backups, clustered broker failover, HTTPS termination, key rotation and a hosted Prometheus/Grafana deployment are outside the demo. The same image includes migration and test tools for reproducible local runs.
- **UI and data.** The React dashboard reads live APIs. JWTs stay in browser memory, so reloading the page requires sign-in. Seed history is an explicit synthetic import. The seed command creates 1,008 orders across 3 organizations, then allows pending work to proceed. Running it again preserves existing work.

## Submission material

| Material | Location |
| --- | --- |
| Verified requirements, known issues and milestone hashes | [Progress ledger](PROGRESS.md) |
| Actual acceptance and completion measurements | [Benchmark](docs/BENCHMARK.md) and [raw JSON](docs/benchmark.json) |
| Timed walkthrough and real crash demo | [Demo script](docs/DEMO.md) |
| Beginner-friendly code walkthrough | [Interview guide](docs/INTERVIEW_GUIDE.md) |
| Requests and provider signature format | [API examples](docs/API.md) |
| Machine-readable API contract | [OpenAPI](docs/openapi.json) |
| CI configuration | [GitHub Actions](.github/workflows/ci.yml) |

`docker compose stop` preserves local data and stops the demo.
