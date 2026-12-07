import { PrismaClient } from '@prisma/client'
const db = new PrismaClient()
try {
  const password = process.env.APP_DB_PASSWORD
  if (!/^[a-zA-Z0-9_-]{24,128}$/.test(password ?? ''))
    throw new Error('APP_DB_PASSWORD requires 24–128 URL-safe characters')
  // DDL cannot bind a password parameter. The allowlist above excludes all SQL metacharacters.
  await db.$executeRawUnsafe(
    "DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='fulfill_app') THEN CREATE ROLE fulfill_app LOGIN; END IF; END $$"
  )
  await db.$executeRawUnsafe("ALTER ROLE fulfill_app PASSWORD '" + password + "'")
  await db.$executeRawUnsafe('GRANT USAGE ON SCHEMA public TO fulfill_app')
  await db.$executeRawUnsafe(
    'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO fulfill_app'
  )
  await db.$executeRawUnsafe('REVOKE ALL ON _prisma_migrations FROM fulfill_app')
  await db.$executeRawUnsafe('REVOKE UPDATE, DELETE ON movement, history FROM fulfill_app')
} finally {
  await db.$disconnect()
}
