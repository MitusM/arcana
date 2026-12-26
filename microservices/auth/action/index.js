import path from "path";
import pkg from "app-root-path";
import dotenv from "dotenv";

import { createRequire } from "module";
const require = createRequire(import.meta.url);
dotenv.config();

import { authService } from "../service/authService.js";

const lang = require("../lang/ru");
const appRoot = pkg.path;
const templateDir = path.join(appRoot, process.env.VIEW_DIR || 'view/html/');

// Обёртка: ответ RPC-экшена или ошибка { status, message, retryAfter }
const run = async (fn, res) => {
  try {
    const result = await fn();
    return res.json({ ...result, ok: true });
  } catch (err) {
    console.log('⚡ err::auth action', err);
    return res.json({
      ok: false,
      error: { status: err.status || 500, message: err.message || 'Внутренняя ошибка', retryAfter: err.retryAfter },
    });
  }
};

const action = (app) => {
  app.action("aut:signin", async (meta, res) => {
    return run(() => authService.signIn(res.app.ask.bind(res.app), meta), res);
  });

  app.action("aut:signout", async (meta, res) => {
    return run(() => authService.signOut(meta.accessToken), res);
  });

  app.action("aut:me", async (meta, res) => {
    return run(() => authService.me(res.app.ask.bind(res.app), meta.accessToken), res);
  });

  app.action("aut:password-reset", async (meta, res) => {
    return run(() => authService.resetPassword(res.app.ask.bind(res.app), meta), res);
  });

  app.action("aut:password-new", async (meta, res) => {
    return run(() => authService.newPassword(res.app.ask.bind(res.app), meta), res);
  });

  app.action("aut:verify-confirm", async (meta, res) => {
    return run(() => authService.verifyConfirm(res.app.ask.bind(res.app), meta), res);
  });

  app.action("aut:redirect", async (meta, res) => {
    const template = await res.app.ask(
      "render",
      {
        server: {
          action: "html",
          meta: {
            dir: templateDir, // directory users template
            page: process.env.TEMPLATE_FILE, // file template
            data: {
              csrf: meta.csrf,
              title: "Авторизация | cloudFRT",
              lang: lang,
            },
          },
        },
      },
      res.app
    );
    return await res.end(template.response.html);
  });
  return app;
};

export { action };
