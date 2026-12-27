/** ***** ***** ***** ***** ***** ***** *****
 * *  middleware - setup route middlewares  *
 * Copyright (c) 2021 MitusM.
 *
 * ***** ***** ***** ***** ***** ***** ***** */
'use strict'

import { getAuth } from '../../../../shared/auth.js'

const middlewares = (app) => {
  // Админка users: /users/admin/* — только для авторизованных с группой admin.
  // /users/* (публичная часть) пока не имеет эндпоинтов и будет разрабатываться отдельно.
  app.all(
    ['/users/admin(.*)'],
    async (req, res, next) => {
      req.auth = await getAuth(req, res.app.ask.bind(res.app))
      if (!req.auth) {
        const redirect = await res.app.ask('auth', {
          server: {
            action: 'aut:redirect',
            meta: {
              csrf: req.session.csrfSecret,
            },
          },
        })
        res.end(redirect.response)
      } else if (req.auth.user && req.auth.user.group !== 'admin') {
        // авторизован, но не админ — доступ запрещён
        res.status(403).end('Forbidden')
      } else {
        next()
      }
    },
  )

  return app
}

export { middlewares }
