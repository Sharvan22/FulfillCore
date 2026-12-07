import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './style.css'

const views = [
  'Overview',
  'Orders',
  'Warehouses',
  'Inventory',
  'Shipments',
  'Event timeline',
  'Failed jobs',
  'System health',
  'Failure Lab'
]
const endpoints = {
  Orders: 'orders',
  Warehouses: 'warehouses',
  Inventory: 'inventory',
  Shipments: 'shipments',
  'Event timeline': 'events',
  'Failed jobs': 'failed-jobs'
}
const fields = {
  Orders: [
    ['external_id', 'Reference'],
    ['channel', 'Channel'],
    ['state', 'State'],
    ['region', 'Region'],
    ['created_at', 'Received']
  ],
  Warehouses: [
    ['name', 'Warehouse'],
    ['location', 'Location'],
    ['priority', 'Priority'],
    ['regions', 'Regions'],
    ['active', 'Active']
  ],
  Inventory: [
    ['sku', 'SKU'],
    ['product', 'Product'],
    ['warehouse', 'Warehouse'],
    ['available', 'Available'],
    ['reserved', 'Reserved']
  ],
  Shipments: [
    ['tracking', 'Tracking reference'],
    ['order_id', 'Order'],
    ['status', 'Status'],
    ['due_at', 'Next check']
  ],
  'Event timeline': [
    ['type', 'Event'],
    ['order_id', 'Order'],
    ['created_at', 'Recorded'],
    ['attempt', 'Retry'],
    ['correlation_id', 'Correlation']
  ],
  'Failed jobs': [
    ['message', 'Cause'],
    ['order_id', 'Order'],
    ['attempts', 'Attempts'],
    ['created_at', 'Recorded'],
    ['replayed', 'Replay requested']
  ]
}
const title = (s) =>
  String(s)
    .replaceAll('_', ' ')
    .replace(/^./, (c) => c.toUpperCase())
