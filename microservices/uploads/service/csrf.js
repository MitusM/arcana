// === === === === === === === === === === === ===
// csrf.js — единый CSRF/auth-хелпер для upload-МС uploads
//
// Авторизация — JWT (shared/auth.js): Bearer-заголовок или cookie arcana_token.
// CSRF — прежний: req.session.csrfSecret (сессия Redis, gateway).
// === === === === === === === === === === === ===

import { getAuth } from '../../../shared/auth.js'

/** Проверить CSRF-токен против сессионного. JSON: body.csrf; multipart: body.fields.csrf */
export function csrfOk(body, req) {
  if (!req || !req.session || !req.session.csrfSecret) return false
  if (!body || typeof body !== 'object') return false
  const token = body.fields ? body.fields.csrf : body.csrf
  return typeof token === 'string' && token === req.session.csrfSecret
}

/** Middleware: пропустить только при валидном JWT (auth), иначе 401. */
export async function authGuard(req, res, next) {
  const auth = await getAuth(req, res.app.ask.bind(res.app))
  if (auth) {
    req.auth = auth
    return next()
  }
  const r = res
  return r.status ? r.status(401).json({ status: 401, message: 'Unauthorized' }) : r
}
