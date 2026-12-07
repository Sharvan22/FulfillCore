# Seven-minute demonstration

Before the interview, run the README setup, leave the seeded stack running, and open the dashboard and Swagger UI. Run the integration test once to warm Docker's image cache. Keep the generated demo password ready locally.

| Time | Demonstration |
| --- | --- |
| 0:00–0:45 | Run `docker compose ps` and open `/ready`. Point out one image with four Node entry points, PostgreSQL for state, RabbitMQ for work and Redis for rate limits. |
| 0:45–1:30 | Sign in as `org1@fulfill.test`. Read actual order totals, inspect inventory and visit a shipment. Explain available and reserved stock. |
| 1:30–2:30 | Run the order and repeat-request blocks in [API examples](API.md). Compare the returned IDs and view the order's transition history. Change one quantity under the same key and show HTTP 409. |
| 2:30–4:15 | Run the isolated crash proof below. Show exit 86, two worker IDs, RabbitMQ's redelivery flag, one reserve movement and the final delivered state. Open the reservation transaction and the worker exit line. |
| 4:15–5:15 | In Failure Lab choose the payment outage, then run the scenario. Refresh Failed jobs until it shows four attempts. Choose **Restore and replay**. Refresh Orders until the same order reaches delivered. |
| 5:15–6:00 | Sign out and use `warehouse1@fulfill.test`. Show only the Pune depot and its stock. In the integration output, point to the denied cross-tenant order read and out-of-assignment stock adjustment. |
| 6:00–7:00 | Open [the measured benchmark](BENCHMARK.md). Explain the different timing windows. End with the single-node deployment limits and how provider idempotency would work across a real network boundary. |

## Crash proof command

```powershell
docker compose -p fulfillcore-qa run --rm -e INTEGRATION_FIXTURES=1 api npm run test:integration
docker compose -p fulfillcore-qa stop
```

The QA project uses separate volumes and network. The test starts one reservation-capable worker and waits for it to exit. It checks the intermediate database balance before starting the replacement worker and scheduler. The test output includes the actual order ID, event ID and worker IDs for this run. The runner fails if stock, history, deduplication, redelivery or continuation assertions fail. [Integration runner](../scripts/integration.js)

For a visual replay, choose **Worker exit after reservation commit** in Failure Lab. The panel refreshes evidence for that order every two seconds. A single Compose worker restarts with a new process identity. With two workers the surviving replica can consume the redelivery. The integration test controls worker scheduling to make the intermediate state inspectable every time.

## If a service is slow

Check `docker compose ps -a`, `docker compose logs --tail 30 migrate api worker outbox scheduler` and `/ready`. The initial image build and first broker startup can take several minutes. The benchmark includes simulated carrier wait time. Use the saved measurements when demonstrating the results.
