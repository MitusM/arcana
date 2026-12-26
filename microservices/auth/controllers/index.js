import path from 'path'
import pkg from 'app-root-path'
import dotenv from 'dotenv'

import { createRequire } from 'module'
const require = createRequire(import.meta.url)

import { authService } from '../service/authService.js'
import { consumeIpBudget } from '../service/security.js'

const appRoot = pkg.path
dotenv.config()

/**  */
const lang = require('../lang/ru')
/** */
const templateDir = path.join(appRoot, process.env.VIEW_DIR || 'view/html/')
export let endpoints = (app) => {
  app.get('/auth/login(.*)', async (req, res) => {
    try {
      /**  */
      const { response } = await res.app.ask('render', {
        server: {
          action: 'html',
          meta: {
            dir: templateDir, // directory users template
            page: process.env.TEMPLATE_FILE, // file template
            // data for template
            data: {
              csrf: req.session.csrfSecret,
              title: 'Авторизация | cloudFRT',
              lang: lang,
            },
          },
        },
      })

      res.status(200).end(response.html)
    } catch (err) {
      console.log('⚡ err::login', err)
    }
  })

  app.get('/auth/logout(.*)', async (req, res) => {
    let location = req.headers.referer
    res.json({
      server: {
        action: 'gateway:session-destroy',
        meta: {
          sid: req.sessionID,
          location: location,
        },
      },
    })
  })

  app.post('/auth/signin(.*)', async (req, res) => {
    try {
      /** username and password and csrf */
      let body = req.body || {}
      if (req.session.csrfSecret === body.csrf) {
        try {
          const result = await authService.signIn(res.app.ask.bind(res.app), {
            username: body.username,
            password: body.password,
          })
          const user = result.user
          res.headers.location = req.headers.referer || '/'
          return res.json({
            server: {
              action: 'gateway:session',
              meta: {
                sid: req.sessionID,
                location: { location: req.headers.referer, status: 200 },
                session: req.session,
                auth: true,
                accessToken: result.accessToken, // core ставит cookie arcana_token
                user: {
                  username: user.username,
                  _id: user._id,
                  block: user.block,
                  group: user.group,
                  quote: user.quota,
                  email: user.email,
                  created: user.created,
                  rid: user.rid,
                  authVersion: user.authVersion,
                },
              },
            },
          })
        } catch (err) {
          // старый формат ответа формы (login.js): { status, message }
          if (err.status === 429) {
            res.writeHead(200, { 'Retry-After': String(err.retryAfter) })
            return res.json({ status: 429, message: err.message })
          }
          return res.status(200).json({ status: 203, message: 'Не верный логин, или пароль' })
        }
      } else {
        // csrf не совпал — отвечаем явно, чтобы gateway не молчал (end() без тела дропался)
        res.status(403).json({ error: 'csrf mismatch' })
      }
    } catch (err) {
      console.log('⚡ err::signin', err)
      try {
        res.status(500).json({ error: 'internal error' })
      } catch (_) {}
    }
  })

  /** Per-IP rate limit для /auth/api/* */
  app.use(async (req, res, next) => {
    const path = req.path || (req.url || '').split('?')[0]
    if (!path.startsWith('/auth/api')) return next()
    try {
      const ip =
        (req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
        (req.socket && req.socket.remoteAddress) ||
        'unknown'
      const retry = await consumeIpBudget(ip)
      if (retry > 0) {
        res.writeHead(429, { 'Retry-After': String(retry) })
        return res.json({
          ok: false,
          error: { status: 429, message: `Слишком много запросов. Повторите через ${retry} сек`, retryAfter: retry },
        })
      }
      next()
    } catch (err) {
      console.log('⚡ err::api rate limit', err)
      next()
    }
  })

  /** JSON API auth (JWT). Не конфликтует с легаси-формами /auth/signin */
  const bearer = (req) =>
    (req.headers.authorization || '').match(/^Bearer ([^\s]+)$/i)?.[1]

  app.post('/auth/api/signin(.*)', async (req, res) => {
    try {
      const result = await authService.signIn(res.app.ask.bind(res.app), req.body)
      res.json({ ...result, ok: true })
    } catch (err) {
      if (err.status === 429) res.writeHead(err.status, { 'Retry-After': String(err.retryAfter) })
      res.status(err.status || 500).json({
        ok: false,
        error: { status: err.status || 500, message: err.message || 'Внутренняя ошибка', retryAfter: err.retryAfter },
      })
    }
  })

  app.post('/auth/api/signout(.*)', async (req, res) => {
    try {
      const token = bearer(req)
      if (!token) throw new Error('Требуется Bearer-токен')
      await authService.signOut(token)
      res.json({ ok: true })
    } catch (err) {
      res.status(err.status || 400).json({ ok: false, error: { status: err.status || 400, message: err.message } })
    }
  })

  app.get('/auth/api/me(.*)', async (req, res) => {
    try {
      const token = bearer(req)
      if (!token) return res.status(401).json({ ok: false, error: { status: 401, message: 'Требуется Bearer-токен' } })
      const user = await authService.me(res.app.ask.bind(res.app), token)
      if (!user) return res.status(401).json({ ok: false, error: { status: 401, message: 'Недействительный токен' } })
      res.json({ ok: true, user })
    } catch (err) {
      res.status(err.status || 400).json({ ok: false, error: { status: err.status || 400, message: err.message } })
    }
  })

  app.post('/auth/api/password/reset(.*)', async (req, res) => {
    try {
      await authService.resetPassword(res.app.ask.bind(res.app), req.body)
      // всегда одинаковый ответ — не раскрываем существование аккаунта
      res.json({ ok: true, message: 'Если аккаунт существует, письмо со ссылкой сброса отправлено' })
    } catch (err) {
      res.status(err.status || 400).json({ ok: false, error: { status: err.status || 400, message: err.message } })
    }
  })

  app.post('/auth/api/password/new/:accessToken', async (req, res) => {
    try {
      const result = await authService.newPassword(res.app.ask.bind(res.app), {
        accessToken: req.params.accessToken,
        password: req.body.password,
      })
      res.json({ ...result, ok: true })
    } catch (err) {
      res.status(err.status || 400).json({ ok: false, error: { status: err.status || 400, message: err.message } })
    }
  })

  app.post('/auth/api/verify/confirm/:accessToken', async (req, res) => {
    try {
      const result = await authService.verifyConfirm(res.app.ask.bind(res.app), {
        accessToken: req.params.accessToken,
      })
      res.json({ ...result, ok: true })
    } catch (err) {
      res.status(err.status || 400).json({ ok: false, error: { status: err.status || 400, message: err.message } })
    }
  })

  return app
}