const number = (n) => Number(n).toLocaleString()
async function call(path, token, options = {}) {
  const r = await fetch(path, {
    ...options,
    headers: {
      'content-type': 'application/json',
      ...(token && { Authorization: 'Bearer ' + token }),
      ...options.headers
    }
  })
  if (r.status === 204) return null
  if (!r.ok) {
    const body = await r.json().catch(() => ({}))
    throw new Error(body.error || 'Request failed (' + r.status + ')')
  }
  return r.headers.get('content-type')?.includes('json') ? r.json() : r.text()
}
function Brand() {
  return (
    <div className="brand">
      <span className="brand-mark" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      FulfillCore
    </div>
  )
}
function Login({ onLogin }) {
  const [email, setEmail] = useState('org1@fulfill.test'),
    [password, setPassword] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  async function submit(e) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const data = await call('/auth/login', null, {
        method: 'POST',
        body: JSON.stringify({ email, password })
      })
      onLogin(data.token)
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <main className="login">
      <section>
        <Brand />
        <h1>Operations sign-in</h1>
        <form onSubmit={submit}>
          <label>
            Email
            <input
              type="email"
              autoComplete="username"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
          <label>
            Password
            <input
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          {error && <p role="alert">{error}</p>}
          <button className="primary" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      </section>
    </main>
  )
}
function Cell({ field, value }) {
  if (value == null) return '—'
  if (['state', 'status'].includes(field)) return <span className={'chip ' + value}>{title(value)}</span>
  if (field.endsWith('_at'))
    return (
      <time dateTime={value}>
        {new Date(value).toLocaleString(undefined, {
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit'
        })}
      </time>
    )
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (Array.isArray(value)) return value.join(', ')
  if (['order_id', 'correlation_id', 'tracking'].includes(field))
    return (
      <span className="mono" title={value}>
        {value.length > 20 ? value.slice(0, 14) + '…' : value}
      </span>
    )
  return String(value)
}
function Table({ view, rows, action }) {
  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            {fields[view].map(([key, label]) => (
              <th key={key}>{label}</th>
            ))}
            {action && <th>Action</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              {fields[view].map(([key]) => (
                <td key={key}>
                  <Cell field={key} value={row[key]} />
                </td>
              ))}
              {action && <td>{action(row)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      {!rows.length && <p className="empty">No records in this view.</p>}
    </div>
  )
}
function Overview({ data, open }) {
  const total = data.summary.states.reduce((n, s) => n + s._count, 0)
  const stats = [
    ['Orders', total],
    ['Available units', data.summary.available],
    ['Reserved units', data.summary.reserved],
    ['Warehouses', data.summary.warehouses]
  ]
  return (
    <>
      <div className="stats">
        {stats.map(([name, n]) => (
          <section key={name}>
            <p>{name}</p>
            <strong>{number(n)}</strong>
          </section>
        ))}
      </div>
      <section className="panel">
        <div className="panel-head">
          <h2>Order lifecycle</h2>
          <span>{number(total)} orders</span>
        </div>
        <div className="distribution">
          {data.summary.states.map((s) => (
            <div key={s.state}>
              <span>{title(s.state)}</span>
              <div className="track">
                <i style={{ width: (s._count / Math.max(1, total)) * 100 + '%' }} />
              </div>
              <b>{number(s._count)}</b>
            </div>
          ))}
        </div>
      </section>
      <section className="panel">
        <div className="panel-head">
          <h2>Recent orders</h2>
          <button onClick={() => open('Orders')}>View orders →</button>
        </div>
        <Table view="Orders" rows={data.recent} />
      </section>
    </>
  )
}
function Lab({ token }) {
  const [sku, setSku] = useState('FC-001'),
    [mode, setMode] = useState('crash'),
    [result, setResult] = useState(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  async function create(e) {
    e.preventDefault()
    setBusy(true)
    setError('')
    setResult(null)
    try {
      const id = 'LAB-' + crypto.randomUUID()
      const order = await call(mode === 'crash' ? '/api/lab/crash-order' : '/api/orders', token, {
        method: 'POST',
        headers: { 'idempotency-key': id },
        body: JSON.stringify({
          external_id: id,
          channel: 'store',
          region: 'IN',
          items: [{ sku, qty: 1 }],
          payment_mode: mode === 'outage' ? 'outage' : 'success'
        })
      })
      setResult(order)
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }
  const [proof, setProof] = useState(null)
  useEffect(() => {
    setProof(null)
    if (!result) return
    let active = true
    async function read() {
      try {
        const p = await call('/api/orders/' + result.id + '/evidence', token)
        if (active) setProof(p)
      } catch (e) {
        if (active) setError(e.message)
      }
    }
    read()
    const timer = setInterval(read, 2000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [result, token])
  return (
    <section className="panel lab">
      <h2>Run a recovery scenario</h2>
      <form onSubmit={create}>
        <label>
          Scenario
          <select value={mode} onChange={(e) => setMode(e.target.value)}>
            <option value="crash">Worker exit after reservation commit</option>
            <option value="outage">Payment provider outage</option>
          </select>
        </label>
        <label>
          Product SKU
          <input required value={sku} onChange={(e) => setSku(e.target.value)} />
        </label>
        <p>
          {mode === 'crash'
            ? 'Creates a one-unit order and terminates the worker that reserves it. Compose restarts the worker.'
            : 'Creates a one-unit order whose payment attempts fail. Restore the provider and replay the event from Failed jobs.'}
        </p>
        <button className="primary" disabled={busy}>
          Run scenario
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      {result && (
        <div className="proof">
          <h3>Order evidence</h3>
          <p className="mono">{result.id}</p>
          {proof && (
            <dl>
              {[
                ['Order state', title(proof.state)],
                ['Reservations', proof.reservations],
                ['Reserve movements', proof.reserve_movements],
                ['RabbitMQ redelivery', proof.recovery ? 'Confirmed' : 'Awaiting evidence'],
                ['First worker', proof.first_worker],
                ['Recovering worker', proof.recovery?.worker_id]
              ].map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v ?? '—'}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      )}
    </section>
  )
}
function Workspace({ token, logout }) {
  const [me, setMe] = useState(null),
    [view, setView] = useState('Overview'),
    [data, setData] = useState(null),
    [error, setError] = useState(''),
    [version, setVersion] = useState(0),
    [offset, setOffset] = useState(0),
    [updated, setUpdated] = useState(null),
    [pending, setPending] = useState(false)
  const open = (v) => {
    setData(null)
    setOffset(0)
    setError('')
    setUpdated(null)
    if (v === view) setVersion((n) => n + 1)
    setView(v)
  }
  useEffect(() => {
    call('/api/me', token)
      .then((user) => {
        if (user.role === 'warehouse_manager') open('Warehouses')
        setMe(user)
      })
      .catch(() => logout())
  }, [token])
  useEffect(() => {
    if (!me || view === 'Failure Lab') return
    let active = true
    setData(null)
    setError('')
    async function read() {
      if (view === 'Overview') {
        const [summary, recent] = await Promise.all([
          call('/api/overview', token),
          call('/api/orders?limit=6', token)
        ])
        return { summary, recent }
      }
      if (view === 'System health') return call('/ready', token)
      return call('/api/' + endpoints[view] + '?limit=25&offset=' + offset, token)
    }
    read()
      .then((result) => {
        if (active) {
          setData(result)
          setUpdated(new Date())
        }
      })
      .catch((e) => {
        if (active) setError(e.message)
      })
    return () => {
      active = false
    }
  }, [me, view, version, offset, token])
  const nav = views.filter(
    (v) =>
      (me?.role !== 'warehouse_manager' ||
        ['Warehouses', 'Inventory', 'Shipments', 'System health'].includes(v)) &&
      (v !== 'Failure Lab' || me?.demo)
  )
  async function replay(row) {
    setPending(true)
    setError('')
    try {
      if (row.outage) await call('/api/lab/restore/' + row.order_id, token, { method: 'POST' })
      await call('/api/failed-jobs/' + row.id + '/replay', token, { method: 'POST' })
      setVersion((v) => v + 1)
    } catch (e) {
      setError(e.message)
    } finally {
      setPending(false)
    }
  }
  return (
    <div className="shell">
      <aside>
        <Brand />
        <nav aria-label="Operations">
          {nav.map((v) => (
            <button className={view === v ? 'selected' : ''} key={v} onClick={() => open(v)}>
              {v}
            </button>
          ))}
        </nav>
        <div className="identity">
          <b>{me?.email}</b>
          <small>{me && title(me.role)}</small>
          <button onClick={logout}>Sign out</button>
        </div>
      </aside>
      <main className="workspace">
        <header>
          <div>
            <span className="context">Fulfillment operations</span>
            <h1>{view}</h1>
          </div>
          {view !== 'Failure Lab' && (
            <button className="refresh" onClick={() => setVersion((v) => v + 1)}>
              Refresh
            </button>
          )}
        </header>
        {updated && view !== 'Failure Lab' && (
          <p className="updated">Updated {updated.toLocaleTimeString()}</p>
        )}
        {error && <p role="alert">{error}</p>}
        {view === 'Failure Lab' ? (
          <Lab token={token} />
        ) : !data ? (
          !error && <p role="status">Loading…</p>
        ) : view === 'Overview' ? (
          <Overview data={data} open={open} />
        ) : view === 'System health' ? (
          <section className="panel">
            <div className="panel-head">
              <h2>API readiness</h2>
              <span className="chip delivered">{data.status}</span>
            </div>
            {['postgres', 'redis', 'rabbitmq'].map((key) => (
              <div className="health" key={key}>
                <b>{{ postgres: 'PostgreSQL', redis: 'Redis', rabbitmq: 'RabbitMQ' }[key]}</b>
                <span>{data[key]}</span>
              </div>
            ))}
          </section>
        ) : (
          <section className="panel">
            <Table
              view={view}
              rows={data}
              action={
                view === 'Failed jobs'
                  ? (row) => (
                      <button disabled={pending || row.replayed} onClick={() => replay(row)}>
                        {row.replayed ? 'Replayed' : row.outage ? 'Restore and replay' : 'Replay'}
                      </button>
                    )
                  : null
              }
            />
            <footer>
              <span>
                {data.length ? 'Showing ' + (offset + 1) + '–' + (offset + data.length) : '0 records'}
              </span>
              <div>
                <button disabled={!offset} onClick={() => setOffset((n) => Math.max(0, n - 25))}>
                  Previous
                </button>
                <button disabled={data.length < 25} onClick={() => setOffset((n) => n + 25)}>
                  Next
                </button>
              </div>
            </footer>
          </section>
        )}
      </main>
    </div>
  )
}
function App() {
  const [token, setToken] = useState(null)
  return token ? <Workspace token={token} logout={() => setToken(null)} /> : <Login onLogin={setToken} />
}
createRoot(document.querySelector('#root')).render(<App />)
