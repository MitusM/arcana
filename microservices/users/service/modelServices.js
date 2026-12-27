// === === === === === === === === === === === ===
//
// === === === === === === === === === === === ===

import { PDO } from './dbServices.js'
import Authorization from './autServices.js'

class UserModel extends PDO {
  constructor(options) {
    super(options)
  }

  async queryAll(query, params) {
    try {
      return await this.db.queryAll(query, params)
    } catch (err) {
      console.log('⚡ err::queryAll => ', err)
      process.exit()
    }
  }

  async queryOne(query, params) {
    try {
      return await this.db.queryOne(query, params)
    } catch (err) {
      console.log('⚡ err::queryOne => ', err)
      process.exit()
    }
  }

  async queryRid(query) {
    try {
      const res = await this.db.pool.query(query)
      return res.rows[0] || null
    } catch (err) {
      return err
    }
  }

  async insert(query, params) {
    try {
      const res = await this.db.command(query, params)
      return res
    } catch (err) {
      console.log('⚡ err::insert => ', err)
      return err
    }
  }

  async create(edgeClass, from, to) {
    try {
      const res = await this.db.pool.query(
        `CREATE EDGE ${edgeClass} FROM $1 TO $2`,
        [from, to]
      )
      return res.rows[0] || null
    } catch (err) {
      console.log('⚡ err::create => ', err)
      process.exit()
    }
  }

  async command(query, params = []) {
    try {
      return await this.db.command(query, params)
    } catch (err) {
      console.log('⚡ err::command => ', err)
      return err
    }
  }

  //username, password
  // bcrypt (новые) / HMAC-SHA256 (легаси) + rehash-on-login (26.12.2026)
  async getLogin(obj) {
    try {
      const user = await this.queryOne('SELECT FROM User WHERE username =: username', {
        params: {
          username: obj.username,
        },
      })
      // if the user does not exist | если пользователя не существует
      if (!user) return null
      // заблокированный аккаунт — как неверные креды
      if (user.block === true) return false
      const hash = user.hashedPassword
      if (typeof hash === 'string' && hash.startsWith('$2')) {
        // bcrypt (новые пароли)
        const ok = await new Authorization().bcryptCompare(obj.password, hash)
        return ok ? user : false
      }
      // легаси HMAC-SHA256: проверить, при успехе перехешировать на bcrypt
      const legacy = new Authorization().hashPassword(obj.password, user.salt)
      if (legacy !== hash) return false
      const rehashed = await new Authorization().bcryptHash(obj.password)
      await this.command(
        'UPDATE User SET hashedPassword =:hashedPassword WHERE @rid = ' + String(user['@rid']),
        { params: { hashedPassword: rehashed } },
      )
      console.log('[users] rehash-on-login для', obj.username)
      return user
    } catch (err) {
      console.log('⚡ err::getLogin', err)
      return false
    }
  }

  getUserAll(limit = 10) {
    // ORDER BY created DESC
    return this.queryAll(
      'SELECT @rid as rid, _id, username, email, block, group, created, quota FROM User LIMIT ' +
        limit,
    )
  }

  /**
   * Получаем все данные о пользователе, по его логину, или @rid
   * @param {Object} user логин пользователя
   * @returns {Object}
   */
  async getUser(user) {
    try {
      let select = // , hashedPassword, salt,
        'SELECT @rid as rid, _id, username, email, block, group, created, quota, authVersion FROM User WHERE '
      // принимаем строку (rid или username) или объект {rid|username|_id}
      const key = typeof user === 'string' ? user : (user && (user.username || user.rid || user._id))
      if (key && /^#\d+:\d+$/.test(key)) {
        // по RID — инлайн (как раньше)
        return this.queryRid(select + '@rid = ' + key)
      } else if (key && user && user._id && !user.username && !user.rid) {
        // по стабильному _id — параметризованный
        return this.queryOne(select + '_id =: id ', {
          params: { id: key },
        })
      } else if (key) {
        // по username — параметризованный запрос (чинит баг: раньше
        // typeof user === 'Object' никогда не срабатывал, ветка была мёртвой)
        return this.queryOne(select + 'username =: username ', {
          params: { username: key },
        })
      }
    } catch (err) {
      console.log('⚡ err::', err)
      return err
    }
  }

