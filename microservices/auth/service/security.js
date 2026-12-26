// === === === === === === === === === === === ===
// security.js — JWT, bcrypt, password policy, account budget
// Порт из watscho/express-mongodb-rest-api-boilerplate
// (utils.ts + password-policy.ts + admission.ts), 26.12.2026
// === === === === === === === === === === === ===
import dotenv from 'dotenv'
dotenv.config()

import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import jwt from 'jsonwebtoken'
import bcrypt from 'bcryptjs'
import { dictionary } from '@zxcvbn-ts/language-common'
import { createClient } from 'redis'

// === === === === === === === === === === === ===
// Redis — blacklist JWT, reset/verify токены, rate limit
// === === === === === === === === === === === ===
let redisClient = null
export const getRedis = () => {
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
      .then(() => console.log('[auth] redis CONNECTED'))
      .catch((e) => console.error('[auth] redis CONNECT FAIL:', e.message))
    redisClient.on('error', (e) => console.error('[auth] redis ERR event:', e.message))
  }
  return redisClient
}

// === === === === === === === === === === === ===
// Env (fail-fast на JWT_SECRET)
// === === === === === === === === === === === ===
const env = {
  JWT_SECRET: process.env.JWT_SECRET,
  JWT_EXPIRATION: process.env.JWT_EXPIRATION || '15m',
  JWT_ISSUER: process.env.JWT_ISSUER || 'frt.su',
  JWT_AUDIENCE: process.env.JWT_AUDIENCE || 'frt.su',
  BCRYPT_ROUNDS: Number(process.env.BCRYPT_ROUNDS || 10),
  RATE_LIMIT_WINDOW_MS: Number(process.env.RATE_LIMIT_WINDOW_MS || 900000),
  ACCOUNT_RATE_LIMIT_MAX: Number(process.env.ACCOUNT_RATE_LIMIT_MAX || 5),
  AUTH_RATE_LIMIT_MAX: Number(process.env.AUTH_RATE_LIMIT_MAX || 20),
}
if (!env.JWT_SECRET) {
  console.error('❌ auth: JWT_SECRET не задан в .env (auth). Добавь и перезапусти.')
  process.exit(1)
}

// === === === === === === === === === === === ===
// Одноразовые email-токены (reset/verify): 48 байт hex, в БД/Redis — только sha256
// === === === === === === === === === === === ===
export const createEmailToken = (lifetimeDays) => ({
  accessToken: randomBytes(48).toString('hex'),
  expiresIn: new Date(Date.now() + lifetimeDays * 24 * 60 * 60 * 1000),
})
export const hashToken = (token) =>
  createHash('sha256').update(token).digest('hex')

// === === === === === === === === === === === ===
// Пароли: bcrypt (bcryptjs, cost 10)
// === === === === === === === === === === === ===
export const hashPassword = (password) => bcrypt.hash(password, env.BCRYPT_ROUNDS)
export const comparePassword = (password, hash) => bcrypt.compare(password, hash)

// === === === === === === === === === === === ===
// Password policy — оффлайн, ничего не отправляется наружу
// === === === === === === === === === === === ===
const common = new Set(
  dictionary['passwords-common'].map((value) =>
    value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
  )
)
const isCommonPassword = (password) => {
  const normalized = password
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '')
  return (
    (normalized.length > 0 && common.has(normalized)) ||
    /^(.{1,4})\1+$/u.test(password.normalize('NFKC').toLowerCase()) ||
    /^(.{1,4})\1+$/u.test(normalized)
  )
}
/** Возвращает массив ошибок политики (пусто = ок) */
export const checkPasswordPolicy = (password) => {
  const errors = []
  if (typeof password !== 'string' || Array.from(password).length < 15)
    errors.push('Пароль должен быть не короче 15 символов')
  if (Buffer.byteLength(password, 'utf8') > 72)
    errors.push('Пароль не должен превышать 72 байта')
  if (isCommonPassword(password)) errors.push('Пароль слишком распространённый')
  return errors
}

// === === === === === === === === === === === ===
// JWT — HS256, строгие issuer/audience, sub=_id, claim version=authVersion
// === === === === === === === === === === === ===
export const jwtSign = (user) => ({
  accessToken: jwt.sign({ version: Number(user.authVersion ?? 0) }, env.JWT_SECRET, {
    subject: String(user._id || user.id),
    jwtid: randomUUID(),
    algorithm: 'HS256',
    expiresIn: env.JWT_EXPIRATION,
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
  }),
})
export const jwtVerify = (accessToken) =>
  jwt.verify(accessToken, env.JWT_SECRET, {
    algorithms: ['HS256'],
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
  })
export const jwtDecode = (accessToken) => jwt.decode(accessToken)

// === === === === === === === === === === === ===
// Account budget — атомарный fixed-window на аккаунт (все IP/реплики)
// Порт admission.ts. Возвращает 0 (ок) или секунды до ретрая.
// === === === === === === === === === === === ===
const BUDGET_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
if count > tonumber(ARGV[2]) then return math.max(1, redis.call('PTTL', KEYS[1])) end
return 0
`
export const consumeAccountBudget = async (email, operation) => {
  const identity = createHmac('sha256', env.JWT_SECRET)
    .update(String(email).toLowerCase())
    .digest('hex')
  const retry = Number(
    await getRedis().eval(BUDGET_SCRIPT, {
      keys: [`security:account:${operation}:${identity}`],
      arguments: [String(env.RATE_LIMIT_WINDOW_MS), String(env.ACCOUNT_RATE_LIMIT_MAX)],
    })
  )
  return retry > 0 ? Math.ceil(retry / 1000) : 0
}

// === === === === === === === === === === === ===
// Per-IP rate limit для /auth/api/* — тот же fixed-window
// === === === === === === === === === === === ===
export const consumeIpBudget = async (ip) => {
  const retry = Number(
    await getRedis().eval(BUDGET_SCRIPT, {
      keys: [`rateLimit:auth:${ip}`],
      arguments: [String(env.RATE_LIMIT_WINDOW_MS), String(env.AUTH_RATE_LIMIT_MAX)],
    })
  )
  return retry > 0 ? Math.ceil(retry / 1000) : 0
}

export { env }
