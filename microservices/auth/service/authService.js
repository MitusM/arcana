// === === === === === === === === === === === ===
// authService.js — бизнес-логика auth (порт authService.ts из boilerplate)
// Общается с users-МС через RPC (user:auth, user:get, user:update-password,
// user:set-email-verified). Токены reset/verify живут в Redis (sha256, TTL),
// JWT-логика — в security.js.
// === === === === === === === === === === === ===
import { z } from 'zod'
import {
  hashToken,
  jwtSign,
  jwtVerify,
  jwtDecode,
  createEmailToken,
  hashPassword,
  checkPasswordPolicy,
  consumeAccountBudget,
  getRedis,
} from './security.js'

// === === === === === === === === === === === ===
// Схемы входов (zod)
// === === === === === === === === === === === ===
export const signInSchema = z.object({
  username: z.string().min(1).max(255),
  password: z.string().min(1).max(1024),
})
export const resetPasswordSchema = z.object({
  email: z.string().email().max(255),
})
export const newPasswordSchema = z.object({
  password: z.string().min(15).max(72),
})
export const tokenParamSchema = z
  .string()
  .regex(/^[a-f\d]{96}$/i, 'Неверный формат токена')

const authError = (status, message, retryAfter) => {
  const err = new Error(message)
  err.status = status
  if (retryAfter) err.retryAfter = retryAfter
  return err
}

/** zod-парс: ZodError → 400 вместо 500 */
const parseOr400 = (schema, input) => {
  try {
    return schema.parse(input)
  } catch {
    throw authError(400, 'Некорректные данные запроса')
  }
}

const jwtResult = (user) => {
  const accessToken = jwtSign(user).accessToken
  return { accessToken, expiresAt: jwtDecode(accessToken).exp, user }
}

// === === === === === === === === === === === ===
// Сервис
// === === === === === === === === === === === ===
export const authService = {
  /** Логин: account-budget → user:auth (bcrypt там) → JWT */
  async signIn(ask, input) {
    const { username, password } = parseOr400(signInSchema, input)
    const retry = await consumeAccountBudget(username, 'sign-in')
    if (retry > 0)
      throw authError(429, `Слишком много попыток входа. Повторите через ${retry} сек`, retry)
    const { response } = await ask('users', {
      server: { action: 'user:auth', meta: { username, password } },
    })
    const user = response && response.user
    if (!user || user === false)
      throw authError(401, 'Неверный логин или пароль')
    if (user.block) throw authError(403, 'Учётная запись заблокирована')
    return jwtResult(user)
  },

  /** Logout: blacklist токена до exp (Redis, sha256) */
  async signOut(accessToken) {
    const decoded = jwtDecode(accessToken)
    const ttl = decoded && decoded.exp
      ? decoded.exp - Math.floor(Date.now() / 1000)
      : 0
    if (ttl > 0)
      await getRedis().set(`expiredToken:${hashToken(accessToken)}`, '1', { EX: ttl })
  },

  /** Blacklist-проверка */
  async isBlacklisted(accessToken) {
    return Boolean(await getRedis().exists(`expiredToken:${hashToken(accessToken)}`))
  },

  /** Текущий юзер по токену: verify → blacklist → authVersion/block сверка */
  async me(ask, accessToken) {
    let claims
    try {
      claims = jwtVerify(accessToken)
    } catch {
      return null
    }
    if (await this.isBlacklisted(accessToken)) return null
    const { response } = await ask('users', {
      server: { action: 'user:get', meta: { _id: claims.sub } },
    })
    const user = response && response.user
    if (!user || Number(user.authVersion ?? 0) !== Number(claims.version ?? 0) || user.block)
      return null
    return user
  },

  /** Сброс пароля: одноразовый токен (48 байт hex), в Redis — только sha256, TTL 24ч */
  async resetPassword(ask, input) {
    const { email } = parseOr400(resetPasswordSchema, input)
    // Не раскрываем существование аккаунта: тихо выходим, если юзера нет
    const { response } = await ask('users', {
      server: { action: 'user:get', meta: { email } },
    })
    const user = response && response.user
    if (!user) return
    const { accessToken, expiresIn } = createEmailToken(1)
    const ttl = Math.max(1, Math.ceil((expiresIn.getTime() - Date.now()) / 1000))
    await getRedis().set(`auth:reset:token:${hashToken(accessToken)}`, String(user._id), { EX: ttl })
    // TODO notifications: письмо со ссылкой /auth/api/password/new/<accessToken>
    console.log(`[auth] reset token для ${email}: ${accessToken} (заглушка — ждёт notifications)`)
  },

  /** Новый пароль по одноразовому токену: GETDEL (атомарный consume) → update-password (bump authVersion) */
  async newPassword(ask, input) {
    const { password } = parseOr400(newPasswordSchema, input)
    const policy = checkPasswordPolicy(password)
    if (policy.length) throw authError(400, policy.join('; '))
    const key = `auth:reset:token:${hashToken(input.accessToken)}`
    const userId = await getRedis().getDel(key)
    if (!userId) throw authError(403, 'Ссылка недействительна или истекла')
    const hashedPassword = await hashPassword(password)
    const { response } = await ask('users', {
      server: { action: 'user:update-password', meta: { _id: userId, hashedPassword } },
    })
    const user = response && response.user
    if (!user) throw authError(403, 'Ссылка недействительна или истекла')
    return jwtResult(user)
  },

  /** Подтверждение email по токену (выдаётся при регистрации/смене email) */
  async verifyConfirm(ask, input) {
    const key = `auth:verify:token:${hashToken(input.accessToken)}`
    const userId = await getRedis().getDel(key)
    if (!userId) throw authError(403, 'Ссылка недействительна или истекла')
    const { response } = await ask('users', {
      server: { action: 'user:set-email-verified', meta: { _id: userId } },
    })
    const user = response && response.user
    if (!user) throw authError(403, 'Ссылка недействительна или истекла')
    return jwtResult(user)
  },
}
