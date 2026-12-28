// === === === === === === === === === === === ===
// controllers/index.js — эндпоинты МС home (главная страница frt.su)
//
//   GET /home/          → главная страница портала (агрегатор)
//   GET /home/sitemap.xml → карта сайта (корень https://frt.su/)
//
// Данные НЕ ходим в БД напрямую: доменные МС отдают их по RPC
// (destinations:home — направления/топ/типы, article:latest — статьи),
// рендер — через МС render (Nunjucks, action 'html').
// Публичная страница кэшируется в Redis: 'homePage:<path>' TTL 300.
// === === === === === === === === === === === ===
import 'dotenv/config' // важно: .env ПЕРВЫМ (до создания CacheRedis)
import path from 'path'
import pkg from 'app-root-path'
import dotenv from 'dotenv'
import { Cache } from '../service/cacheServices.js'

const appRoot = pkg.path
dotenv.config()
const templateDir = path.join(appRoot, process.env.VIEW_DIR || 'view/html/')
const APP_URL = process.env.APP_URL || 'https://frt.su'
const CACHE_TTL = 300

const CacheRedis = new Cache({ db: 0 })

const errorHandler = (res, message, status = 500) => {
  const text = message instanceof Error ? message.message : (message || 'Ошибка')
  return res.status(status).json({ message: text })
}

/** BreadcrumbList JSON-LD. */
function breadcrumbSchema(breadcrumb) {
  const items = breadcrumb.map((b, i) => ({
    '@type': 'ListItem',
    position: i + 1,
    name: b.name,
    item: `${APP_URL}${b.url}`,
  }))
  return `<script type="application/ld+json">${JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items,
  })}</script>`
}

/** WebSite JSON-LD (корневой узел портала). */
function webSiteSchema() {
  return `<script type="application/ld+json">${JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: 'frt.su — путешествия и направления',
    url: APP_URL,
    inLanguage: 'ru',
  })}</script>`
}

/** ItemList JSON-LD для блока «Топ-места» (карточки с ссылками). */
function itemListSchema(items) {
  const list = (items || []).map((it, i) => ({
    '@type': 'ListItem',
    position: i + 1,
    name: it.cardTitle || it.title,
    url: `${APP_URL}${it.url}`,
  }))
  if (!list.length) return ''
  return `<script type="application/ld+json">${JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    itemListElement: list,
  })}</script>`
}

const endpoints = async (app) => {
  /** ---------- (RU) Главная страница портала ---------- */
  app.get('/home/', async (req, res) => {
    try {
      // кэш: пробуем сначала из Redis
      const cached = await CacheRedis.get('homePage:__root__')
      if (cached) return res.status(200).end(cached)

      // данные: направления/топ/типы из destinations, статьи из article
      const destResp = await res.app.ask('destinations', {
        server: { action: 'destinations:home', meta: { topLimit: 8 } },
      })
      const artResp = await res.app.ask('article', {
        server: { action: 'article:latest', meta: { limit: 6 } },
      })
      const destData = (destResp && destResp.response) || {}
      const artData = (artResp && artResp.response) || {}
      const countries = destData.countries || []
      const topPlaces = destData.topPlaces || []
      const topAttractions = destData.topAttractions || []
      const types = destData.types || []
      const articles = artData.articles || []
      const topAll = [...topPlaces, ...topAttractions]

      // OG-картинка: лучшее фото из топа мест (или первое направление)
      const ogImage = (topPlaces[0] && topPlaces[0].image) || (countries[0] && countries[0].image) || ''

      const crumbs = [{ name: 'Главная', url: '/', current: true }]
      const data = {
        page: './page/home.html',
        title: 'Путешествия и направления — frt.su',
        h1: 'Путешествия и направления',
        description:
          'Туристический портал frt.su: направления, курорты и достопримечательности — от Горного Алтая до Таиланда, Японии и Италии. Путеводители, места и маршруты для путешествий.',
        canonical: `${APP_URL}/`,
        og_title: 'Путешествия и направления — frt.su',
        og_description:
          'Направления, места и статьи для путешествий: Горный Алтай, Таиланд, Япония, Италия и не только.',
        og_image: ogImage,
        breadcrumb: crumbs,
        breadcrumb_schema: breadcrumbSchema(crumbs),
        home_schema: webSiteSchema() + itemListSchema(topAll.map((t) => ({
          title: t.title,
          cardTitle: t.h1 || t.title,
          url: t.url,
        }))),
        countries,
        topPlaces,
        topAttractions,
        types,
        articles,
        seo_text:
          'frt.su — туристический портал о путешествиях по России и миру. Собираем направления, регионы и достопримечательности: от Телецкого озера и Белухи в Горном Алтае до пляжей Таиланда, Токио и Рима. В каталоге — озёра, водопады, горы, пещеры, музеи и смотровые площадки с описаниями и фотографиями.',
        current_year: new Date().getFullYear(),
      }

      const { response } = await res.app.ask('render', {
        server: {
          action: 'html',
          meta: { dir: templateDir, page: 'index.html', data },
        },
      })
      // кэшировать публичную страницу
      CacheRedis.set('homePage:__root__', response.html, CACHE_TTL)
      res.status(200).end(response.html)
    } catch (err) {
      console.log('⚡ err::home root', err)
      return errorHandler(res, 'Server error', 500)
    }
  })

  /** ---------- (RU) Sitemap главной (корень портала) ---------- */
  app.get('/home/sitemap.xml', async (req, res) => {
    try {
      const lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
        '  <url>',
        `    <loc>${APP_URL}/</loc>`,
        '    <priority>1.0</priority>',
        '    <changefreq>weekly</changefreq>',
        '  </url>',
        '</urlset>',
      ]
      res.status(200).end(lines.join('\n'))
    } catch (err) {
      console.log('⚡ err::home sitemap', err)
      return errorHandler(res, 'Server error', 500)
    }
  })

  return app
}

export { endpoints }
