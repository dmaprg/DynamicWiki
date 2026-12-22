import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { DatabaseSync } from 'node:sqlite'
import { HttpException } from '@nestjs/common'

function derive(password: string, salt: Uint8Array) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 32, { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 },
      (error, value) => error ? reject(error) : resolve(value))
  })
}

export function localAuth(db: DatabaseSync, port: number, key: string, hookKey: string | undefined) {
  const host = `127.0.0.1:${port}`
  const cookie = `dw_session_${port}=`
  const lifetime = 12 * 60 * 60
  const sessions = new Map<string, number>()
  let failures = 0
  let retryAt = 0
  let checking = false

  function token(req: IncomingMessage) {
    return req.headers.cookie?.split(/;\s*/).find(part => part.startsWith(cookie))?.slice(cookie.length) ?? ''
  }
  function setCookie(res: ServerResponse, value: string) {
    res.setHeader('Set-Cookie', `${cookie}${value}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${value ? lifetime : 0}`)
  }
  function middleware(req: IncomingMessage, res: ServerResponse, next: () => void) {
    res.setHeader('Cache-Control', 'no-store')
    const path = req.url?.split('?')[0]?.replace(/\/+$/, '').toLowerCase()
    const hook = path === '/ado/hook'
    const expected = hook ? hookKey : key
    const bearer = expected && req.headers.authorization === `Bearer ${expected}`
    const browser = req.headers.host === host && req.headers['x-dynamicwiki'] === 'local' &&
      (req.method === 'GET' || req.headers.origin === `http://${host}`)
    const login = path === '/auth/login' && req.method === 'POST'
    const password = path === '/auth/password' && req.method === 'POST'
    const signedIn = (sessions.get(token(req)) ?? 0) > Date.now()
    if (bearer && (!password || browser)) return next()
    if (!hook && !password && browser && (login || signedIn)) return next()
    res.writeHead(401, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ message: 'Sign in to DynamicWiki.', localLogin: true }))
  }
  async function authenticate(input: unknown, res: ServerResponse, reset: boolean) {
    if (!input || typeof input !== 'object' || !('password' in input) || typeof input.password !== 'string' ||
        input.password.length < 4 || input.password.length > 256 || !input.password.trim())
      throw new HttpException('Use a local password of 4–256 characters.', 400)
    if (checking || (!reset && Date.now() < retryAt))
      throw new HttpException('Please wait before trying again.', 429)
    checking = true
    try {
      if (reset) {
        const salt = randomBytes(16)
        const verifier = await derive(input.password, salt)
        db.prepare('INSERT OR REPLACE INTO localAdmin VALUES (1,?,?)').run(salt, verifier)
        sessions.clear()
      } else {
        const row = db.prepare('SELECT salt,verifier FROM localAdmin WHERE id=1').get()
        if (!row) throw new HttpException('Use the private link printed at startup to set your local password first.', 409)
        if (!(row.salt instanceof Uint8Array) || !(row.verifier instanceof Uint8Array))
          throw new HttpException('Invalid local administrator configuration.', 500)
        if (!timingSafeEqual(await derive(input.password, row.salt), row.verifier)) {
          failures++
          if (failures >= 5) retryAt = Date.now() + 30000
          throw new HttpException('Incorrect local password.', 401)
        }
      }
      failures = retryAt = 0
      for (const [id, expires] of sessions) if (expires <= Date.now()) sessions.delete(id)
      const id = randomBytes(32).toString('hex')
      sessions.set(id, Date.now() + lifetime * 1000)
      setCookie(res, id)
      return { signedIn: true }
    } finally {
      checking = false
    }
  }
  function logout(req: IncomingMessage, res: ServerResponse) {
    sessions.delete(token(req))
    setCookie(res, '')
    return { signedIn: false }
  }
  return { middleware, authenticate, logout }
}
