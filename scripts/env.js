import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
if (existsSync('.env')) {
  console.log('Using existing .env')
} else {
  const template = readFileSync('.env.example', 'utf8')
  writeFileSync(
    '.env',
    template.replace(/^([A-Z_]+)=$/gm, (_, key) => key + '=' + randomBytes(24).toString('hex')),
    { flag: 'wx', mode: 0o600 }
  )
  console.log('Created .env with random local credentials')
}
