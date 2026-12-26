/** ***** ***** ***** ***** ***** ***** *****
 * *  middleware - setup route middlewares  *
 * Copyright (c) 2021 MitusM.
 *
 * ***** ***** ***** ***** ***** ***** ***** */
'use strict'

import { getAuth } from '../../../../shared/auth.js'

const middlewares = (app) => {
  app.all(
    [
      '/users/',
      '/users/id-:id?.html',
      '/users/:page?-:number?.html',
      '/users/info-:id',
      '/users/create',
    ],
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
      } else {
        next()
      }
    },
  )

  return app
}

export { middlewares }
