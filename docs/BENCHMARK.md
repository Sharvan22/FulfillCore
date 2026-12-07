# Performance Benchmark

## Test Environment

- Date: December 7, 2026
- CPU: AMD Ryzen 7 7735HS
- RAM: 16 GB
- OS: Windows 11
- Infrastructure: Docker Desktop
- Database: PostgreSQL
- Cache: Redis
- Message broker: RabbitMQ
- External providers: Local simulators

## Workload

- Total orders: 60
- Concurrent clients: 6
- Test type: Order ingestion and end-to-end fulfillment

## Measured Results

| Metric | Result |
|---|---:|
| Submitted orders | 60 |
| Accepted orders | 60 |
| Delivered orders | 60 |
| Acceptance errors | 0 |
| Terminal failures | 0 |
| Incomplete orders | 0 |
| Polling errors | 0 |
| Acceptance duration | 0.654 seconds |
| Acceptance throughput | 91.799 orders/sec |
| Average API latency | 63.699 ms |
| P95 API latency | 90.537 ms |
| End-to-end duration | 7.058 seconds |
| Fulfillment throughput | 8.501 orders/sec |

## Reproduction

With the Docker Compose environment running and seeded,
execute the following in PowerShell:

    $env:LOAD_ORDERS = "60"
    $env:LOAD_CONCURRENCY = "6"
    $env:LOAD_REPORT = "docs/benchmark.json"
    npm run load

Raw measurements are available in benchmark.json.

## Interpretation

API acceptance is asynchronous. Orders are persisted before
background workers complete payment verification, inventory
reservation, processing and shipment.

Acceptance throughput therefore differs from completed
fulfillment throughput.

## Limitations

- Measurements were taken on a single development laptop.
- External payment and shipping providers are simulated.
- The workload is limited to 60 orders and six clients.
- Results are not production capacity guarantees.
- Sustained traffic, multi-region latency, infrastructure
  failover and production provider latency were not measured.
- Performance may vary with hardware, resource contention,
  database size and worker concurrency.
