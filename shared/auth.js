// === === === === === === === === === === === ===
// shared/auth.js — общий optional-auth для всех МС arcana
// Bearer-заголовок или httpOnly cookie arcana_token → JWT verify (HS256,
// issuer/audience) → blacklist-проверка (Redis) → user:get + сверка
// authVersion/block. Порт middleware.ts из boilerplate, 26.12.2026.
//
// Использование в middleware МС:
//   const auth = await resolveAuth(req, res.app.ask.bind(res.app))
//   if (!auth) → редирект на /auth/login или 401
// === === === === === === === === === === === ===
import dotenv from 'dotenv'
dotenv.config()

import { createHash } from 'node:crypto'
import jwt from 'jsonwebtoken'
import { createClient } from 'redis'

let redisClient = null
const getRedis = () => {
  if (!redisClient) {
    redisClient = createClient({
      password: process.env.REDIS_PASSWORD || undefined,
      socket: {
        host: process.env.REDIS_HOST || 'localhost',
        port: Number(process.env.REDIS_PORT || 6379),
        family: Number(process.env.REDIS_FAMILY || 4),
      },
    })
    redisClient
      .connect()
      .then(() => console.log('[shared/auth] redis CONNECTED'))
      .catch((e) => console.error('[shared/auth] redis CONNECT FAIL:', e.message))
    redisClient.on('error', (e) => console.error('[shared/auth] redis ERR event:', e.message))
  }
  return redisClient
}

const env = {
  JWT_SECRET: process.env.JWT_SECRET,
  JWT_ISSUER: process.env.JWT_ISSUER || 'frt.su',
  JWT_AUDIENCE: process.env.JWT_AUDIENCE || 'frt.su',
}
if (!env.JWT_SECRET) {
  console.error('❌ shared/auth: JWT_SECRET не задан в .env МС. Добавь JWT_SECRET и перезапусти.')
}

export const hashToken = (token) =>
  createHash('sha256').update(token).digest('hex')

/** Bearer-заголовок или cookie arcana_token */
export const extractToken = (req) => {
  const auth = req.headers.authorization || ''
  const m = auth.match(/^Bearer ([^\s]+)$/i)
  if (m) return m[1]
  const cookies = req.headers.cookie || ''
  const cm = cookies.match(/(?:^|;\s*)arcana_token=([^;\s]+)/)
  return cm ? decodeURIComponent(cm[1]) : null
}

/**
 * Optional-auth: вернёт { user, accessToken, expiresAt } или null.
 * null = нет токена / невалидный / в blacklist / authVersion сменился / блок.
 */
export const resolveAuth = async (req, ask) => {
  const token = extractToken(req)
  if (!token) return null
  let claims
  try {
    claims = jwt.verify(token, env.JWT_SECRET, {
      algorithms: ['HS256'],
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
    })
  } catch {
    return null
  }
  try {
    if (await getRedis().exists(`expiredToken:${hashToken(token)}`)) return null
  } catch (e) {
    console.error('[shared/auth] redis check ERR:', e.message)
  }
  let response
  try {
    ;({ response } = await ask('users', {
      server: { action: 'user:get', meta: { _id: claims.sub } },
    }))
  } catch (e) {
    console.error('[shared/auth] user:get ERR:', e.message)
    return null
  }
  const user = response && response.user
  if (!user || Number(user.authVersion ?? 0) !== Number(claims.version ?? 0) || user.block === true)
    return null
  return { user, accessToken: token, expiresAt: claims.exp }
}

/** Guest-guard: если уже залогинен — 403 (для /auth/api/signin и т.п.) */
export const isGuest = async (req, ask) => {
  const auth = await resolveAuth(req, ask)
  if (auth) {
    const err = new Error('Вы уже авторизованы')
    err.status = 403
    throw err
  }
  return null
}

/**
 * getAuth — как resolveAuth, но с мемо на req: один RPC user:get на запрос.
 * middleware МС сохраняет результат в req.auth, контроллеры читают req.auth.user.
 */
export const getAuth = async (req, ask) => {
  if (!req.__authResolved) {
    req.__auth = await resolveAuth(req, ask)
    req.__authResolved = true
  }
  return req.__auth
}
