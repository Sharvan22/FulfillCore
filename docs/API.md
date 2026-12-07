# API examples

These PowerShell requests use the fake Copper Finch organization. Start and seed the stack first. The login returns an organization ID from the authenticated account. The server ignores client identity claims in headers and rejects unknown fields in order bodies.

```powershell
$base = 'http://127.0.0.1:3000'
$demoPassword = node --env-file=.env -p "process.env.DEMO_PASSWORD"
$loginBody = @{email='org1@fulfill.test';password=$demoPassword} | ConvertTo-Json
$session = Invoke-RestMethod "$base/auth/login" -Method Post -ContentType application/json -Body $loginBody
$auth = @{Authorization="Bearer $($session.token)"}
Invoke-RestMethod "$base/api/me" -Headers $auth
```

## Accept an order and repeat it

```powershell
$reference = 'WALK-' + [guid]::NewGuid().ToString()
$orderHeaders = $auth.Clone()
$orderHeaders['Idempotency-Key'] = $reference
$inputOrder = @{channel='store';external_id=$reference;region='IN';items=@(@{sku='FC-001';qty=2})}
$json = $inputOrder | ConvertTo-Json -Depth 5
$order = Invoke-RestMethod "$base/api/orders" -Method Post -Headers $orderHeaders -ContentType application/json -Body $json
$repeat = Invoke-RestMethod "$base/api/orders" -Method Post -Headers $orderHeaders -ContentType application/json -Body $json
$order.id -eq $repeat.id
Invoke-RestMethod "$base/api/orders/$($order.id)/history" -Headers $auth
```

The first acceptance returns HTTP 201. An identical submission under the same key returns HTTP 200 with the same order ID and its current state. Changing a quantity under that key returns HTTP 409. Reusing the tenant/channel/external ID with a fresh key also returns HTTP 409. The canonical hash merges repeated SKU lines, sorts them and includes the validated simulation options.

## Adjust inventory

```powershell
$stock = @(Invoke-RestMethod "$base/api/inventory?limit=1" -Headers $auth)[0]
$change = @{warehouse_id=$stock.warehouse_id;product_id=$stock.product_id;delta=5;reason='demo cycle count'} | ConvertTo-Json
Invoke-RestMethod "$base/api/inventory/adjust" -Method Post -Headers $auth -ContentType application/json -Body $change
```

A negative delta must fit the available balance. A warehouse manager can adjust only assigned sites. Deactivate a warehouse with `PATCH /api/warehouses/{id}` and `{"active":false}` to prevent new allocations there.

## Simulate a provider callback

The endpoint is `POST /webhooks/{org}`. A real provider would be provisioned its own tenant signing key. For the simulation, derive the tenant key as HMAC-SHA256 of the organization UUID using the master webhook secret. Sign `<unix-seconds>.<raw JSON bytes>` using that derived binary key. Submit the lowercase hex digest in `X-Signature` and the timestamp in `X-Timestamp`. The server accepts a five-minute clock window. Byte-for-byte JSON matters.

For example, a payment callback body has this shape, using a real order UUID from the API.

```json
{"provider":"payment","order_id":"f7bea90a-d885-43c5-abcf-b557e4d5cfe4","external_id":"provider-observation-123","status":"succeeded"}
```

The integration runner signs the actual bytes, posts the request twice and sends a later stale outcome. `external_id` identifies one provider observation within the tenant. A carrier callback includes `shipment_id` and a `shipped` or `delivered` status. A shipment observation before creation returns 409, which allows a provider to retry. A delivered parcel ignores later shipped observations. [Executable examples](../scripts/integration.js) · [OpenAPI](openapi.json)

## Check queue and worker metrics

These commands query endpoints within the Docker network and print populated metric families.

```powershell
docker compose exec -T api node -e "fetch('http://localhost:3000/metrics').then(r=>r.text()).then(console.log)"
docker compose exec -T worker node -e "fetch('http://localhost:9101/metrics').then(r=>r.text()).then(console.log)"
```

The API reports latency, errors and ready queue depth. The worker reports delivery counts by result and processing latency. RabbitMQ ready depth excludes unacknowledged deliveries.
