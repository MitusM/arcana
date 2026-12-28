import dotenv from 'dotenv'

dotenv.config()

const endpoints = async (app) => {
  // ---- Главная страница портала ----
  // Корень '/' не матчится под catch-all '/:microservice/(.*)' ниже, поэтому
  // обрабатываем явно: переписываем путь на роут МС home ('/home/') и делегируем.
  // (delegate берёт path из req.url — originalUrl в этом стеке не выставляется.)
  app.get('/', async (req, res) => {
    try {
      req.url = '/home/'
      await res.delegate('home')
    } catch (err) {
      if (String(err && err.message).startsWith('Microservice')) {
        return res.status(404).end('Not Found')
      }
      console.log('⚡ err::home', err)
      if (!res.headersSent) res.status(500).end('Internal Error')
    }
  })

  app.all('/:microservice/(.*)', async (req, res) => {
    try {
      await res.delegate(req.params.microservice)
    } catch (err) {
      //  МС не найден/недоступен — не роняем gateway (напр. статика /public/ в dev)
      if (String(err && err.message).startsWith('Microservice')) {
        return res.status(404).end('Not Found')
      }
      console.log('⚡ err::delegate', err)
      if (!res.headersSent) res.status(500).end('Internal Error')
    }
  })

  // ---- Fallback 404 ----
  // Легаси-баг: раньше при отсутствии матча BaseApp._next() молча возвращал
  // undefined и ответ не писался — запрос висел до таймаута клиента/nginx.
  // Любой не-матчащийся путь (favicon.ico, опечатка в URL) — 404 сразу.
  app.use((req, res) => {
    res.status(404).end('Not Found')
  })

  return app
}

export { endpoints }
