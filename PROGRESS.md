# FulfillCore verification ledger

| Requirement | Implementation | Verification |
| --- | --- | --- |
| Foundation, migrations and readiness | Implemented | Docker build, migration deployment, Prisma validation, live and ready responses passed on Windows |
| Tenant authorization, warehouse inventory and order lifecycle | Implemented | Integration checks passed for tenant reads and writes, manager assignments, API-client permissions, idempotency, split reservations, concurrent stock claims and refund compensation |
| Outbox, providers and worker processes | Implemented | Broker-confirmed dispatch, real worker consumption, shipment aggregation, signed callbacks and bounded retry/replay passed |
| Recovery, retries, compensation and reconciliation | Implemented | Real RabbitMQ redelivery after process exit 86, duplicate suppression, four-attempt failure and authorized replay passed |
| Seed, integration suite and load measurement | Implemented | Seeder twice produced 3 organizations, 12 warehouses, 108 products and 1,008 orders. All stock rows reconciled to movements and active holds. Initial 60-order load run completed |
| Dashboard, OpenAPI, CI and guides | Pending | Pending |

Git history, actual measurements and outstanding issues are recorded below as checks finish.

- Foundation commit `2dbc530`. Prisma CLI and generated client both use 6.19.0. Verified both public health endpoints through the gateway.
- Tenant and inventory domain commit `31e8f98`. Eight concurrent orders competed for five units. Five reservations committed.
- Worker and outbox commit `238a139`. Seven integration scenarios and eight unit tests passed on December 7, 2026.
- Reliability proof and scheduler commit `78d444a`.
- Initial load run on December 7 used 6 clients and 60 new orders. Acceptance was 7.544 orders/s, average 761.860 ms and p95 1,232.224 ms. All 60 reached delivered in 17.629 s, or 3.403 completed orders/s, with zero HTTP errors or terminal failures.
- Crash proof from the first isolated run: order `b9f80e2c-bf83-4d98-b3bf-350663ccfc77`, event `2d1c3c21-5885-4854-826f-39a07c490755`. Worker `e12e0d16-8c5d-4521-a20b-436300ae71e6` exited with code 86. RabbitMQ redelivered to `c074f8e5-1aac-4148-b852-f60a1c8acebb`. Available/reserved went from 10/0 to 7/3 and then 7/0 on dispatch. The six expected history entries ended at delivered.