  /** Смена пароля + инвалидация всех токенов (authVersion+1) */
  async updatePassword(_id, hashedPassword) {
    try {
      const current = await this.queryOne('SELECT @rid, _id, authVersion FROM User WHERE _id =: id ', {
        params: { id: _id },
      })
      if (!current) return null
      const nextVersion = (current.authVersion ?? 0) + 1
      await this.command(
        'UPDATE User SET hashedPassword =:hashedPassword, authVersion =:authVersion WHERE @rid = ' + String(current['@rid']),
        { params: { hashedPassword, authVersion: nextVersion } },
      )
      return this.getUser({ rid: String(current['@rid']) })
    } catch (err) {
      console.log('⚡ err::updatePassword', err)
      return null
    }
  }

  /** Подтверждение email */
  async setEmailVerified(_id) {
    try {
      const current = await this.queryOne('SELECT @rid, _id FROM User WHERE _id =: id ', {
        params: { id: _id },
      })
      if (!current) return null
      await this.command(
        'UPDATE User SET emailVerified = true WHERE @rid = ' + String(current['@rid']),
      )
      return this.getUser({ rid: String(current['@rid']) })
    } catch (err) {
      console.log('⚡ err::setEmailVerified', err)
      return null
    }
  }

  /**
   * Получаем @rid пользователя, по его логину
   * @param {Object} user логин пользователя
   * @returns { '@rid': RecordID { cluster: integer, position: integer } }
   */
  getRid(user) {
    return this.queryOne('SELECT @rid FROM User WHERE username =: name ', {
      params: {
        name: user,
      },
    })
  }

  setCreated(obj) {
    return this.insert(
      'INSERT INTO User SET username =:username, hashedPassword =:hashedPassword, salt =:salt, email =:email, group =:group, quota =:quota, block=:block, created =sysdate(), _id =:_id',
      { params: { ...obj } },
    )
  }

  update(set, rid, obj) {
    return this.db.commandResult(
      'UPDATE User SET ' + set + ' WHERE @rid =' + rid,
      { params: { ...obj } },
    )
  }

  async deleteUser(rid) {
    try {
      return await this.db.commandResult('DELETE FROM User WHERE @rid = $1', [rid])
    } catch (err) {
      console.log('⚡ err::deleteUser => ', err)
      return { count: 0, error: err }
    }
  }

  async paginate(lowerRid, limit) {
    return this.queryAll(
      'SELECT @rid as rid, _id, username, email, block, group, created, quota FROM User WHERE @rid > ' +
        lowerRid +
        ' LIMIT ' +
        limit,
    )
  }

  validateFields(field, value) {
    return this.queryOne(
      'SELECT ' + field + ' FROM User WHERE ' + field + " ='" + value + "'",
    )
  }

  hashPassword(password) {
    let auth = new Authorization()
    return {
      password: auth.hashPassword(password),
      salt: auth.salt,
    }
  }

  getSettings() {
    return this.queryOne('SELECT * FROM Settings WHERE microservice="users"')
  }

  /** Сохранить настройки МС users (UPDATE или INSERT по полю microservice). */
  async setSettings(obj) {
    try {
      const existing = await this.db.queryOne(
        'SELECT @rid FROM Settings WHERE microservice = "users"',
      )
      if (existing) {
        return await this.db.commandResult(
          'UPDATE Settings SET settings =:settings, created = sysdate() WHERE microservice = "users"',
          { params: { settings: obj } },
        )
      }
      return await this.db.commandResult(
        'INSERT INTO Settings SET settings =:settings, microservice = "users", created = sysdate()',
        { params: { settings: obj } },
      )
    } catch (err) {
      console.log('⚡ err::Model.setSettings', err)
      return { count: 0, error: err }
    }
  }
}

export { UserModel }
