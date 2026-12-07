-- Tenant-qualified references also protect integrity for internal writers.

CREATE TABLE organization (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL
);

CREATE TABLE actor (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organization(id),
  email text NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL,
  api_hash text,
  UNIQUE (email),
  UNIQUE (api_hash),
  UNIQUE (org_id, id)
);

CREATE TABLE warehouse (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organization(id),
  name text NOT NULL,
  location text NOT NULL,
  priority integer NOT NULL,
  regions text[] NOT NULL,
  active boolean NOT NULL,
  UNIQUE (org_id, name),
  UNIQUE (org_id, id)
);

CREATE TABLE assignment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organization(id),
  actor_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  FOREIGN KEY (org_id, actor_id) REFERENCES actor(org_id, id),
  FOREIGN KEY (org_id, warehouse_id) REFERENCES warehouse(org_id, id),
  UNIQUE (actor_id, warehouse_id),
  UNIQUE (org_id, id)
);

CREATE TABLE product (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organization(id),
  sku text NOT NULL,
  name text NOT NULL,
  UNIQUE (org_id, sku),
  UNIQUE (org_id, id)
);

CREATE TABLE stock (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organization(id),
  product_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  available integer NOT NULL,
  reserved integer NOT NULL,
  FOREIGN KEY (org_id, product_id) REFERENCES product(org_id, id),
  FOREIGN KEY (org_id, warehouse_id) REFERENCES warehouse(org_id, id),
  UNIQUE (org_id, warehouse_id, product_id),
  UNIQUE (org_id, id)
);

CREATE TABLE orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organization(id),
  external_id text NOT NULL,
  channel text NOT NULL,
  idem_key text NOT NULL,
  request_hash text NOT NULL,
  region text NOT NULL,
  state text NOT NULL,
  items jsonb NOT NULL,
  payment_mode text NOT NULL,
  shipping_mode text NOT NULL,
  crash_demo boolean NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  UNIQUE (org_id, idem_key),
  UNIQUE (org_id, channel, external_id),
  UNIQUE (org_id, id)
);

CREATE TABLE reservation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organization(id),
  order_id uuid NOT NULL,
  stock_id uuid NOT NULL,
  qty integer NOT NULL,
  state text NOT NULL,
  expires_at timestamptz(3) NOT NULL,
  FOREIGN KEY (org_id, order_id) REFERENCES orders(org_id, id),
  FOREIGN KEY (org_id, stock_id) REFERENCES stock(org_id, id),
  UNIQUE (order_id, stock_id),
  UNIQUE (org_id, id)
);

CREATE TABLE movement (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organization(id),
  stock_id uuid NOT NULL,
  order_id uuid,
  kind text NOT NULL,
  qty integer NOT NULL,
  reason text NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, stock_id) REFERENCES stock(org_id, id),
  FOREIGN KEY (org_id, order_id) REFERENCES orders(org_id, id),
  UNIQUE (order_id, stock_id, kind),
  UNIQUE (org_id, id)
);

CREATE TABLE history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organization(id),
  order_id uuid NOT NULL,
  from_state text,
  to_state text NOT NULL,
  reason text NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, order_id) REFERENCES orders(org_id, id),
  UNIQUE (order_id, to_state),
  UNIQUE (org_id, id)
);

CREATE TABLE shipment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organization(id),
  order_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  status text NOT NULL,
  tracking text NOT NULL,
  due_at timestamptz(3) NOT NULL,
  FOREIGN KEY (org_id, order_id) REFERENCES orders(org_id, id),
  FOREIGN KEY (org_id, warehouse_id) REFERENCES warehouse(org_id, id),
  UNIQUE (order_id, warehouse_id),
  UNIQUE (org_id, id)
);

CREATE TABLE operation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organization(id),
  order_id uuid NOT NULL,
  key text NOT NULL,
  kind text NOT NULL,
  status text NOT NULL,
  due_at timestamptz(3) NOT NULL,
  FOREIGN KEY (org_id, order_id) REFERENCES orders(org_id, id),
  UNIQUE (org_id, key),
  UNIQUE (org_id, id)
);

CREATE TABLE outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organization(id),
  order_id uuid NOT NULL,
  type text NOT NULL,
  version integer NOT NULL,
  correlation_id text NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  available_at timestamptz(3) NOT NULL,
  sent_at timestamptz(3),
  attempt integer NOT NULL,
  FOREIGN KEY (org_id, order_id) REFERENCES orders(org_id, id),
  UNIQUE (org_id, id)
);

CREATE TABLE processed (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organization(id),
  event_id uuid NOT NULL,
  worker_id text NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, event_id) REFERENCES outbox(org_id, id),
  UNIQUE (event_id),
  UNIQUE (org_id, id)
);

CREATE TABLE recovery (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organization(id),
  event_id uuid NOT NULL,
  worker_id text NOT NULL,
  redelivered boolean NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, event_id) REFERENCES outbox(org_id, id),
  UNIQUE (event_id),
  UNIQUE (org_id, id)
);

CREATE TABLE failed_job (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organization(id),
  event_id uuid NOT NULL,
  message text NOT NULL,
  attempts integer NOT NULL,
  replayed boolean NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, event_id) REFERENCES outbox(org_id, id),
  UNIQUE (event_id),
  UNIQUE (org_id, id)
);

CREATE TABLE webhook (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organization(id),
  provider text NOT NULL,
  external_id text NOT NULL,
  order_id uuid NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, order_id) REFERENCES orders(org_id, id),
  UNIQUE (org_id, provider, external_id),
  UNIQUE (org_id, id)
);

CREATE TABLE notification (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organization(id),
  event_id uuid NOT NULL,
  order_id uuid NOT NULL,
  message text NOT NULL,
  FOREIGN KEY (org_id, event_id) REFERENCES outbox(org_id, id),
  FOREIGN KEY (org_id, order_id) REFERENCES orders(org_id, id),
  UNIQUE (event_id),
  UNIQUE (org_id, id)
);

ALTER TABLE stock ADD CHECK (available >= 0 AND reserved >= 0);
ALTER TABLE reservation ADD CHECK (qty > 0 AND state IN ('held','released','consumed'));
ALTER TABLE movement ADD CHECK (qty <> 0 AND kind IN ('adjust','reserve','release','ship'));
ALTER TABLE orders ADD CHECK (state IN ('pending','payment_confirmed','inventory_reserved','processing','shipped','delivered','cancelled','failed'));
ALTER TABLE shipment ADD CHECK (status IN ('created','shipped','delivered','cancelled'));
ALTER TABLE actor ADD CHECK (role IN ('super_admin','org_admin','warehouse_manager','api_client'));
CREATE INDEX outbox_dispatch ON outbox(available_at,created_at) WHERE sent_at IS NULL;
CREATE INDEX orders_listing ON orders(org_id,created_at DESC);
CREATE INDEX reservation_expiry ON reservation(expires_at) WHERE state='held';
CREATE INDEX shipment_due ON shipment(due_at) WHERE status IN ('created','shipped');
CREATE INDEX pending_operations ON operation(due_at) WHERE status='pending';
CREATE FUNCTION immutable_row() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'append-only ledger'; END; $$;
CREATE TRIGGER movement_immutable BEFORE UPDATE OR DELETE ON movement FOR EACH ROW EXECUTE FUNCTION immutable_row();
CREATE TRIGGER history_immutable BEFORE UPDATE OR DELETE ON history FOR EACH ROW EXECUTE FUNCTION immutable_row();
