import { makeApp } from './app.js'
import { installRoutes } from './routes.js'
import { log, closeDb } from './runtime.js'
const app = makeApp(installRoutes)
const server = app.listen(3000, '0.0.0.0', () => log.info('API listening'))
const stop = () =>
  server.close(async () => {
    await app.locals.close()
    await closeDb()
    process.exit(0)
  })
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
